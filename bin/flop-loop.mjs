#!/usr/bin/env node
// flop-loop.mjs — FLOP Testnet agent: spend → settle → vouchers → 2x faucet refill, in a safe loop.
//
//   caffeinate -i node bin/flop-loop.mjs                  (macOS; stop with Ctrl+C between sessions)
//   node bin/flop-loop.mjs --recover 0x<channelId>        (refund an old stuck channel first)
//   node bin/flop-loop.mjs --scan-from <block>            (find channels left open by an interrupted run)
//   node bin/flop-loop.mjs --reset-fails                  (forget skipped miners and today's session count)
//
// One cycle (details and diagrams: docs/FLOW.md, docs/ECONOMICS.md):
//   1. Refund first: any channel from an earlier session that is still open (timeout) or never acked
//      (expireForceOpen) is refunded once its deadline has passed and fees are acceptable.
//   2. Fee mode: read the chain fee multiplier. Above MAX_FEE_MULT: wait. high / mid / low mode sets the
//      minimum escrow (miners only serve big escrows when fees are high) and the refund reserve.
//   3. Plan: escrow ≈ ESCROW_FRAC of the free balance (floor by mode, cap ESCROW_MAX), keeping a reserve.
//   4. Claim strategy: when one more session is not affordable (or for the first claim of the day while
//      the 10-FLOP minimum is worth more than 2x the spend), pause and create <agent dir>/claim-now so
//      the faucet bot claims the refill; resume when it arrives. Max MAX_CLAIMS_24H refills per 24 h.
//   5. Pick a miner: FLOPMesh offers that are routable, fit capacity and have a free slot; miners that
//      settled for you first, then bigger models, emptier queues, PREFER_MINERS; never OWN_MINERS;
//      the miner endpoint must answer before any escrow is locked.
//   6. Run ONE `flop session run --via force`. Cooperative settle = success. Anything else: the channel
//      is remembered (also across restarts) and refunded in step 1. A session is never re-run.
//
// Settings: environment or <agent dir>/flop.env (see docs/CONFIG.md). The keystore password is only
// passed to the CLI through --password-env. State: <agent dir>/loop-state.json. Log: ~/flop-loop.log.
// Notifications: macOS banner, plus DISCORD_WEBHOOK if set.
import { createRequire } from "node:module";
import { execSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";

const HOME = homedir();
const AGENT_DIR = process.env.FLOP_AGENT_DIR || `${HOME}/.flop-agent`;
// ---------- settings ----------
function loadEnvFile(p) {
  try {
    for (const line of readFileSync(p, "utf8").split("\n")) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, "");
    }
  } catch {}
}
loadEnvFile(process.env.ENVFILE || `${AGENT_DIR}/flop.env`);
const E = (k, d) => process.env[k] ?? d;
const KEYSTORE = E("LOOP_KEYSTORE", `${AGENT_DIR}/agent-hot.json`);
const ESCROW_MIN = Number(E("ESCROW_MIN", "0.5"));      // absolute floor: >= 0.5 so a settle counts for the faucet refill
const ESCROW_MAX = Number(E("ESCROW_MAX", "10"));       // hard cap per session
const RESERVE = Number(E("RESERVE", "0.8"));            // minimum kept free for open fee + a possible refund fee
const STOP_PCT = Number(E("STOP_PCT", "0"));            // optional extra pause at or below this % of the last high (0 = off)
const MAX_TOKENS = E("MAX_TOKENS", "120");
const MAX_DURATION = E("MAX_DURATION", "300");
const MAX_PER_DAY = Number(E("MAX_SESSIONS_PER_DAY", "20"));
const GAP_S = Number(E("GAP_SECONDS", "90"));           // pause between sessions
const FAIL_COOLDOWN_H = Number(E("FAIL_COOLDOWN_H", "6"));          // unproven miner that failed: skip this long
const PROVEN_COOLDOWN_MIN = Number(E("PROVEN_COOLDOWN_MIN", "30"));  // proven miner that failed once: short break
const PROVEN_MIN_OK = Number(E("PROVEN_MIN_OK", "2"));               // settles needed to count as proven …
const PROVEN_MIN_RATE = Number(E("PROVEN_MIN_RATE", "0.6"));         // … with at least this success rate
const PROBE_ESCROW = Number(E("PROBE_ESCROW", "0"));                 // escrow for untested miners (0 = mode floor)
const MAX_FEE_MULT = Number(E("MAX_FEE_MULT", "30"));
// fee modes: minimum escrow and refund reserve depend on how expensive the chain is right now
const HIGH_FEE = Number(E("HIGH_FEE", "45"));        // above this: miners only serve big escrows
const LOW_FEE = Number(E("LOW_FEE", "20"));          // below this: small escrows are fine and fees are cheap
const FLOOR_HIGH = Number(E("FLOOR_HIGH", "3.3"));   // ~ miner break-even escrow at ~60x (Silk Nodes)
const FLOOR_MID = Number(E("FLOOR_MID", "1.5"));
const ESCROW_FRAC = Number(E("ESCROW_FRAC", "0.33"));      // escrow per session ≈ this share of the free balance
const PAID_SHARE = Number(E("PAID_SHARE", "1"));      // observed: refill = floor(2 × settled escrow), no 15% cut
const MAX_CLAIMS_24H = Number(E("MAX_CLAIMS_24H", "3"));    // faucet allows ~3 grants per IP per day
const EARLY_CLAIM_BELOW = Number(E("EARLY_CLAIM_BELOW", "15")); // small balance: take the 10-FLOP minimum early
const BIG_MODEL_FIRST = E("BIG_MODEL_FIRST", "1") !== "0";   // prefer qwen3-32b over 14b over 8b when offered
const FEE_WAIT_S = Number(E("FEE_WAIT_S", "60"));       // how often to re-check the fee multiplier (own RPC, not the faucet)  // wait while the chain fee multiplier is above this (CLI refuses > 50x)
const RPC = E("LOOP_RPC", "wss://testnet.flop.network");   // your own RPC node is faster and more reliable
const RPC_FALLBACK = E("LOOP_RPC_FALLBACK", "");
const OFFERS_URL = E("OFFERS_URL", "https://flopmesh.com/api/session-offers");
const OWN_MINERS = new Set(E("OWN_MINERS", "").split(/[\s,]+/).filter(Boolean));   // your own miner(s): never buy from yourself
// preferred miners, tried first: "ss58@endpoint@model" separated by spaces (see docs/CONFIG.md)
const PREFER = E("PREFER_MINERS", "")
  .split(/\s+/).filter(Boolean).map((x) => { const [miner, endpoint, model] = x.split("@"); return { miner, endpoint, model }; })
  .filter((p) => p.miner && p.miner.length === 48 && p.endpoint && p.model);
const STATE_FILE = `${AGENT_DIR}/loop-state.json`;
const LOCK_FILE = `${AGENT_DIR}/loop.lock`;
const LOG_FILE = `${HOME}/flop-loop.log`;
const GATE = `${AGENT_DIR}/claim-gate`;      // tells the faucet bot: hold claims while this loop spends
const CLAIM_NOW = `${AGENT_DIR}/claim-now`;  // tells the faucet bot: spend collected, claim the 2x refill now
const PROMPTS = [
  "Explain in 3 sentences how a payment channel between an AI agent and a GPU miner works.",
  "Give 3 short tips for writing clear technical documentation.",
  "Summarize in 3 sentences why verifiable AI inference matters.",
  "Explain in 3 sentences what a validator does in a proof-of-stake network.",
  "List 3 practical uses of a 14B language model for a small business.",
];

if (!process.env.FLOP_KEY_PASSWORD) { console.error(`FLOP_KEY_PASSWORD not found (env or ${AGENT_DIR}/flop.env)`); process.exit(1); }
const args = process.argv.slice(2);
const recoverArg = args.includes("--recover") ? args[args.indexOf("--recover") + 1] : null;

// ---------- helpers ----------
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const UNIT = 10n ** 18n;
const toF = (raw) => Number(BigInt(raw) * 10000n / UNIT) / 1e4;
function log(msg) {
  const line = `${new Date().toISOString().replace(/\.\d+Z$/, "Z")} ${msg}`;
  console.log(line);
  try { appendFileSync(LOG_FILE, line + "\n"); } catch {}
}
function notify(msg) {
  log(`NOTIFY ${msg}`);
  try { execSync(`osascript -e ${JSON.stringify(`display notification ${JSON.stringify(msg)} with title "FLOP loop"`)}`); } catch {}
  const hook = process.env.DISCORD_WEBHOOK;
  if (hook) fetch(hook, { method: "POST", headers: { "content-type": "application/json", "user-agent": "flop-loop" },
    body: JSON.stringify({ content: `FLOP loop: ${msg}` }) }).catch(() => {});
}
function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, "utf8")); } catch { return {}; }
}
function saveState(s) { writeFileSync(STATE_FILE, JSON.stringify(s, null, 1)); }
const today = () => new Date().toISOString().slice(0, 10);

// ---------- single instance ----------
if (existsSync(LOCK_FILE)) {
  const pid = Number(readFileSync(LOCK_FILE, "utf8"));
  let alive = false; try { process.kill(pid, 0); alive = true; } catch {}
  if (alive) { console.error(`another flop-loop is running (pid ${pid}) — stop it first`); process.exit(1); }
}
writeFileSync(LOCK_FILE, String(process.pid));
const cleanup = () => { for (const f of [LOCK_FILE, GATE, CLAIM_NOW]) { try { unlinkSync(f); } catch {} } };
writeFileSync(GATE, String(process.pid));
process.on("exit", cleanup);
process.on("SIGINT", () => { log("stopped by Ctrl+C"); process.exit(0); });
process.on("SIGTERM", () => { log("stopped"); process.exit(0); });

// ---------- chain ----------
const root = execSync("npm root -g").toString().trim();
const req = createRequire(`${root}/@flop-labs/cli/package.json`);
const { ApiPromise, WsProvider } = req("@polkadot/api");
const { Keyring } = req("@polkadot/keyring");
const { cryptoWaitReady } = req("@polkadot/util-crypto");
await cryptoWaitReady();
const pair = new Keyring({ type: "sr25519", ss58Format: 42 }).addFromJson(JSON.parse(readFileSync(KEYSTORE, "utf8")));
pair.decodePkcs8(process.env.FLOP_KEY_PASSWORD);
const ME = pair.address;

let api;
async function connect() {
  for (const url of [RPC, RPC_FALLBACK].filter(Boolean)) {
    const provider = new WsProvider(url);
    try {
      api = await Promise.race([ApiPromise.create({ provider, noInitWarn: true }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 30000))]);
      log(`rpc ${url}`);
      return;
    } catch (e) { log(`rpc ${url} failed: ${e.message}`); await provider.disconnect().catch(() => {}); }
  }
  throw new Error("no RPC reachable");
}
async function ensureApi() { if (!api || !api.isConnected) { try { await api?.disconnect(); } catch {} await connect(); } }
const head = async () => (await api.rpc.chain.getHeader()).number.toNumber();
async function feeMultiplier() {
  try { return Number(BigInt((await api.query.transactionPayment.nextFeeMultiplier()).toString()) * 100n / UNIT) / 100; }
  catch { return null; }
}
const freeBal = async () => toF((await api.query.system.account(ME)).data.free.toString());
async function channel(id) {
  const opt = await api.query.computeChannel.channels(id);
  return opt.isNone ? null : opt.unwrap().toJSON();
}
function sendTx(tx, label) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; reject(new Error(`${label}: no finality after 180 s`)); } }, 180000);
    tx.signAndSend(pair, ({ status, dispatchError, events }) => {
      if (dispatchError && !done) {
        done = true; clearTimeout(timer);
        const m = dispatchError.isModule ? api.registry.findMetaError(dispatchError.asModule) : null;
        return reject(new Error(`${label}: ${m ? `${m.section}.${m.name}` : dispatchError.toString()}`));
      }
      if (status.isFinalized && !done) {
        done = true; clearTimeout(timer);
        resolve(events.filter(({ event }) => event.section === "computeChannel").map(({ event }) => event.method));
      }
    }).catch((e) => { if (!done) { done = true; clearTimeout(timer); reject(e); } });
  });
}

// ---------- step 1: refund stuck channels ----------
// a channel we gave up on is gone/closed: did the miner settle it after all (escrow not back)?
async function settledLate(id) {
  const meta = st.pendingMeta?.[id];
  if (!meta) return false;
  delete st.pendingMeta[id];
  const free = await freeBal();
  if (free >= meta.freeAtFail + meta.escrow * 0.5) return false;   // escrow came back: refunded by someone
  const x = stat(st, meta.miner);
  x.fail = Math.max(0, x.fail - 1); recordOk(st, meta.miner);
  st.spent = (st.spent || 0) + meta.escrow;
  st.spentSinceClaim = (st.spentSinceClaim || 0) + meta.escrow;
  saveState(st);
  log(`LATE SETTLED ✅ ${meta.escrow} FLOP to ${meta.miner.slice(0, 8)}… (miner closed the channel after the CLI gave up) [${minerTag(st, meta.miner)}] — total spent by this loop ${st.spent.toFixed(2)}`);
  return true;
}
async function recover(id) {
  for (;;) {
    await ensureApi();
    const ch = await channel(id);
    if (!ch) {
      if (!(await settledLate(id))) log(`channel ${id.slice(0, 12)}… closed — nothing to refund`);
      return true;
    }
    if (ch.agent !== ME) { log(`channel ${id.slice(0, 12)}… is not this wallet's — skipping`); return true; }
    const state = Object.keys(ch.state)[0];
    const now = await head();
    let deadline, tx, label;
    if (/^open$/i.test(state)) {
      deadline = Number(ch.openedAt) + Number(ch.sla?.maxDuration ?? ch.maxDuration) + 30;   // +30 blocks: a refund sent right at the edge failed with SessionNotExpired and still paid its fee
      tx = api.tx.computeChannel.timeout(id); label = "timeout";
    } else if (/pending/i.test(state)) {
      deadline = Number(ch.openedAt) + Number(api.consts.computeChannel.ackWindow.toString()) + 5;
      tx = api.tx.computeChannel.expireForceOpen(id); label = "expireForceOpen";
    } else {
      // closed / settled / refunded / timedOut … : nothing left to recover on this channel
      if (!(await settledLate(id)))
        log(`channel ${id.slice(0, 12)}… is ${state} (escrow ${ch.escrow != null ? toF(ch.escrow) : "?"}) — nothing to refund, free ${(await freeBal()).toFixed(4)}`);
      return true;
    }
    if (now < deadline) {
      const wait = Math.min(600, (deadline - now) * 2 + 10);
      log(`channel ${id.slice(0, 12)}… ${state}, escrow ${ch.escrow != null ? toF(ch.escrow) : "?"} — refund possible at block ${deadline} (now ${now}), waiting ${wait}s`);
      await sleep(wait); continue;
    }
    const mult = await feeMultiplier();
    if (mult != null && mult > MAX_FEE_MULT) {
      // the escrow is safe and cannot be claimed by the miner any more: refund later, when it is cheap
      log(`channel ${id.slice(0, 12)}… can be refunded, but fee multiplier is ${mult.toFixed(1)}x > ${MAX_FEE_MULT}x — waiting`);
      await sleep(Math.max(FEE_WAIT_S, 120)); continue;
    }
    const fee = toF((await tx.paymentInfo(pair)).partialFee.toString());
    const free = await freeBal();
    if (free < fee * 1.1) {
      notify(`Refund ${label} needs ~${fee.toFixed(3)} FLOP fee but free balance is ${free.toFixed(3)}. Send ~${(fee * 1.2).toFixed(2)} FLOP to ${ME}. Re-checking every 10 min.`);
      await sleep(600); continue;
    }
    try {
      const ev = await sendTx(tx, label);
      if (st.pendingMeta) delete st.pendingMeta[id];
      log(`refund ${label} finalized for ${id.slice(0, 12)}… events: ${ev.join(",")} — free now ${(await freeBal()).toFixed(4)}`);
      return true;
    } catch (e) {
      log(`refund failed: ${e.message} — retry in 5 min`);
      await sleep(300);
    }
  }
}

// channels this wallet opened since a given block (used when the CLI did not report one, or after a restart)
async function findMyChannels(fromBlock) {
  const to = await head();
  const out = [];
  const blocks = [];
  for (let b = Math.max(fromBlock, to - 950); b <= to; b++) blocks.push(b);
  const scan = async (b) => {
    try {
      const hash = await api.rpc.chain.getBlockHash(b);
      const events = await api.query.system.events.at(hash);
      for (const { event } of events) {
        if (event.section === "computeChannel" && /ForceOpenRequested|ChannelOpened/.test(event.method)
          && event.data.some((d) => d.toString() === ME)) {
          const id = event.data[0].toHex();
          if (!out.includes(id)) out.push(id);
        }
      }
    } catch {}   // pruned or unavailable block
  };
  for (let i = 0; i < blocks.length; i += 25) {           // 25 blocks in parallel
    await Promise.all(blocks.slice(i, i + 25).map(scan));
    if (i % 250 === 0 && blocks.length > 100) log(`  scanned ${Math.min(i + 25, blocks.length)}/${blocks.length} blocks`);
  }
  return out;
}
async function findOpenedChannel(fromBlock) { return (await findMyChannels(fromBlock)).pop() || null; }

// ---------- step 3: pick an offer ----------
// ---------- miner track record ----------
// st.stats[miner] = { ok, fail, lastFail }. Seeded from older state (st.good) on first use.
function stat(st, m) {
  st.stats = st.stats || {};
  if (!st.stats[m]) st.stats[m] = { ok: st.good?.[m] || 0, fail: 0, lastFail: st.failed?.[m] || 0 };
  return st.stats[m];
}
const rate = (x) => (x.ok + 1) / (x.ok + x.fail + 2);                 // smoothed success rate
const proven = (x) => x.ok >= PROVEN_MIN_OK && rate(x) >= PROVEN_MIN_RATE;
function cooling(st, m, now = Date.now()) {
  const x = stat(st, m);
  if (!x.lastFail) return false;
  const pause = proven(x) ? PROVEN_COOLDOWN_MIN * 60e3 : FAIL_COOLDOWN_H * 3600e3;
  return x.lastFail > now - pause;
}
function recordOk(st, m) { const x = stat(st, m); x.ok++; st.good = st.good || {}; st.good[m] = x.ok; }
function recordFail(st, m) { const x = stat(st, m); x.fail++; x.lastFail = Date.now(); st.failed = st.failed || {}; st.failed[m] = x.lastFail; }
function minerTag(st, m) { const x = stat(st, m); return `${x.ok}✓/${x.fail}✗${proven(x) ? " proven" : ""}`; }

// model size from a slug like "qwen/qwen3-32b" -> 32 (bigger models settled more consistently for others)
const modelSize = (slug) => { const m = String(slug).match(/(\d+(?:\.\d+)?)b\b/i); return m ? Number(m[1]) : 0; };
// is the miner's session endpoint answering at all? (any HTTP reply counts; timeout / DNS / refused do not)
async function endpointUp(url) {
  try { await fetch(url, { method: "GET", signal: AbortSignal.timeout(6000), headers: { "user-agent": "flop-loop" } }); return true; }
  catch { return false; }
}
async function pickOffer(st, plan) {
  const r = await fetch(OFFERS_URL, { headers: { "user-agent": "flop-loop" } });
  const j = await r.json();
  const list = Array.isArray(j) ? j : (j.offers || j.data || []);
  const now = Date.now();
  const cands = [];
  // trusted miners get the planned escrow; untested / shaky ones only a small probe escrow
  const escrowFor = (m, minE) => {
    const x = stat(st, m);
    const base = proven(x) ? plan.escrow : Math.min(plan.escrow, Math.max(plan.floor, PROBE_ESCROW || 0));
    return Math.max(base, Math.ceil(minE * 100) / 100);
  };
  for (const o of list) {
    const miner = o.offer?.miner;
    if (!miner || miner.length !== 48 || OWN_MINERS.has(miner) || cooling(st, miner, now)) continue;
    // "ready + queue empty": routable, capacity fits and at least one free slot
    if (!o.capacity_fits || o.routable === false || !o.endpoint || !o.model_slug) continue;
    if (o.capacity_free_slots != null && Number(o.capacity_free_slots) <= 0) continue;
    const minE = Number(BigInt(o.offer.minEscrow) * 10000n / UNIT) / 1e4;
    const escrow = escrowFor(miner, minE);
    if (escrow > plan.maxEscrow) continue;
    cands.push({ miner, endpoint: o.endpoint, model: o.model_slug, escrow, x: stat(st, miner),
      free: Number(o.capacity_free_slots ?? 1), inFeed: true });
  }
  for (const p of PREFER) {
    if (OWN_MINERS.has(p.miner) || cooling(st, p.miner, now) || cands.some((c) => c.miner === p.miner)) continue;
    // preferred but not in the feed right now: readiness unknown, so it goes after the ready ones
    cands.push({ miner: p.miner, endpoint: p.endpoint, model: p.model, escrow: escrowFor(p.miner, 0), x: stat(st, p.miner), free: 0, inFeed: false });
  }
  const rank = (c) => { const i = PREFER.findIndex((p) => p.miner === c.miner); return i < 0 ? 999 : i; };
  cands.sort((a, b) =>
    proven(b.x) - proven(a.x)                                     // proven miners first …
    || (proven(a.x) && proven(b.x) ? rate(b.x) - rate(a.x) || b.x.ok - a.x.ok : 0)   // … best record first
    || (a.x.fail > 0) - (b.x.fail > 0)                            // then never-failed before failed-once
    || (b.x.ok > 0) - (a.x.ok > 0)
    || (BIG_MODEL_FIRST ? modelSize(b.model) - modelSize(a.model) : 0)   // bigger model first (32b > 14b > 8b)
    || (b.inFeed - a.inFeed) || (b.free - a.free)                 // ready, emptiest queue first
    || rank(a) - rank(b) || a.escrow - b.escrow);
  // check the endpoint answers before locking any escrow; skip dead ones
  for (const c of cands.slice(0, 8)) {
    if (await endpointUp(c.endpoint)) return c;
    log(`skip ${c.endpoint}: endpoint not answering`);
    stat(st, c.miner).lastFail = Date.now() - Math.max(0, FAIL_COOLDOWN_H * 3600e3 - 3600e3);   // endpoint down: retry it in ~1 h
  }
  return null;
}

// ---------- step 4: one session ----------
function runSession(o, prompt) {
  return new Promise((resolve) => {
    const flop = execSync("command -v flop", { shell: "/bin/zsh" }).toString().trim();
    const a = ["--network", "testnet", "--rpc", RPC, "--rpc-timeout", "60000", "session", "run",
      "--keystore", KEYSTORE, "--password-env", "FLOP_KEY_PASSWORD",
      "--miner", o.miner, "--endpoint", o.endpoint, "--model", o.model, "--prompt", prompt,
      "--max-flop", String(o.escrow), "--max-tokens", MAX_TOKENS, "--max-duration", MAX_DURATION,
      "--via", "force", "--json"];
    const p = spawn(flop, a, { env: process.env });
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { out += d; });
    const kill = setTimeout(() => { log("session CLI took too long — stopping it (channel will be refunded)"); p.kill("SIGTERM"); },
      (Number(MAX_DURATION) + 120) * 1000);
    p.on("close", () => {
      clearTimeout(kill);
      let res = {};
      // the CLI's --json result is the last block that starts with "{" at the beginning of a line
      const at = ("\n" + out).lastIndexOf("\n{");
      try { res = at >= 0 ? JSON.parse(out.slice(at).trim()) : {}; } catch {}
      resolve({ res, raw: out });
    });
  });
}

// ---------- main ----------
await connect();
const st = loadState();
st.pending = st.pending || [];
if (args.includes("--stats")) {
  const rows = Object.entries(st.stats || {}).map(([m, x]) => ({ m, ...x, r: rate(x) })).sort((a, b) => b.ok - a.ok || b.r - a.r);
  console.log("miner                                              ok  fail  rate  status");
  for (const x of rows) console.log(`${x.m}  ${String(x.ok).padStart(3)}  ${String(x.fail).padStart(4)}  ${x.r.toFixed(2)}  ${proven(x) ? "proven" : ""}${cooling(st, x.m) ? " cooling" : ""}`);
  console.log(`spent by loop ${(st.spent || 0).toFixed(2)} · since last refill ${(st.spentSinceClaim || 0).toFixed(2)} · refills 24h ${(st.claims || []).filter((t) => t > Date.now() - 864e5).length}`);
  process.exit(0);
}
if (args.includes("--reset-fails")) { st.failed = {}; for (const x of Object.values(st.stats || {})) { x.fail = 0; x.lastFail = 0; } st.count = 0; log("cleared the skipped-miner list and today's session count"); }
if (recoverArg && /^0x[0-9a-fA-F]{64}$/.test(recoverArg) && !st.pending.includes(recoverArg)) st.pending.push(recoverArg);
const scanArg = args.includes("--scan-from") ? Number(args[args.indexOf("--scan-from") + 1]) : null;
const scanFrom = Number.isFinite(scanArg) && scanArg > 0 ? scanArg : st.inflight?.startBlock;
if (scanFrom) {
  log(`looking for channels opened by this wallet since block ${scanFrom} (a session was interrupted)…`);
  for (const id of await findMyChannels(scanFrom)) {
    if ((await channel(id)) && !st.pending.includes(id)) { st.pending.push(id); log(`found still-open channel ${id} — will refund it`); }
  }
  delete st.inflight;
}
saveState(st);
log(`start — wallet ${ME}, dynamic escrow ≈${Math.round(ESCROW_FRAC * 100)}% of balance (floor ${ESCROW_MIN}/${FLOOR_MID}/${FLOOR_HIGH} by fee mode, cap ${ESCROW_MAX}), reserve ≥${RESERVE}, max fee ${MAX_FEE_MULT}x, ${MAX_CLAIMS_24H} refills/24h`);

let prompts = 0;
let feeWaitLogged = 0;
for (;;) {
  try {
    await ensureApi();
    // 1. refunds first
    while (st.pending.length) {
      await recover(st.pending[0]);
      st.pending.shift(); saveState(st);
    }
    // 2. fee mode + balance plan
    let free = await freeBal();
    if (!st.high || free > st.high) st.high = free;
    st.claims = (st.claims || []).filter((t) => t > Date.now() - 24 * 3600e3);
    if (st.lowSince != null && free >= st.lowSince + 1) {
      st.claims.push(Date.now());
      notify(`Refill arrived: +${(free - st.lowSince).toFixed(2)} → ${free.toFixed(2)} FLOP (claim ${st.claims.length}/${MAX_CLAIMS_24H} in 24h). Resuming sessions.`);
      st.lowSince = null; st.high = free; st.spentSinceClaim = 0; st.claimWaitLogged = 0;
      try { unlinkSync(CLAIM_NOW); } catch {}
    }
    saveState(st);
    const mult = await feeMultiplier();
    if (mult != null && mult > MAX_FEE_MULT) {
      if (!feeWaitLogged || Date.now() - feeWaitLogged > 600e3) {
        log(`chain fee multiplier ${mult.toFixed(1)}x > ${MAX_FEE_MULT}x — re-checking every ${FEE_WAIT_S}s`);
        feeWaitLogged = Date.now();
      }
      await sleep(FEE_WAIT_S); continue;
    }
    const mode = mult == null ? { name: "unknown", floor: FLOOR_MID, resFrac: 0.25 }
      : mult > HIGH_FEE ? { name: "high", floor: FLOOR_HIGH, resFrac: 0.4 }
      : mult >= LOW_FEE ? { name: "mid", floor: FLOOR_MID, resFrac: 0.2 }
      : { name: "low", floor: ESCROW_MIN, resFrac: 0.15 };
    const floor = Math.max(ESCROW_MIN, mode.floor);
    const reserveFor = (e) => Math.max(RESERVE, e * mode.resFrac);
    // biggest escrow we can afford while keeping the reserve, and the target (~1/3 of the balance)
    const affordMax = Math.floor(Math.min(free - RESERVE, free / (1 + mode.resFrac)) * 100) / 100;
    const target = Math.min(ESCROW_MAX, Math.max(floor, Math.round(free * ESCROW_FRAC * 100) / 100));
    const escrowPlan = Math.min(target, affordMax);
    const spentSince = st.spentSinceClaim || 0;
    // 3. claim strategy: (a) cannot afford one more session, or (b) first claim of the day with a small
    //    balance and little spend, where the 10-FLOP minimum is worth more than 2x the spend
    const cantAfford = escrowPlan < floor;
    const earlyBonus = st.claims.length === 0 && spentSince >= 0.5 && Math.floor(2 * PAID_SHARE * spentSince) < 10 && free < EARLY_CLAIM_BELOW;
    const pctStop = STOP_PCT > 0 && free <= st.high * STOP_PCT / 100;
    if (st.lowSince != null || cantAfford || earlyBonus || pctStop) {
      if (st.claims.length >= MAX_CLAIMS_24H && st.lowSince == null) {
        const nextAt = new Date(Math.min(...st.claims) + 24 * 3600e3);
        if (!st.claimWaitLogged) {
          notify(`Balance ${free.toFixed(2)} FLOP, but ${st.claims.length} refills were already claimed in 24h. Next claim from ${nextAt.toISOString().slice(11, 16)} UTC.`);
          st.claimWaitLogged = 1; saveState(st);
        }
        if (!cantAfford) { /* still able to spend: keep going without a claim */ }
        else { await sleep(600); continue; }
      } else {
        if (st.lowSince == null) {
          st.lowSince = free; saveState(st);
          writeFileSync(CLAIM_NOW, new Date().toISOString());
          const why = cantAfford ? `cannot afford another ${floor}+ FLOP session (${mode.name} fees)`
            : earlyBonus ? `first claim of the day: 10-FLOP minimum beats 2× ${spentSince.toFixed(2)}`
            : `≤${STOP_PCT}% of ${st.high.toFixed(2)}`;
          notify(`Balance ${free.toFixed(2)} FLOP, spent ${spentSince.toFixed(2)} since last refill — ${why}. Paused, asking the faucet bot for the refill (expect ~${Math.max(10, Math.floor(2 * PAID_SHARE * spentSince))} FLOP).`);
        }
        if (!existsSync(CLAIM_NOW)) writeFileSync(CLAIM_NOW, new Date().toISOString());
        await sleep(600); continue;
      }
    }
    // daily session cap
    if (st.day !== today()) { st.day = today(); st.count = 0; saveState(st); }
    if (st.count >= MAX_PER_DAY) { log(`daily cap ${MAX_PER_DAY} sessions reached — waiting for the next UTC day`); await sleep(1800); continue; }
    // 4. offer for this plan
    const plan = { escrow: Math.max(floor, Math.round(escrowPlan * 100) / 100), maxEscrow: affordMax, floor };
    const o = await pickOffer(st, plan);
    if (!o) { log(`no ready miner for escrow ${plan.escrow}–${plan.maxEscrow} FLOP right now — retry in 5 min`); await sleep(300); continue; }
    if (free < o.escrow + reserveFor(o.escrow)) { log(`escrow ${o.escrow} + reserve ${reserveFor(o.escrow).toFixed(2)} > free ${free.toFixed(3)} — waiting`); await sleep(600); continue; }
    log(`plan: fees ${mult != null ? mult.toFixed(1) + "x" : "?"} (${mode.name}), free ${free.toFixed(2)}, escrow ${o.escrow} (target ${target}, max ${affordMax}), reserve ${reserveFor(o.escrow).toFixed(2)}, spent since refill ${spentSince.toFixed(2)}, refills 24h ${st.claims.length}/${MAX_CLAIMS_24H}`);
    // 4. session
    const startBlock = await head();
    log(`session #${st.count + 1} today → ${o.endpoint} (${o.miner.slice(0, 8)}…) ${o.model}, escrow ${o.escrow}${o.escrow < plan.escrow ? " (probe)" : ""}, free ${free.toFixed(3)} [${minerTag(st, o.miner)}]`);
    st.count++; st.inflight = { startBlock, miner: o.miner }; saveState(st);
    const { res, raw } = await runSession(o, PROMPTS[prompts++ % PROMPTS.length]);
    await ensureApi();
    delete st.inflight;
    if (res.ok !== false && res.cooperative === true && res.settle_tx) {
      recordOk(st, o.miner);
      st.spent = (st.spent || 0) + o.escrow;
      st.spentSinceClaim = (st.spentSinceClaim || 0) + o.escrow;
      saveState(st);
      log(`SETTLED ✅ ${o.escrow} FLOP to ${o.miner.slice(0, 8)}… [${minerTag(st, o.miner)}] tx ${res.settle_tx} — total spent by this loop ${st.spent.toFixed(2)}`);
    } else if (/fee multiplier/i.test(res.message || raw) && !res.channel) {
      // not the miner's fault and nothing was opened: do not count it or skip that miner
      st.count--; saveState(st);
      log(`fee multiplier too high, nothing opened — re-checking every ${FEE_WAIT_S}s (${(res.message || "").slice(0, 120)})`);
      await sleep(FEE_WAIT_S); continue;
    } else {
      recordFail(st, o.miner);
      const id = res.channel || await findOpenedChannel(startBlock);
      log(`session not settled (${res.code || "no JSON"}: ${(res.message || raw.slice(-200)).replace(/\s+/g, " ").slice(0, 200)})`);
      if (id) {
        const ch = await channel(id);
        if (ch) {
          st.pending.push(id);
          // remember what we expect, so a late settle (miner closes after the CLI gave up) is counted
          st.pendingMeta = st.pendingMeta || {};
          st.pendingMeta[id] = { miner: o.miner, escrow: o.escrow, freeAtFail: await freeBal() };
          log(`channel ${id} still holds escrow — will refund it before anything else [${minerTag(st, o.miner)}]`);
        }
        else log(`channel ${id} already closed`);
      } else log("no channel was opened — nothing locked");
      saveState(st);
    }
    await sleep(GAP_S);
  } catch (e) {
    log(`error: ${e.message || e} — retry in 2 min`);
    await sleep(120);
  }
}
