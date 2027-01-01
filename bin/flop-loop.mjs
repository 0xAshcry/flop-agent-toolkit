#!/usr/bin/env node
// flop-loop.mjs v9 — FLOP Testnet agent: spend → settle → vouchers → 2x faucet refill, in a safe loop.
//
//   caffeinate -i node bin/flop-loop.mjs                  (macOS; Ctrl+C is safe: open channels are found again on restart)
//   node bin/flop-loop.mjs --recover 0x<id> [0x<id> …]     (queue old stuck channels for refund)
//   node bin/flop-loop.mjs --scan-from <block>            (find channels left open by an interrupted run)
//   node bin/flop-loop.mjs --stats                        (miner track record)
//   node bin/flop-loop.mjs --reset-fails                  (forget skipped miners and today's session count)
//
// What runs (details and diagrams: docs/FLOW.md, docs/SCHEMES.md):
//   • Scheduler: starts up to PARALLEL sessions at the same time, at least STAGGER_S apart, each on a
//     different miner (sharding). Before each start: fee gate (wait above MAX_FEE_MULT), fee mode,
//     escrow plan (≈ ESCROW_FRAC of the balance, floor by mode, cap ESCROW_MAX, reserve per open session),
//     claim strategy (3 refills / 24 h, refill = floor(2 × settled escrow)).
//   • Sessions: one `flop session run --via force` each, killed after SESSION_TIMEOUT. Cooperative settle =
//     success. Anything else: the channel goes to the refund queue and the slot is free again at once.
//   • Refunder (in the background): refunds queued channels (timeout / expireForceOpen) once their deadline
//     has passed and fees are acceptable. A channel that disappears before we refund it is classified from
//     its chain events: refunded by someone else, or LATE SETTLED by the miner (counted as spend).
//   • Transactions from this wallet are serialized (session open and refunds never sign at the same moment),
//     so parallel sessions do not collide on the account nonce.
//   • Miners: FLOPMesh offers plus the public settle tracker (TRACKER_URL: settles in the last hour, 24 h
//     success rate). Order: miners that settled for you, then miners the tracker shows settling right now,
//     then MODEL_RANK (8b → 14b → 4b → 32b-fp8). Probe escrow for untested ones, never OWN_MINERS, the
//     endpoint must answer before escrow is locked.
//   • Opening (v8): --via auto with the official signed-offer indexer. A miner-signed offer opens a channel the
//     miner already agreed to (no "pendingAck" wait); without a matching offer the CLI falls back to force.
//   • Balance guard (v9): every session must leave enough for its own open fee (measured from earlier opens)
//     plus a refund fee for each channel that might still need one (running + queued + the new one), with the
//     refund fee read from the chain at the current multiplier. The wallet never runs dry with escrow locked.
//   • Built-in faucet lane (v9, FAUCET=builtin): when the balance can no longer pay for a safe session, the loop
//     claims the refill itself — waits for the 24 h window, keeps one nonce until a final result, retries busy
//     replies every 3–4 min, waits longer while the faucet is empty — logs every step, and resumes the agent
//     as soon as the refill lands. FAUCET=bot keeps the old claim-gate / claim-now hand-off.
//   • Refunds (v8): due channels are refunded together in one utility.batchAll (up to REFUND_BATCH) to share
//     the fee; Settling channels are finalized after their challenge window; a refund that would cost about
//     as much as it frees waits for lower fees.
//
// Settings: environment or <agent dir>/flop.env (see docs/CONFIG.md). The keystore password is only
// passed to the CLI through --password-env. State: <agent dir>/loop-state.json. Log: ~/flop-loop.log.
// Notifications: macOS banner, plus DISCORD_WEBHOOK if set.
import { createRequire } from "node:module";
import { execSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, existsSync, unlinkSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";

const VERSION = "v10.4.3";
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
const PARALLEL = Math.max(1, Number(E("PARALLEL", "2")));           // sessions running at the same time
const STAGGER_S = Number(E("STAGGER_S", "60"));                     // min gap between two session starts
const OPEN_HOLD_S = Number(E("OPEN_HOLD_S", "30"));                 // after a start, no other tx from this wallet for this long
const ESCROW_MIN = Number(E("ESCROW_MIN", "0.52"));     // v10.4: 0.52 (not 0.5) so a settle pays the miner >= 0.425 and the refill gate opens
const ESCROW_MAX = Number(E("ESCROW_MAX", "6"));        // hard cap per session (preset data: 6 is cheaper per voucher than 2, and a failure costs less than 10)
const RESERVE = Number(E("RESERVE", "0.8"));            // minimum kept free for open fee + a possible refund fee
const STOP_PCT = Number(E("STOP_PCT", "0"));            // optional extra pause at or below this % of the last high (0 = off)
// v10: long sessions — several turns in ONE channel (SDK LongSession): one open fee for all turns, and every turn
// re-processes the growing conversation, so Gn (and the voucher) grows with each turn. 1 = classic single-turn CLI session.
// v10.3 long-haul: the turn count of each long session is planned per offer — min(offer maxTurns, max_turns,
// what the balance can cover) — instead of a fixed SESSION_TURNS. Settings live in <agent dir>/haul.json
// (re-read every loop; see docs/CONFIG.md) or in env (HAUL_MODE, HAUL_MIN_TURNS, HAUL_MAX_TURNS, …).
// voucher = min(escrow, Gn × 2e-8), so a long-haul escrow is sized to the voucher it can earn (+5%).
const HAUL_FILE = E("HAUL_FILE", `${AGENT_DIR}/haul.json`);
// v10.4.3: LAST_SHOT=1 — when the faucet wants a paid session first and the normal reserve makes that impossible,
// open ONE minimum session with almost no reserve (if it fails, its escrow stays locked until fees drop)
const LAST_SHOT = E("LAST_SHOT", "0") === "1";
const LAST_SHOT_RESERVE = Number(E("LAST_SHOT_RESERVE", "0.02"));
let lastShot = false;
function haul() {
  let f = {};
  try { f = JSON.parse(readFileSync(HAUL_FILE, "utf8")); } catch {}
  // v10.4: mode "volume" = shorter long-haul sessions (profile from flop_farmOS by @frianowzki): more settles, smaller risk each
  const mode = String(f.mode || E("HAUL_MODE", "short")).toLowerCase();
  const l = (mode === "volume" ? (f.volume || { min_turns: 12, max_turns: 48 }) : f.long) || {};
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : Number(d));
  return {
    on: !lastShot && (mode === "long" || mode === "volume"), mode,
    min: Math.max(2, num(l.min_turns, E("HAUL_MIN_TURNS", "20"))),
    max: Math.min(1024, Math.max(2, num(l.max_turns, E("HAUL_MAX_TURNS", "400")))),
    secPerTurn: Math.max(3, num(l.sec_per_turn, E("HAUL_SEC_PER_TURN", "20"))),
    escrowCap: Math.max(0.5, num(l.escrow_cap, E("HAUL_ESCROW_CAP", "10"))),
  };
}
const HAUL_AT_START = haul().on;   // mode short ↔ long needs a restart; turn limits are re-read live
const TURNS = Math.max(1, Number(E("SESSION_TURNS", HAUL_AT_START ? "4" : "1")));   // opt-in: SESSION_TURNS=4 · long-haul plans per offer
const MAX_TOKENS = E("MAX_TOKENS", TURNS > 1 ? "32" : "1024");   // per turn; v10.2: Gn is driven by the prompt, so long sessions only need a short answer
const MIN_TOKENS = Math.min(Number(MAX_TOKENS), Number(E("MIN_TOKENS", TURNS > 1 ? "16" : "256")));     // per-miner floor when a miner's calibrated allowance is too small
// v9.1 escrow mode: auto = follow the faucet rule (refill = 2x settled escrow → keep the balance plan; refill stops
// tracking escrow → use each miner's minimum offer) · plan = always the balance plan · min = always the offer minimum
const ESCROW_MODE = E("ESCROW_MODE", "auto");
const MAX_DURATION = E("MAX_DURATION", "300");          // channel SLA passed to the CLI
const SESSION_TIMEOUT = Math.max(Number(E("SESSION_TIMEOUT", "600")), Number(MAX_DURATION) + 60);   // kill the CLI after this
const MAX_PER_DAY = Number(E("MAX_SESSIONS_PER_DAY", "60"));
const FAIL_COOLDOWN_H = Number(E("FAIL_COOLDOWN_H", "6"));          // unproven miner that failed: skip this long
const PROVEN_COOLDOWN_MIN = Number(E("PROVEN_COOLDOWN_MIN", "30"));  // proven miner that failed once: short break
const PROVEN_MIN_OK = Number(E("PROVEN_MIN_OK", "2"));               // settles needed to count as proven …
const PROVEN_MIN_RATE = Number(E("PROVEN_MIN_RATE", "0.6"));         // … with at least this success rate
const PROBE_ESCROW = Number(E("PROBE_ESCROW", "0"));                 // escrow for untested miners (0 = mode floor)
const MAX_FEE_MULT = Number(E("MAX_FEE_MULT", "30"));               // wait while the chain fee multiplier is above this
// fee modes: minimum escrow and refund reserve depend on how expensive the chain is right now
const HIGH_FEE = Number(E("HIGH_FEE", "45"));        // above this: miners only serve big escrows
const LOW_FEE = Number(E("LOW_FEE", "20"));          // below this: small escrows are fine and fees are cheap
const FLOOR_HIGH = Number(E("FLOOR_HIGH", "3.3"));   // ~ miner break-even escrow at ~60x (Silk Nodes)
const FLOOR_MID = Number(E("FLOOR_MID", "1.5"));
const ESCROW_FRAC = Number(E("ESCROW_FRAC", "0.33"));      // escrow per session ≈ this share of the free balance
const PAID_SHARE = Number(E("PAID_SHARE", "1"));      // observed: refill = floor(2 × settled escrow), no 15% cut
// effective escrow mode (auto follows what the faucet refill showed last; see refill check in the main loop)
const escrowMinMode = () => ESCROW_MODE === "min" || (ESCROW_MODE === "auto" && st?.faucetRule === "flat");
const MAX_CLAIMS_24H = Number(E("MAX_CLAIMS_24H", "3"));    // faucet allows ~3 grants per IP per day
const EARLY_CLAIM_BELOW = Number(E("EARLY_CLAIM_BELOW", "15")); // small balance: take the 10-FLOP minimum early
// v10.2 faucet rules (since 17 Dec): a refill needs the last grant to have paid an independent miner >= 0.425 FLOP
// (the miner gets ~85% of the escrow, so >= 0.5 FLOP settled), and one wallet gets at most 100 FLOP per rolling 24 h
const REFILL_MIN_PAID = Number(E("REFILL_MIN_PAID", "0.425"));
const MINER_SHARE = Number(E("MINER_SHARE", "0.85"));
const FAUCET_CAP_24H = Number(E("FAUCET_CAP_24H", "100"));
const DRAIN_FILE = `${AGENT_DIR}/loop.drain`;   // v10.2: touch it → no new sessions, finish running ones, exit cleanly
const TESTED_CLI = E("TESTED_CLI", "0.12.2");    // the flop CLI version this loop was tested with
// model ranking ("auto"): earlier = preferred. Offers for models not in the list are skipped (empty list = any model).
const MODEL_RANK = E("MODEL_RANK", "qwen/qwen3-8b,qwen/qwen3-14b,qwen/qwen3-4b,qwen/qwen3-32b-fp8")
  .split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
// v10: only these models (empty = any). Long sessions are tuned for Qwen3-14B.
const MODEL_ONLY = E("MODEL_ONLY", "").split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
const FEE_WAIT_S = Number(E("FEE_WAIT_S", "60"));       // how often to re-check the fee multiplier (own RPC, not the faucet)
const REFUND_POLL_S = Number(E("REFUND_POLL_S", "30")); // how often the refunder looks at queued channels
const REFUND_BATCH = Math.max(1, Number(E("REFUND_BATCH", "16")));   // refunds per utility.batchAll (shared fee)
const VIA = E("SESSION_VIA", "offer");                   // v10.2: offer (stop if no signed offer fits) · auto (may fall back to a costly forced open) · force
const INDEXER = E("FLOP_INDEXER_URL", "https://mailbox.testnet.flop.network");   // official signed-offer indexer
const TRACKER_URL = E("TRACKER_URL", "https://flop.trackingport.com/api/miners"); // public settle tracker ("" = off)
// v10.4: flop-miner-doctor (public, read-only): per-miner healthTag / freeSlots / channelCeilingGn and an agent audit
// (stuck channels, refill spend gate). Idea from flop_farmOS by @frianowzki. "" = off.
const DOCTOR_URL = E("FLOP_DOCTOR_URL", "https://flop-miner-doctor.vercel.app").replace(/\/$/, "");
const TRACK_MIN_RATE = Number(E("TRACK_MIN_RATE", "0.7"));   // tracker 24 h success rate that counts as "good"
const TRACK_BAD_RATE = Number(E("TRACK_BAD_RATE", "0.4"));   // below this (with enough opens) an untested miner is skipped
const NO_THINK = E("NO_THINK", "1") !== "0";   // v9.2: on again — long thinking pushed sessions past the timeout
const FAUCET = E("FAUCET", "builtin");                       // builtin: this loop claims · bot: hand off to flop-faucet-loop.zsh
const REFUND_KEEP_X = Number(E("REFUND_KEEP_X", "1.5"));     // keep this many refund fees per channel that may need one
const FAUCET_BUSY_S = Number(E("FAUCET_BUSY_S", "180"));     // busy / not forwarded: retry after this + up to 60 s
const FAUCET_EMPTY_S = Number(E("FAUCET_EMPTY_S", "900"));   // faucet out of funds / low_balance: check again after this
const FAUCET_UNKNOWN_S = Number(E("FAUCET_UNKNOWN_S", "1860")); // outcome unknown: reconcile with the same nonce after this                 // add Qwen's /no_think hint: shorter, faster answers
const TESTNET_GENESIS = "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";
const RPC = E("LOOP_RPC", "wss://testnet.flop.network");   // your own RPC node is faster and more reliable
const RPC_FALLBACK = E("LOOP_RPC_FALLBACK", "wss://flop-testnet-rpc.publicnode.com");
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
// v9.2: context tasks. Input tokens count as processed work (Gn) and are fast for the miner (prefill), so each
// session sends a real document excerpt with a short review task instead of asking for a very long answer.
// Context: LOOP_CONTEXT_DIR (.md/.txt/.js/.mjs/.py/.json files) or, by default, this script's own source.
// The whole session is kept under GN_CAP_SESSION (default 250K Gn, the cap proposed in FLOP issue #3326).
// v10.1 long-session recipe (proven: Qwen3-14B, 4 turns × the SAME near-full-context prompt, 256 tokens, escrow 0.5):
// LONG_PROMPT=same → every turn sends one prompt that fills most of the model context (Gn grows ~quadratically with
// context length, so one full prompt beats a slowly growing chat); LONG_PROMPT=chat → v10 follow-up questions.
const LONG_PROMPT = E("LONG_PROMPT", "same");
const LONG_PROMPT_CHARS = Number(E("LONG_PROMPT_CHARS", "110000"));   // ≈ 30–35K tokens of document; Qwen3-14B holds 40,960
const LONG_ESCROW = Number(E("LONG_ESCROW", "0.52"));         // v10.4: 0.52 — a 0.48 settle paid 0.408 and the faucet answered 403 agent_spend_missing
const LONG_ESCROW_MAX = Number(E("LONG_ESCROW_MAX", "1"));    // skip miners whose offer asks more
const LONG_TIMEOUT = Number(E("LONG_TIMEOUT", "2400"));       // whole long session incl. the allowance wait before close
const SAME = TURNS > 1 && LONG_PROMPT === "same";
const CONTEXT_CHARS = Number(E("CONTEXT_CHARS", SAME ? String(LONG_PROMPT_CHARS) : TURNS > 1 ? "60000" : "16000"));   // document per session (≈ chars/4 tokens); 0 = no context
const GN_PER_TOKEN = Number(E("GN_PER_TOKEN", "32"));           // linear fallback for models without the formula below
const CHARS_PER_TOKEN = Number(E("CHARS_PER_TOKEN", "3.6"));    // rough; code/markdown tokenizes denser than prose
// G_n = (2·P·N + 4·d_attn·n_layer·N(N+1)/2) / 1e9, N = prompt + output tokens (fitted to Qwen3-14B: N 40,623 → 1,875,781)
const gnTurn = (nTok) => Math.round((2 * 14.8e9 * nTok + 2 * 2.04e5 * nTok * (nTok + 1)) / 1e9);
const GN_CAP_SESSION = Number(E("GN_CAP_SESSION", SAME ? "8000000" : TURNS > 1 ? "3000000" : "250000"));   // estimated Gn per session (all turns); 0 = no cap
const TASKS_DEFAULT = [
  "Review the document excerpt below. Give: (1) a 5-bullet summary, (2) the 3 most important risks, bugs or unclear parts, (3) 3 concrete improvements. Under 400 words.",
  "Read the excerpt below and write a short technical brief for a new team member: what it does, key terms, and 3 questions they should ask. Under 400 words.",
  "Audit the excerpt below for correctness and safety. List each issue with the line or section it refers to, why it matters, and a fix. At most 6 issues, under 400 words.",
  "Explain the excerpt below to a non-technical reader in plain language, then list 3 practical takeaways. Under 350 words.",
  "From the excerpt below, write a checklist of the steps or rules it describes (max 12 items), then note anything missing. Under 400 words.",
  "Summarize the excerpt below as release notes: what changed or exists, why, and what a user must do. Under 350 words.",
];
const TASKS = (() => {
  const f = process.env.LOOP_PROMPTS_FILE;
  if (f) try { const l = readFileSync(f, "utf8").split("\n").map((x) => x.trim()).filter(Boolean); if (l.length) return l; } catch {}
  return TASKS_DEFAULT;
})();
const CONTEXT = (() => {
  if (!(CONTEXT_CHARS > 0)) return { chunks: [], source: "off" };
  const files = [];
  const dir = process.env.LOOP_CONTEXT_DIR;
  if (dir) try {
    const walk = (d, depth) => { for (const n of readdirSync(d)) { if (n.startsWith(".") || n === "node_modules") continue;
      const p = `${d}/${n}`; let t; try { t = statSync(p); } catch { continue; }
      if (t.isDirectory()) { if (depth < 2) walk(p, depth + 1); } else if (/\.(md|txt|js|mjs|py|json)$/i.test(n) && t.size < 2e6) files.push(p); } };
    walk(dir, 0);
  } catch {}
  if (!files.length) files.push(fileURLToPath(import.meta.url));
  // never send key material, even if someone points LOOP_CONTEXT_DIR at the wrong folder
  const SECRET = /(seed|mnemonic|private[_ ]?key|password|keystore|encoded"|BEGIN [A-Z ]*PRIVATE|\b0x[0-9a-f]{64}\b|FLOP_KEY_PASSWORD=)/i;
  let maxChars = CONTEXT_CHARS;
  if (GN_CAP_SESSION > 0 && SAME) { while (maxChars > 2000 && TURNS * gnTurn(maxChars / CHARS_PER_TOKEN + Number(MAX_TOKENS)) > GN_CAP_SESSION) maxChars = Math.floor(maxChars * 0.95); }
  else if (GN_CAP_SESSION > 0) maxChars = Math.min(maxChars, Math.max(0, Math.floor((GN_CAP_SESSION / GN_PER_TOKEN / TURNS - Number(MAX_TOKENS) * (TURNS + 1) / 2 - 200) * 4)));
  const chunks = [];
  const fullChars = maxChars;
  if (SAME) maxChars = Math.min(maxChars, 30000);   // smaller pieces, joined up to the full size per prompt
  for (const f of files) {
    let text; try { text = readFileSync(f, "utf8"); } catch { continue; }
    const lines = text.split("\n").filter((l) => !SECRET.test(l));
    let cur = "";
    for (const l of lines) {
      if (cur.length + l.length + 1 > maxChars && cur.length > maxChars * 0.5) { chunks.push(`[${f.split("/").pop()}]\n${cur}`); cur = ""; }
      cur += l.slice(0, maxChars) + "\n";
    }
    if (cur.trim().length > 400) chunks.push(`[${f.split("/").pop()}]\n${cur}`);
  }
  return { chunks, source: dir && files[0] !== fileURLToPath(import.meta.url) ? `${files.length} file(s) in ${dir}` : "this script", maxChars: fullChars };
})();
let ctxAt = 0;
function buildPrompt() {
  const task = TASKS[prompts % TASKS.length];
  if (!CONTEXT.chunks.length) return task;
  if (SAME) {
    // one document of ~CONTEXT.maxChars built from the context files (in turn), task first
    let doc = "", i = ctxAt++;
    const all = CONTEXT.chunks;
    for (let k = 0; doc.length < CONTEXT.maxChars && k < all.length * 4; k++) doc += all[(i + k) % all.length] + "\n";
    return `${task}\n\n--- DOCUMENT ---\n${doc.slice(0, CONTEXT.maxChars)}\n--- END ---`;
  }
  const doc = CONTEXT.chunks[ctxAt++ % CONTEXT.chunks.length];
  return `${task}\n\n--- DOCUMENT EXCERPT ---\n${doc}\n--- END ---`;
}
const estGn = (prompt, outTok) => Math.round((prompt.length / 4 + outTok) * GN_PER_TOKEN);
// follow-up questions for turns 2..N of a long session (they keep the whole document in context)
const FOLLOWUPS = [
  "Go deeper on the most important risk you listed: explain the exact failure scenario step by step and how to detect it early. Under 200 words.",
  "Now propose a concrete fix or improvement for the second point, with a short code or config sketch if relevant. Under 200 words.",
  "Summarize everything discussed so far as a prioritized action list (max 8 items) with effort estimates. Under 200 words.",
  "Which part of the document would you test first, and how? Give 4 test cases. Under 200 words.",
  "Rewrite the document's main idea as a short explanation for a new teammate. Under 200 words.",
];

if (!process.env.FLOP_KEY_PASSWORD) { console.error(`FLOP_KEY_PASSWORD not found (env or ${AGENT_DIR}/flop.env)`); process.exit(1); }
const args = process.argv.slice(2);
const recoverArg = args.includes("--recover") ? args[args.indexOf("--recover") + 1] : null;
const LONG_WORKER = args[0] === "--long-worker";
const readOnly = args.includes("--stats") || LONG_WORKER;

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
const throttled = {};                           // log a repeating message at most every `s` seconds
function logEvery(key, s, msg) { if (!throttled[key] || Date.now() - throttled[key] > s * 1000) { throttled[key] = Date.now(); log(msg); } }

// ---------- single instance ----------
const running = new Map();   // session id -> { miner, escrow, reserve }
const busy = new Set();      // miners with a running session (sharding: one session per miner)
if (!readOnly) {
  if (existsSync(LOCK_FILE)) {
    const pid = Number(readFileSync(LOCK_FILE, "utf8"));
    let alive = false; try { process.kill(pid, 0); alive = true; } catch {}
    if (alive) { console.error(`another flop-loop is running (pid ${pid}) — stop it first`); process.exit(1); }
  }
  writeFileSync(LOCK_FILE, String(process.pid));
  const cleanup = () => { for (const f of [LOCK_FILE, GATE, CLAIM_NOW]) { try { unlinkSync(f); } catch {} } };
  writeFileSync(GATE, String(process.pid));
  process.on("exit", cleanup);
  process.on("SIGINT", () => { log(`stopped by Ctrl+C (${running.size} session(s) were running — their channels are found again on restart)`); process.exit(0); });
  process.on("SIGTERM", () => { log("stopped"); process.exit(0); });
}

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

// ---------- v10 long-session worker (child process: `node flop-loop.mjs --long-worker`, job in env LONG_JOB) ----------
// Opens one channel with the SDK's LongSession, runs the turns, closes it, and prints one JSON line shaped like
// `flop session run --json` so the scheduler handles it the same way.
if (LONG_WORKER) {
  const job = JSON.parse(process.env.LONG_JOB || "{}");
  const out = (o) => { console.log(JSON.stringify(o, (k, v) => (typeof v === "bigint" ? v.toString() : v))); };
  const sdkPath = [`${root}/@flop-labs/cli/node_modules/@flop-labs/sdk/dist/index.js`, `${root}/@flop-labs/sdk/dist/index.js`].find(existsSync);
  if (!sdkPath) { out({ ok: false, code: "NO_SDK", message: `@flop-labs/sdk not found under ${root}` }); process.exit(0); }
  const sdk = await import(pathToFileURL(sdkPath).href);
  const cc = sdk.computeChannel;
  const ATOMS = 10n ** 18n;
  const toAtoms = (f) => BigInt(Math.round(Number(f) * 1e6)) * 10n ** 12n;
  let client, session, journal, result = { ok: false };
  const gnTotal = { v: 0n }; let compl = 0n, finish = "", turnsDone = 0;
  try {
    client = await sdk.FlopClient.createWithKeypair(job.rpc, pair, { expectedGenesisHash: TESTNET_GENESIS });
    const capi = client.api;
    const submitter = new cc.FlopChainSubmitter(capi, client.signer, true);
    const gateway = (sdk.getFlopNetworkProfile?.("testnet")?.gateway) || "https://gateway.testnet.flop.network";
    const catalog = await cc.fetchCatalog(gateway, fetch);
    const want = String(job.model).toLowerCase(), tail = want.split("/").pop();
    const entry = catalog.find((m) => m.id.toLowerCase() === want) || catalog.find((m) => m.id.toLowerCase().split("/").pop() === tail);
    if (!entry) throw Object.assign(new Error(`model ${job.model} is not in the gateway catalog`), { code: "NO_MODEL" });
    const model = cc.directModelFromCatalog(entry, job.miner);
    const PREC = ["FP32", "FP16", "BF16", "INT8", "INT4", "Mixed"];
    const fin = await capi.rpc.chain.getFinalizedHead();
    const rawRoot = await (await capi.at(fin)).query.modelRegistry.measuredRoots(model.identity.modelHash, PREC[model.identity.precision]);
    if (!rawRoot?.isSome) throw Object.assign(new Error(`model ${job.model} has no measured root`), { code: "NO_ROOT" });
    const identity = { ...model.identity, measuredRoot: rawRoot.unwrap().toU8a(true) };
    mkdirSync(job.journalDir, { recursive: true, mode: 0o700 });
    journal = new cc.FileSpendJournal(job.journalDir, capi.genesisHash.toHex().toLowerCase(), submitter.payer);
    const worst = (env) => cc.worstCaseTurnGn(model.price, model.contextLength, env);
    const escrow = toAtoms(job.escrow), escrowMax = toAtoms(job.escrowMax || job.escrow);
    // capacity gate (read-only, finalized): free = burst cap − live reservations ≥ the channel rate, and the
    // session's Gn must fit well inside the channel window (need ≤ 0.6 × window blocks)
    try {
      for (let waited = 0; ; waited += 2.5) {
        const head = await capi.rpc.chain.getFinalizedHead();
        const at = await capi.at(head);
        const now = Number((await capi.rpc.chain.getHeader(head)).number.toString());
        const cap = Number((await at.query.hwCalibration.benchmarkBurstCaps(job.miner)).toJSON()?.capGflopsPerSec || 0);
        const rate = Number((await at.query.computeChannel.minerCapacityReservationRate(job.miner)).toString() || 0);
        const resv = (await at.query.computeChannel.minerCapacityReservations(job.miner)).toJSON() || [];
        const used = (Array.isArray(resv) ? resv : []).filter((r) => Number(r.lapsesAt ?? r.lapses_at ?? 0) > now).reduce((a, r) => a + Number(r.rateGnPerSec ?? r.rate_gn_per_sec ?? 0), 0);
        if (!cap || !rate) break;   // unknown → let the SDK decide
        const free = cap - used, need = job.estGnSession ? Math.ceil(job.estGnSession / rate) : 0;
        const windowBlocks = Math.floor(job.windowSeconds / 2);
        if (need && need > 0.6 * windowBlocks && job.haulMin) {
          // long-haul: fewer turns that still fit the miner's allowance window
          const perTurn = job.estGnSession / job.turns;
          const fit = Math.floor((0.6 * windowBlocks * rate) / perTurn);
          if (fit >= job.haulMin) { console.error(`turn 0/${job.turns}: auto turns ${job.turns} -> ${fit} (allowance window)`); job.estGnSession = fit * perTurn; job.turns = fit; continue; }
        }
        if (need && need > 0.6 * windowBlocks) throw Object.assign(new Error(`NEEDS_TOO_LONG: ${need} blocks of allowance > 0.6 × ${windowBlocks}`), { code: "NEEDS_TOO_LONG" });
        if (free >= rate) { console.error(`turn 0/${job.turns}: capacity ok (cap ${cap}, rate ${rate}, free ${free}, need ${need} blocks)`); break; }
        if (waited >= job.capWaitS) throw Object.assign(new Error(`CAPACITY_FULL: free ${free} < rate ${rate} after ${job.capWaitS}s`), { code: "CAPACITY_FULL" });
        await new Promise((r) => setTimeout(r, 2500));
      }
    } catch (e) { if (e.code) throw e; }   // storage not readable here → skip the gate
    session = await cc.LongSession.open({
      api: capi, submitter, journal, miner: job.miner, endpoint: job.endpoint, modelIdentity: identity,
      windowSeconds: job.windowSeconds, minOfferWindowSeconds: job.minOfferWindowSeconds, maxLockSeconds: job.maxLockSeconds,
      maxChannelPlanck: escrowMax, topUpPlanck: "required", budgetPlanck: escrowMax,
      maxFeeMultiplierRaw: BigInt(Math.round(job.maxFeeMult * 1e6)) * 10n ** 12n,
      maxTurns: Math.max(job.turns, 8), worstCaseTurnGn: worst, turnTimeoutSeconds: 600,
      ...(job.indexer ? { indexerUrl: job.indexer } : {}), walletEvidence: true,
    });
    const messages = [{ role: "user", content: job.prompt }];
    // v10.4 (idea from flop_farmOS by @frianowzki): the chain settles at most snapshot × elapsed blocks, with the
    // snapshot written at open. After turn 1 read it and fit the turn count; later, keep enough blocks to close.
    const chanInfo = async (chId) => {
      try {
        const cs = await capi.query.computeChannel.channelCalibrationSnapshots(chId);
        const snap = cs?.isSome ? Number(cs.unwrap().toJSON()?.capGflopsPerSec || 0) : 0;
        const raw = await capi.query.computeChannel.channels(chId);
        const c = (raw?.isSome ? raw.unwrap().toJSON() : raw?.toJSON?.()) || {};
        return { snap, openedAt: Number(c.openedAt ?? c.opened_at ?? 0), maxDur: Number(c.sla?.maxDuration ?? c.maxDuration ?? c.max_duration ?? 0) };
      } catch { return null; }
    };
    let gate = null, gateCh = null, lastHead = 0, lastTurnAt = 0; const turnBlocks = [];
    for (let i = 0; i < job.turns; i++) {
      const env = { version: cc.CHAT_TURN_VERSION, model: entry.id, messages: messages.slice(), max_tokens: job.maxTokens, temperature: 0.7 };
      let r;
      for (let attempt = 0; ; attempt++) {
        try { r = await session.turn(env, { requestId: `${job.runId}-t${i}` }); break; }   // same requestId: a retry never pays twice
        catch (e) {
          if (attempt >= 2 || !/5\d\d|timed? ?out|deadline|ECONNRESET|socket|WebSocket|fetch failed|temporar/i.test(String(e.message || e))) throw e;
          console.error(`turn ${i + 1}/${job.turns}: retry ${attempt + 1} after ${String(e.message || e).slice(0, 80)}`);
          await new Promise((res) => setTimeout(res, 5000));
        }
      }
      const text = cc.renderDirectChat(r.receipt, env).content || "";
      gnTotal.v += BigInt(r.receipt.gN ?? 0n);
      compl += BigInt(r.receipt.completionTokens ?? 0n);
      finish = r.receipt.finishReason || finish;
      turnsDone++;
      result.channel = r.channelId;
      console.error(`turn ${i + 1}/${job.turns}: Gn ${r.receipt.gN}, ${r.receipt.completionTokens ?? "?"} tokens`);
      if (job.haulMin && r.channelId && i + 1 < job.turns) {
        try {
          if (r.channelId !== gateCh) { gateCh = r.channelId; gate = await chanInfo(r.channelId); lastHead = 0; turnBlocks.length = 0;
            const perTurnGn = Number(gnTotal.v) / turnsDone;
            if (gate?.snap > 0 && gate.maxDur > 150 && perTurnGn > 0) {
              const budget = Math.floor(gate.snap * (gate.maxDur - 120) * 0.85);
              const fit = Math.floor(budget / perTurnGn);
              console.error(`turn ${i + 1}/${job.turns}: snapshot gate snap ${gate.snap}, budget ${(budget / 1e6).toFixed(1)}M Gn, ${(perTurnGn / 1e6).toFixed(2)}M/turn → fits ${fit} turns`);
              if (fit >= turnsDone && fit < job.turns) { console.error(`turn ${i + 1}/${job.turns}: auto turns ${job.turns} -> ${Math.max(turnsDone, fit)} (snapshot gate)`); job.turns = Math.max(turnsDone, fit); }
            }
          }
          if (gate?.openedAt && gate.maxDur && (i + 1) % 5 === 0) {
            const hd = Number((await capi.rpc.chain.getHeader()).number.toString());
            if (lastHead) turnBlocks.push(Math.max(1, (hd - lastHead) / Math.max(1, (i + 1) - lastTurnAt)));
            lastHead = hd; lastTurnAt = i + 1;
            if (turnBlocks.length >= 2) {
              const blk = turnBlocks.slice().sort((a, b) => a - b)[Math.floor(turnBlocks.length / 2)];
              const perTurn = blk + (gate.snap > 0 ? (Number(gnTotal.v) / turnsDone) / gate.snap : 0);
              const left = gate.openedAt + gate.maxDur - hd;
              const afford = Math.floor((left - 40) / perTurn);
              if (afford <= 0) { console.error(`turn ${i + 1}/${job.turns}: adaptive stop (left ${left} blocks)`); job.turns = i + 1; }
              else if (i + 1 + afford < job.turns) { console.error(`turn ${i + 1}/${job.turns}: auto turns ${job.turns} -> ${i + 1 + afford} (adaptive, left ${left} blocks)`); job.turns = i + 1 + afford; }
            }
          }
        } catch (e) { console.error(`turn ${i + 1}/${job.turns}: gate check skipped (${String(e.message || e).slice(0, 60)})`); }
      }
      if (!job.same && i + 1 < job.turns) messages.push({ role: "assistant", content: text }, { role: "user", content: job.followups[i % job.followups.length] });
    }
    const rep = await session.close(); session = null;
    const ch = (rep.channels || []).filter((c) => c.channel === result.channel)[0] || (rep.channels || []).slice(-1)[0];
    result = { ok: ch?.state === "closed", cooperative: ch?.state === "closed", settle_tx: ch?.state === "closed" ? `long-close (${turnsDone} turns)` : undefined,
      channel: ch?.channel || result.channel, state: ch?.state, debited: rep.debited, unresolved: rep.unresolved?.length || 0,
      turns: turnsDone, gn: gnTotal.v, completion_tokens: compl, finish_reason: finish,
      ...(ch?.state === "closed" ? {} : { code: "LONG_NOT_CLOSED", message: `channel ${ch?.state || "unknown"} after ${turnsDone} turn(s)${ch?.note ? `: ${ch.note}` : ""}` }) };
  } catch (e) {
    result = { ...result, ok: false, code: e.code || e.name || "LONG_FAILED", message: String(e.message || e), turns: turnsDone, gn: gnTotal.v };
    if (session) { try { const rep = await session.close(); result.state = (rep.channels || []).slice(-1)[0]?.state; } catch (e2) { result.closeError = String(e2.message || e2); } }
  }
  out(result);
  try { await client?.disconnect(); } catch {}
  process.exit(0);
}

let api;
let connecting = null;
async function connect() {
  for (const url of [RPC, ...RPC_FALLBACK.split(/\s+/)].filter(Boolean)) {
    const provider = new WsProvider(url);
    try {
      api = await Promise.race([ApiPromise.create({ provider, noInitWarn: true }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 30000))]);
      const g = api.genesisHash.toHex();
      if (g !== TESTNET_GENESIS) { log(`rpc ${url} is not FLOP Testnet (genesis ${g.slice(0, 10)}…) — skipping`); await api.disconnect().catch(() => {}); continue; }
      log(`rpc ${url}`);
      return;
    } catch (e) { log(`rpc ${url} failed: ${e.message}`); await provider.disconnect().catch(() => {}); }
  }
  throw new Error("no RPC reachable");
}
// scheduler and refunder share one connection: only one of them reconnects at a time
async function ensureApi() {
  if (api && api.isConnected) return;
  if (!connecting) connecting = (async () => { try { await api?.disconnect(); } catch {} await connect(); })().finally(() => { connecting = null; });
  await connecting;
}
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
// one transaction from this wallet at a time (session opens and refunds), so the account nonce never collides
let txChain = Promise.resolve();
function withTx(fn) { const p = txChain.then(fn, fn); txChain = p.catch(() => {}); return p; }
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

// ---------- fee estimates (v9) ----------
// refund fee: weight-based, the same for any channel, so a dummy channel id gives the current price
const feeCache = { at: 0, refund: null };
async function refundFeeEst() {
  if (feeCache.refund != null && Date.now() - feeCache.at < 300e3) return feeCache.refund;
  try { feeCache.refund = toF((await api.tx.computeChannel.timeout("0x" + "00".repeat(32)).paymentInfo(pair)).partialFee.toString()); feeCache.at = Date.now(); }
  catch { feeCache.refund = feeCache.refund ?? 0.5; }
  return feeCache.refund;
}
// open fee: measured from earlier session opens (balance drop minus escrow), scaled to the current multiplier
function openFeeEst(escrow, mult, refundFee) {
  const o = st.openFee;
  if (o && o.fee > 0 && o.mult > 0 && mult) return Math.max(0.05, o.fee * (mult / o.mult) * (0.6 + 0.4 * escrow / Math.max(0.5, o.escrow)));
  return Math.max(0.1, refundFee * 3);   // nothing measured yet: a force open costs a few refunds
}

// ---------- chain event scan ----------
// computeChannel events in [from, to] for which pred(event) is true; 25 blocks in parallel
async function scanEvents(from, to, pred, label = "") {
  const out = [];
  const blocks = [];
  for (let b = Math.max(from, to - 950); b <= to; b++) blocks.push(b);
  const scan = async (b) => {
    try {
      const hash = await api.rpc.chain.getBlockHash(b);
      const events = await api.query.system.events.at(hash);
      for (const { event } of events) if (event.section === "computeChannel" && pred(event)) out.push({ block: b, event });
    } catch {}   // pruned or unavailable block
  };
  for (let i = 0; i < blocks.length; i += 25) {
    await Promise.all(blocks.slice(i, i + 25).map(scan));
    if (label && i % 250 === 0 && blocks.length > 100) log(`  ${label}scanned ${Math.min(i + 25, blocks.length)}/${blocks.length} blocks`);
  }
  return out.sort((a, b) => a.block - b.block);
}
const hasData = (event, v) => event.data.some((d) => d.toString() === v);
// channels this wallet opened since a block (optionally only with one miner: parallel sessions use different miners)
async function findMyChannels(fromBlock, miner = null, label = "") {
  const hits = await scanEvents(fromBlock, await head(),
    (ev) => /ForceOpenRequested|ChannelOpened/.test(ev.method) && hasData(ev, ME) && (!miner || hasData(ev, miner)), label);
  return [...new Set(hits.map((h) => h.event.data[0].toHex()))];
}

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
const tokFor = (m) => Math.max(MIN_TOKENS, Math.min(Number(MAX_TOKENS), st.tokCap?.[m] || Infinity));
function minerTag(st, m) { const x = stat(st, m); return `${x.ok}✓/${x.fail}✗${proven(x) ? " proven" : ""}`; }
function countSettle(st, miner, escrow) {
  recordOk(st, miner);
  st.spent = (st.spent || 0) + escrow;
  st.spentSinceClaim = (st.spentSinceClaim || 0) + escrow;
  st.models = st.models || {};
}

// ---------- refunder (background) ----------
// what happened to a queued channel that disappeared before we refunded it? Look at its chain events.
async function resolveGone(id) {
  const meta = st.pendingMeta?.[id];
  if (!meta) { log(`channel ${id.slice(0, 12)}… closed — nothing to refund`); return; }
  const now = await head();
  const ev = await scanEvents(Math.max(meta.lastSeen || meta.startBlock || now - 600, now - 900), now,
    (e) => hasData(e, id) || (e.data[0] && e.data[0].toHex?.() === id));
  const names = ev.map((h) => h.event.method);
  const refunded = names.some((n) => /Refund|TimedOut|Expired/i.test(n));
  const settled = !refunded && names.some((n) => /Settle|Close|Paid|Finaliz/i.test(n));
  if (settled) {
    const x = stat(st, meta.miner);
    x.fail = Math.max(0, x.fail - 1);
    if (!x.fail) x.lastFail = 0;   // it did deliver: no cooldown
    countSettle(st, meta.miner, meta.escrow);
    if (meta.model) st.models[meta.model] = (st.models[meta.model] || 0) + 1;
    log(`LATE SETTLED ✅ ${meta.escrow} FLOP to ${meta.miner.slice(0, 8)}… (${names.join(",")}; miner closed the channel after the CLI gave up) [${minerTag(st, meta.miner)}] — total spent by this loop ${st.spent.toFixed(2)}`);
  } else if (refunded) {
    if (st.lowSince != null) st.lowSince += meta.escrow;   // escrow back: not a faucet refill
    log(`channel ${id.slice(0, 12)}… was refunded by someone else (${names.join(",")}) — escrow ${meta.escrow} is back`);
  } else {
    log(`channel ${id.slice(0, 12)}… closed, outcome not found in blocks ${meta.lastSeen}–${now} (${names.join(",") || "no events"}) — not counted`);
  }
  delete st.pendingMeta[id];
}
const refundInfo = {};   // per channel: when to look again, last notice
// one look at a queued channel: "done" (gone / not ours / nothing left), "wait", or a due action
async function inspectQueued(id) {
  const ch = await channel(id);
  if (!ch) { await resolveGone(id); return { kind: "done" }; }
  if (ch.agent !== ME) { log(`channel ${id.slice(0, 12)}… is not this wallet's — skipping`); return { kind: "done" }; }
  const key = Object.keys(ch.state)[0];
  const val = ch.state[key];
  const now = await head();
  if (st.pendingMeta?.[id]) st.pendingMeta[id].lastSeen = now;
  const esc = ch.escrow != null ? toF(ch.escrow) : 0;
  if (/^open$/i.test(key)) {
    const deadline = Number(ch.openedAt) + Number(ch.sla?.maxDuration ?? ch.maxDuration) + 30;   // +30 blocks: a refund sent right at the edge failed with SessionNotExpired and still paid its fee
    if (now >= deadline) return { kind: "due", id, method: "timeout", esc };
    logEvery(`dl-${id}`, 600, `refund queue: ${id.slice(0, 12)}… open, escrow ${esc} — refund possible at block ${deadline} (now ${now})`);
    return { kind: "wait" };
  }
  if (/pending/i.test(key)) {
    const deadline = Number(ch.openedAt) + Number(api.consts.computeChannel.ackWindow.toString()) + 5;
    if (now >= deadline) return { kind: "due", id, method: "expireForceOpen", esc };
    logEvery(`dl-${id}`, 600, `refund queue: ${id.slice(0, 12)}… pendingAck, escrow ${esc} — refund possible at block ${deadline} (now ${now})`);
    return { kind: "wait" };
  }
  if (/settling/i.test(key)) {
    // the miner started a close: after the challenge window anyone may finalize it (pays the miner, frees the channel)
    const end = Number(val?.challengeEnd ?? val?.challenge_end ?? NaN);
    if (!api.tx.computeChannel.finalize || !Number.isFinite(end)) {
      logEvery(`st-${id}`, 1800, `refund queue: ${id.slice(0, 12)}… is settling (${JSON.stringify(val).slice(0, 120)}) — waiting for the miner to finish`);
      return { kind: "wait" };
    }
    if (now > end + 5) return { kind: "due", id, method: "finalize", esc: 0 };
    logEvery(`dl-${id}`, 600, `refund queue: ${id.slice(0, 12)}… settling — finalize possible after block ${end} (now ${now})`);
    return { kind: "wait" };
  }
  // closed / refunded / timedOut … : nothing left to recover on this channel
  if (st.pendingMeta?.[id] && /clos|paid|settled/i.test(key)) { await resolveGone(id); return { kind: "done" }; }
  log(`channel ${id.slice(0, 12)}… is ${key} (escrow ${esc}) — nothing to refund`);
  if (st.pendingMeta) delete st.pendingMeta[id];
  return { kind: "done" };
}
// refund all due channels in as few transactions as possible
// v10.4.2: finalize costs ~5x a timeout and returns nothing to us → only when it is cheap
const FINALIZE_MAX_FEE = Number(E("FINALIZE_MAX_FEE", "1"));
async function refundDue(due) {
  const mult = await feeMultiplier();
  if (mult != null && mult > MAX_FEE_MULT) {
    logEvery("refund-fee", 600, `refund queue: ${due.length} channel(s) can be refunded (${due.reduce((a, d) => a + d.esc, 0).toFixed(2)} FLOP), but fee multiplier is ${mult.toFixed(1)}x > ${MAX_FEE_MULT}x — waiting`);
    return;
  }
  // finalize on its own and only when cheap, so that it never blocks the refunds behind it; then the biggest escrows
  const fin = due.find((d) => d.method === "finalize");
  let finOk = false;
  if (fin) {
    const ff = toF((await api.tx.computeChannel.finalize(fin.id).paymentInfo(pair)).partialFee.toString());
    finOk = ff <= FINALIZE_MAX_FEE && (await freeBal()) >= ff * 1.1;
    if (!finOk) logEvery("fin-fee", 3600, `refund queue: finalize of ${fin.id.slice(0, 12)}… costs ~${ff.toFixed(3)} FLOP — waiting until it is ≤ ${FINALIZE_MAX_FEE} (no top-up needed)`);
  }
  let pick = finOk ? [fin] : due.filter((d) => d.method !== "finalize").sort((a, b) => b.esc - a.esc);
  if (!pick.length) return;
  const single = Date.now() < (refundInfo._singleUntil || 0);
  pick = pick.slice(0, single ? 1 : REFUND_BATCH);
  const build = (list) => list.length === 1 ? api.tx.computeChannel[list[0].method](list[0].id)
    : api.tx.utility.batchAll(list.map((d) => api.tx.computeChannel[d.method](d.id)));
  let tx = build(pick);
  let fee = toF((await tx.paymentInfo(pair)).partialFee.toString());
  // drop refunds that would cost (almost) as much as they free; finalize always stays
  const per = fee / pick.length;
  const worth = pick.filter((d) => d.method === "finalize" || d.esc >= per * 1.25);
  if (!worth.length) {
    logEvery("refund-small", 1800, `refund queue: ${pick.length} channel(s) worth ${pick.reduce((a, d) => a + d.esc, 0).toFixed(2)} FLOP, fee ~${fee.toFixed(3)} — not worth it yet, waiting for lower fees`);
    return;
  }
  if (worth.length !== pick.length) { pick = worth; tx = build(pick); fee = toF((await tx.paymentInfo(pair)).partialFee.toString()); }
  const free = await freeBal();
  while (free < fee * 1.1 && pick.length > 1) {   // v10.4.1: the batch is too expensive for this balance → smaller batch
    pick = pick.slice(0, Math.max(1, Math.min(pick.length - 1, Math.floor(free / 1.1 / (fee / pick.length)))));
    tx = build(pick); fee = toF((await tx.paymentInfo(pair)).partialFee.toString());
  }
  if (pick.length === 1 && pick[0].method !== "finalize" && pick[0].esc < fee * 1.25) return;   // alone it no longer pays off
  if (free < fee * 1.1) {
    if (!refundInfo._noticed || Date.now() - refundInfo._noticed > 1800e3) {
      refundInfo._noticed = Date.now();
      notify(`Refunding ${pick.length} channel(s) needs ~${fee.toFixed(3)} FLOP fee but free balance is ${free.toFixed(3)}. Send ~${(fee * 1.2).toFixed(2)} FLOP to ${ME}.`);
    }
    return;
  }
  const label = pick.length === 1 ? pick[0].method : `batchAll(${pick.length})`;
  try {
    const ev = await withTx(() => sendTx(tx, label));
    for (const d of pick) {
      const meta = st.pendingMeta?.[d.id];
      if (d.method === "finalize" && meta) {
        // the miner had claimed the channel: count it like a late settle
        const x = stat(st, meta.miner); x.fail = Math.max(0, x.fail - 1); if (!x.fail) x.lastFail = 0;
        countSettle(st, meta.miner, meta.escrow);
        log(`LATE SETTLED ✅ ${meta.escrow} FLOP to ${meta.miner.slice(0, 8)}… (finalized after the challenge window) [${minerTag(st, meta.miner)}] — total spent by this loop ${st.spent.toFixed(2)}`);
      } else if (d.method !== "finalize" && st.lowSince != null) st.lowSince += meta?.escrow ?? d.esc;   // escrow back: not a faucet refill
      if (st.pendingMeta) delete st.pendingMeta[d.id];
      st.pending = st.pending.filter((x) => x !== d.id); delete refundInfo[d.id];
    }
    saveState(st);
    log(`refund ${label} finalized for ${pick.map((d) => d.id.slice(0, 10) + "…").join(" ")} (${pick.reduce((a, d) => a + d.esc, 0).toFixed(2)} FLOP, fee ~${fee.toFixed(3)}) events: ${[...new Set(ev)].join(",")} — free now ${(await freeBal()).toFixed(4)}`);
  } catch (e) {
    log(`refund ${label} failed: ${e.message} — retry in 5 min${pick.length > 1 ? ", one channel at a time for 30 min" : ""}`);
    for (const d of pick) refundInfo[d.id] = { ...(refundInfo[d.id] || {}), retryAt: Date.now() + 300e3 };
    if (pick.length > 1) refundInfo._singleUntil = Date.now() + 1800e3;   // an atomic batch fails as a whole: isolate the bad one
  }
}
async function refunder() {
  for (;;) {
    try {
      await ensureApi();
      const due = [];
      for (const id of [...st.pending]) {
        if (refundInfo[id]?.retryAt > Date.now()) continue;
        const r = await inspectQueued(id);
        if (r.kind === "done") { st.pending = st.pending.filter((x) => x !== id); delete refundInfo[id]; saveState(st); }
        else if (r.kind === "due") due.push(r);
      }
      if (due.length) await refundDue(due);
    } catch (e) { log(`refunder: ${e.message || e} — retry`); }
    await sleep(REFUND_POLL_S);
  }
}

// ---------- public settle tracker ----------
let tracker = { at: 0, map: new Map() };
// ---------- flop-miner-doctor (v10.4) ----------
let doctorCache = { t: 0, map: new Map() };
async function doctorMiners() {
  if (!DOCTOR_URL) return doctorCache.map;
  if (Date.now() - doctorCache.t < 600e3) return doctorCache.map;
  try {
    const j = await (await fetch(`${DOCTOR_URL}/api/miners`, { headers: { "user-agent": "flop-loop" }, signal: AbortSignal.timeout(15000) })).json();
    const map = new Map();
    for (const m of (Array.isArray(j?.miners) ? j.miners : [])) if (m?.address) map.set(m.address, m);
    doctorCache = { t: Date.now(), map };
  } catch (e) { doctorCache.t = Date.now() - 480e3; logEvery("doctor-err", 3600, `doctor feed unavailable (${e.message}) — ranking without it`); }
  return doctorCache.map;
}
const docRank = (d) => (!d ? 0 : d.healthTag === "OPTIMAL" ? 2 : d.healthTag === "READY" ? 1 : -1);
// agent audit: log the refill-gate state and queue channels the doctor sees as recoverable
async function doctorAgent(st) {
  if (!DOCTOR_URL) return;
  try {
    const j = await (await fetch(`${DOCTOR_URL}/api/agent?agent=${ME}`, { headers: { "user-agent": "flop-loop" }, signal: AbortSignal.timeout(20000) })).json();
    const a = j?.agent || {}, g = a.spendGate || {};
    if (g.thresholdFlop != null) log(`doctor: verdict ${j.verdict || "?"} · vouchers ${Number(a.agentVouchers || 0).toFixed(2)} · locked ${Number(a.totalLockedEscrowFlop || 0).toFixed(2)} FLOP in ${(a.channels || []).length} open channel(s) · refill gate ${g.likelyUnlocked ? "open" : `closed (short ${Number(g.shortfallFlop || 0).toFixed(3)}, use escrow ≥ ${g.recommendedEscrowFlop})`}`);
    let added = 0;
    for (const c of (a.channels || [])) {
      const id = c?.channelId;
      if (id && c.isRecoverable && !st.pending.includes(id)) { st.pending.push(id); added++; }
    }
    if (added) { saveState(st); log(`doctor: ${added} recoverable channel(s) added to the refund queue (timed out when the fee makes it worth it)`); }
  } catch (e) { logEvery("doctor-agent-err", 3600, `doctor agent audit unavailable (${e.message})`); }
}

async function trackerData() {
  if (!TRACKER_URL) return tracker.map;
  if (Date.now() - tracker.at < 300e3) return tracker.map;
  tracker.at = Date.now();   // also on failure: do not hammer it
  try {
    const r = await fetch(TRACKER_URL, { headers: { "user-agent": "flop-loop" }, signal: AbortSignal.timeout(20000) });
    const j = await r.json();
    const map = new Map();
    for (const m of j.miners || []) {
      if (typeof m.address !== "string" || m.address.length !== 48) continue;
      map.set(m.address, { endpoint: typeof m.endpoint === "string" && /^https:\/\//.test(m.endpoint) ? m.endpoint : null,
        models: Array.isArray(m.models) ? m.models : [], settled1h: Number(m.settled1h || 0), opened24h: Number(m.opened24h || 0),
        rate: Number(m.successRate24h ?? NaN), lastSettledMin: Number(m.lastSettledMin ?? NaN) });
    }
    if (map.size) { tracker.map = map; logEvery("tracker", 3600, `tracker: ${map.size} miners, ${[...map.values()].filter((t) => t.settled1h > 0 && t.rate >= TRACK_MIN_RATE).length} settling now with ≥${Math.round(TRACK_MIN_RATE * 100)}% success`); }
  } catch (e) { logEvery("tracker-err", 3600, `tracker unavailable (${e.message}) — using FLOPMesh offers only`); }
  return tracker.map;
}
const trackGood = (t) => !!t && t.settled1h > 0 && t.rate >= TRACK_MIN_RATE;
const trackBad = (t) => !!t && t.opened24h >= 20 && Number.isFinite(t.rate) && t.rate < TRACK_BAD_RATE;

// ---------- pick an offer ----------
const modelRank = (slug) => { if (!MODEL_RANK.length) return 0; const i = MODEL_RANK.indexOf(String(slug).toLowerCase()); return i; };
// is the miner's session endpoint answering at all? (any HTTP reply counts; timeout / DNS / refused do not)
async function endpointUp(url) {
  try { await fetch(url, { method: "GET", signal: AbortSignal.timeout(6000), headers: { "user-agent": "flop-loop" } }); return true; }
  catch { return false; }
}
async function pickOffer(st, plan, busy) {
  const r = await fetch(OFFERS_URL, { headers: { "user-agent": "flop-loop" } });
  const j = await r.json();
  const list = Array.isArray(j) ? j : (j.offers || j.data || []);
  const now = Date.now();
  const cands = [];
  // trusted miners get the planned escrow; untested / shaky ones only a small probe escrow
  const H = haul();
  const haulOn = TURNS > 1 && H.on;
  const gnT = gnTurn(CONTEXT.maxChars / CHARS_PER_TOKEN + Number(MAX_TOKENS));   // Gn per long-haul turn (same prompt every turn)
  const vPerTurn = gnT * 2e-8 * 1.05;                                            // escrow needed per turn (voucher + 5%)
  const haulPlan = (minE, maxTurns) => {
    const byFunds = Math.floor(Math.min(plan.maxEscrow, H.escrowCap) / vPerTurn);
    const turns = Math.min(H.max, maxTurns > 0 ? maxTurns : H.max, byFunds);
    if (turns < H.min) return null;
    const want = turns * gnT * 2e-8;
    if (minE > Math.max(20, want * 15)) return null;   // a huge lock for a small voucher
    const escrow = Math.max(LONG_ESCROW, Math.ceil((minE * 1.05 + 0.01) * 100) / 100, Math.ceil(want * 1.05 * 100) / 100);
    return escrow > Math.min(plan.maxEscrow, H.escrowCap) ? null : { escrow, turns };
  };
  const turnsOf = new Map();
  const doc = await doctorMiners();
  // v10.4: a channel cannot settle more Gn than the miner's snapshot allows (snapshot × window); the doctor publishes it
  const ceilTurns = (m) => { const d = doc.get(m); return d?.channelCeilingGn > 0 ? Math.floor((d.channelCeilingGn * 0.85) / gnT) : 0; };
  const minPos = (...xs) => { const v = xs.filter((x) => x > 0); return v.length ? Math.min(...v) : 0; };
  const escrowFor = (m, minE, maxTurns = 0) => {
    if (haulOn) { const hp = haulPlan(minE, minPos(maxTurns, ceilTurns(m), Number(doc.get(m)?.maxTurns || 0))); if (!hp) return Infinity; turnsOf.set(m, hp.turns); return hp.escrow; }
    if (TURNS > 1) return minE > LONG_ESCROW_MAX ? Infinity : Math.max(LONG_ESCROW, Math.ceil(minE * 100) / 100);
    const x = stat(st, m);
    const base = proven(x) ? plan.escrow : Math.min(plan.escrow, Math.max(plan.floor, PROBE_ESCROW || 0));
    return Math.max(base, Math.ceil(minE * 100) / 100);
  };
  const track = await trackerData();
  const usable = (miner, model) => miner && miner.length === 48 && !OWN_MINERS.has(miner) && !busy.has(miner)
    && !cooling(st, miner, now) && modelRank(model) >= 0
    && (proven(stat(st, miner)) || !trackBad(track.get(miner)));   // the tracker says it mostly fails: skip unless it works for us
  for (const o of list) {
    const miner = o.offer?.miner;
    if (!usable(miner, o.model_slug)) continue;
    // "ready + queue empty": routable, capacity fits and at least one free slot
    if (!o.capacity_fits || o.routable === false || !o.endpoint || !o.model_slug) continue;
    if (o.capacity_free_slots != null && Number(o.capacity_free_slots) <= 0) continue;
    if (doc.get(miner)?.freeSlots === 0) continue;   // v10.4: doctor sees no free slot
    const minE = Number(BigInt(o.offer.minEscrow) * 10000n / UNIT) / 1e4;
    const escrow = escrowFor(miner, minE, Number(o.offer?.maxTurns ?? o.max_turns ?? 0));
    if (escrow > plan.maxEscrow || escrow > (haulOn ? H.escrowCap : ESCROW_MAX)) continue;
    cands.push({ miner, endpoint: o.endpoint, model: o.model_slug, escrow, x: stat(st, miner),
      free: Number(o.capacity_free_slots ?? 1), inFeed: true, t: track.get(miner) });
  }
  // miners the tracker shows settling right now, even when FLOPMesh does not list them (busiest first, top 30)
  const live = [...track.entries()].filter(([m, t]) => trackGood(t) && t.endpoint && !cands.some((c) => c.miner === m))
    .sort((a, b) => b[1].settled1h - a[1].settled1h).slice(0, 30);
  for (const [m, t] of live) {
    const model = [...t.models].filter((x) => modelRank(x) >= 0).sort((a, b) => modelRank(a) - modelRank(b))[0];
    if (!model || !usable(m, model)) continue;
    cands.push({ miner: m, endpoint: t.endpoint, model, escrow: escrowFor(m, 0), x: stat(st, m), free: 0, inFeed: false, t });
  }
  for (const p of PREFER) {
    if (!usable(p.miner, p.model) || cands.some((c) => c.miner === p.miner)) continue;
    // preferred but not in the feed right now: readiness unknown, so it goes after the ready ones
    cands.push({ miner: p.miner, endpoint: p.endpoint, model: p.model, escrow: escrowFor(p.miner, 0), x: stat(st, p.miner), free: 0, inFeed: false, t: track.get(p.miner) });
  }
  if (MODEL_ONLY.length) for (let i = cands.length - 1; i >= 0; i--) if (!MODEL_ONLY.includes(String(cands[i].model).toLowerCase())) cands.splice(i, 1);
  const rank = (c) => { const i = PREFER.findIndex((p) => p.miner === c.miner); return i < 0 ? 999 : i; };
  cands.sort((a, b) =>
    proven(b.x) - proven(a.x)                                     // proven miners first …
    || (proven(a.x) && proven(b.x) ? rate(b.x) - rate(a.x) || b.x.ok - a.x.ok : 0)   // … best record first
    || docRank(doc.get(b.miner)) - docRank(doc.get(a.miner))     // v10.4: doctor OPTIMAL > READY > unknown
    || trackGood(b.t) - trackGood(a.t)                            // then miners the tracker shows settling now …
    || (trackGood(a.t) && trackGood(b.t) ? b.t.rate - a.t.rate || b.t.settled1h - a.t.settled1h : 0)   // … best tracked first
    || (a.x.fail > 0) - (b.x.fail > 0)                            // then never-failed before failed-once
    || (b.x.ok > 0) - (a.x.ok > 0)
    || modelRank(a.model) - modelRank(b.model)                    // MODEL_RANK order (8b → 14b → 4b → 32b-fp8)
    || (b.inFeed - a.inFeed) || (b.free - a.free)                 // ready, emptiest queue first
    || rank(a) - rank(b) || a.escrow - b.escrow);
  // check the endpoint answers before locking any escrow; skip dead ones
  for (const c of cands.slice(0, 8)) {
    if (haulOn) { if (!Number.isFinite(c.escrow)) continue; c.turns = turnsOf.get(c.miner); }
    if (await endpointUp(c.endpoint)) return c;
    log(`skip ${c.endpoint}: endpoint not answering`);
    stat(st, c.miner).lastFail = Date.now() - Math.max(0, FAIL_COOLDOWN_H * 3600e3 - 3600e3);   // endpoint down: retry it in ~1 h
  }
  return null;
}

// ---------- one session ----------
let viaNow = VIA;   // falls back to "force" if this CLI does not know --via auto/offer or --indexer
function runSession(o, prompt, tag) {
  return new Promise((resolve) => {
    if (TURNS > 1) {
      // v10: long session in a child process (keeps the SDK's state and our scheduler apart)
      const runId = `${Date.now()}-${o.miner.slice(0, 8)}`;
      const H = haul();
      const turns = o.turns || TURNS;
      const haulOn = H.on && o.turns > 0;
      const runS = turns * H.secPerTurn + 1800;   // turns + the allowance wait before close
      const job = { rpc: RPC, miner: o.miner, endpoint: o.endpoint, model: o.model, escrow: o.escrow, prompt, turns, haulMin: haulOn ? H.min : 0,
        maxTokens: Number(o.tokens || MAX_TOKENS), maxFeeMult: MAX_FEE_MULT, indexer: INDEXER || undefined, same: SAME,
        escrowMax: haulOn ? o.escrow : o.lastShotMax ? Math.max(o.escrow, o.lastShotMax) : Math.max(o.escrow, LONG_ESCROW_MAX), estGnSession: SAME ? turns * gnTurn(prompt.length / CHARS_PER_TOKEN + Number(o.tokens || MAX_TOKENS)) : 0,
        capWaitS: Number(E("LONG_CAP_WAIT_S", "120")),
        windowSeconds: haulOn ? Math.min(4 * 3600, Math.max(Number(E("LONG_WINDOW_S", "3600")), Math.round(runS * 1.3))) : Number(E("LONG_WINDOW_S", "3600")), minOfferWindowSeconds: Number(E("LONG_MIN_OFFER_S", "2400")), maxLockSeconds: 4 * 3600,
        journalDir: `${AGENT_DIR}/long-journal/${runId}`, runId, followups: FOLLOWUPS.map((f) => (NO_THINK && /qwen/i.test(o.model) ? `${f} /no_think` : f)) };
      const p = spawn(process.execPath, [fileURLToPath(import.meta.url), "--long-worker"], { env: { ...process.env, LONG_JOB: JSON.stringify(job) } });
      let out = "";
      p.stdout.on("data", (d) => { out += d; });
      // long-haul: log turn 1, every 25th, the last and any auto-trim (hundreds of turns would flood the log)
      const showTurn = (l) => { const m = l.match(/^turn (\d+)\/(\d+)/); if (!m) return false; const i = Number(m[1]), n = Number(m[2]); return turns <= 12 || i <= 1 || i === n || i % 25 === 0 || /auto turns|retry|snapshot gate|adaptive/.test(l); };
      p.stderr.on("data", (d) => { const t = String(d); if (/^turn \d/m.test(t)) { const ls = t.trim().split("\n").filter(showTurn); if (ls.length) log(`${tag} ${ls.join(" · ")}`); } else out += t; });
      let timedOut = false;
      const limit = (haulOn ? Math.max(LONG_TIMEOUT, runS + 600) : Math.max(LONG_TIMEOUT, SESSION_TIMEOUT + TURNS * 180)) * 1000;
      const kill = setTimeout(() => { timedOut = true; log(`${tag} long session passed ${limit / 1000}s — stopping it (channel will be refunded)`); p.kill("SIGTERM"); }, limit);
      p.on("close", () => {
        clearTimeout(kill);
        let res = {};
        const at = ("\n" + out).lastIndexOf("\n{");
        try { res = at >= 0 ? JSON.parse(out.slice(at).trim().split("\n")[0]) : {}; } catch {}
        resolve({ res, raw: out, timedOut });
      });
      return;
    }
    const flop = execSync("command -v flop", { shell: "/bin/zsh" }).toString().trim();
    const a = ["--network", "testnet", "--rpc", RPC, "--rpc-timeout", "60000", "session", "run",
      "--keystore", KEYSTORE, "--password-env", "FLOP_KEY_PASSWORD",
      "--miner", o.miner, "--endpoint", o.endpoint, "--model", o.model, "--prompt", prompt,
      "--max-flop", String(o.escrow), "--max-tokens", String(o.tokens || MAX_TOKENS), "--max-duration", MAX_DURATION,
      "--via", viaNow, ...(viaNow !== "force" && INDEXER ? ["--indexer", INDEXER] : []), "--json"];
    const p = spawn(flop, a, { env: process.env });
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { out += d; });
    let timedOut = false;
    const kill = setTimeout(() => { timedOut = true; log(`${tag} session CLI passed ${SESSION_TIMEOUT}s — stopping it (channel will be refunded)`); p.kill("SIGTERM"); },
      SESSION_TIMEOUT * 1000);
    p.on("close", () => {
      clearTimeout(kill);
      let res = {};
      // the CLI's --json result is the last block that starts with "{" at the beginning of a line
      const at = ("\n" + out).lastIndexOf("\n{");
      try { res = at >= 0 ? JSON.parse(out.slice(at).trim()) : {}; } catch {}
      resolve({ res, raw: out, timedOut });
    });
  });
}
let seq = 0;
let prompts = 0;
const NOT_MINERS_FAULT = /NO_OFFER|no (matching|fitting|suitable) offer|no offer (fits|matched)|NO_MODEL|CAPACITY_FULL|NEEDS_TOO_LONG|MinerCapacityFullyReserved|no live signed offer|OfferNonceUsed|NO_ROOT|NO_SDK|not in the gateway catalog|no measured root|FeeMultiplier|budget|fee multiplier|priority is too low|outdated|stale|nonce|1010|1014|invalid transaction|unknown option|invalid choice/i;
async function session(o, plan, reserve, startBlock) {
  const sid = ++seq;
  const tag = `[s${sid}]`;
  running.set(sid, { miner: o.miner, escrow: o.escrow, reserve });
  busy.add(o.miner);
  st.count++;
  st.inflight = (st.inflight || []).concat({ sid, startBlock, miner: o.miner, escrow: o.escrow });
  saveState(st);
  o.tokens = tokFor(o.miner);
  log(`${tag} session #${st.count} today → ${o.endpoint} (${o.miner.slice(0, 8)}…) ${o.model}, escrow ${o.escrow}${o.turns ? `, ${o.turns} turns (long-haul ≈${(o.turns * gnTurn(CONTEXT.maxChars / CHARS_PER_TOKEN + Number(MAX_TOKENS)) / 1e6).toFixed(0)}M Gn)` : ""}, max ${o.tokens} tok${o.escrow < plan.escrow ? " (probe)" : ""} [${minerTag(st, o.miner)}] · ${running.size}/${PARALLEL} running`);
  try {
    // the CLI signs the channel open in its first seconds: hold the wallet's tx lock meanwhile
    let done;
    const freeBefore = running.size === 1 ? await freeBal() : null;   // only measurable when nothing else moves the balance
    const multAtOpen = await feeMultiplier();
    await withTx(async () => { const base = buildPrompt(); prompts++; o.promptChars = base.length; done = runSession(o, NO_THINK && /qwen/i.test(o.model) ? `${base} /no_think` : base, tag); await sleep(OPEN_HOLD_S); });
    if (freeBefore != null && running.size === 1 && multAtOpen) {
      const fee = freeBefore - (await freeBal()) - o.escrow;
      if (fee > 0.005 && fee < o.escrow) { st.openFee = { fee: Math.round(fee * 1e4) / 1e4, escrow: o.escrow, mult: multAtOpen }; saveState(st); }
    }
    const { res, raw, timedOut } = await done;
    await ensureApi();
    const msg = (res.message || raw.slice(-300)).replace(/\s+/g, " ");
    if (viaNow !== "force" && /unknown option|invalid choice|unrecognized/i.test(raw) && /--via|--indexer|auto|offer/i.test(raw)) {
      viaNow = "force";
      log(`${tag} this flop CLI does not support --via ${VIA} / --indexer — using --via force from now on (update: npm i -g @flop-labs/cli@latest)`);
    }
    if (res.ok !== false && res.cooperative === true && res.settle_tx) {
      countSettle(st, o.miner, o.escrow);
      st.models[o.model] = (st.models[o.model] || 0) + 1;
      const tok = Number(res.completion_tokens) || 0;
      st.tokens = (st.tokens || 0) + tok; st.tokensToday = (st.tokensToday || 0) + tok;
      const gnReal = Number(res.gn || 0);
      if (gnReal) { st.gn = (st.gn || 0) + gnReal; st.vouchersEst = Math.round(((st.vouchersEst || 0) + gnReal * 2e-8) * 1e6) / 1e6; }
      saveState(st);
      if (gnReal) log(`${tag} ${res.turns} turns in one channel: Gn ${gnReal.toLocaleString("en")} → ≈ ${(gnReal * 2e-8).toFixed(4)} voucher at 2e-8/Gn (total ≈ ${st.vouchersEst}), debited ${res.debited ? (Number(BigInt(res.debited) / 10n ** 12n) / 1e6).toFixed(4) : "?"} FLOP`);
      log(`${tag} SETTLED ✅ ${o.escrow} FLOP to ${o.miner.slice(0, 8)}… ${o.model}, ${tok || "?"} out tokens (${res.finish_reason || "?"}), ${gnReal ? `Gn ${Math.round(gnReal / 1000)}K` : `~${Math.round(estGn("x".repeat(o.promptChars || 0), tok) / 1000)}K Gn est`} [${minerTag(st, o.miner)}] tx ${res.settle_tx} — spent ${st.spent.toFixed(2)}, tokens settled ${st.tokens}`);
      return;
    }
    const id = res.channel || (await findMyChannels(startBlock, o.miner))[0] || null;
    if (!id && NOT_MINERS_FAULT.test(msg)) {
      // not the miner's fault and nothing was opened: do not count it or skip that miner
      st.count--;
      if (/not in the gateway catalog|no measured root|CAPACITY_FULL|NEEDS_TOO_LONG|MinerCapacityFullyReserved|no live signed offer/i.test(msg)) stat(st, o.miner).lastFail = Date.now();   // pause this miner a while, no fault recorded
      saveState(st);
      log(`${tag} nothing opened (${msg.slice(0, 140)}) — not counted`);
      return;
    }
    if (/cannot settle within its calibrated lifetime|calibrated allowance|CalibratedAllowance|TARIFF_EXCEEDS_ESCROW|exceeds the finalized escrow/i.test(msg)) {
      // the answer was too long for this miner's calibrated allowance (or the escrow): ask it for half next time
      st.tokCap = st.tokCap || {};
      st.tokCap[o.miner] = Math.max(MIN_TOKENS, Math.floor(o.tokens / 2));
      stat(st, o.miner).lastFail = Date.now();   // short break (cooldown), but no failure on its record
      log(`${tag} ${o.miner.slice(0, 8)}… cannot settle ${o.tokens} tokens in one channel — next time max ${st.tokCap[o.miner]} tok (cooldown, not counted as a miner fault)`);
    } else {
      recordFail(st, o.miner);
      if (timedOut && o.tokens > MIN_TOKENS) {
        // v9.2: too slow for this miner right now → ask it for fewer output tokens next time
        st.tokCap = st.tokCap || {};
        st.tokCap[o.miner] = Math.max(MIN_TOKENS, Math.floor(o.tokens / 2));
        log(`${tag} ${o.miner.slice(0, 8)}… timed out at ${o.tokens} tok — next time max ${st.tokCap[o.miner]} tok`);
      }
    }
    log(`${tag} session not settled (${res.code || "no JSON"}: ${msg.slice(0, 200)})`);
    if (id) {
      const ch = await channel(id);
      if (ch) {
        if (!st.pending.includes(id)) st.pending.push(id);
        // remember what we expect, so a late settle (miner closes after the CLI gave up) is counted
        st.pendingMeta = st.pendingMeta || {};
        st.pendingMeta[id] = { miner: o.miner, model: o.model, escrow: o.escrow, startBlock, lastSeen: await head() };
        log(`${tag} channel ${id} holds escrow ${o.escrow} — queued for refund, slot free again [${minerTag(st, o.miner)}]`);
      } else log(`${tag} channel ${id} already closed`);
    } else log(`${tag} no channel was opened — nothing locked`);
  } catch (e) {
    log(`${tag} error: ${e.message || e} — its channel (if any) is found by the restart scan`);
  } finally {
    running.delete(sid); busy.delete(o.miner);
    st.inflight = (st.inflight || []).filter((x) => x.sid !== sid);
    saveState(st);
  }
}

// ---------- built-in faucet lane (v9) ----------
// Runs next to the scheduler. Claims only while the scheduler is paused for a refill (st.lowSince set).
// One nonce per claim until a final answer; it survives restarts (st.faucet).
function faucetRequest(nonce) {
  return new Promise((resolve) => {
    const flop = execSync("command -v flop", { shell: "/bin/zsh" }).toString().trim();
    const p = spawn(flop, ["--network", "testnet", "--rpc", RPC, "faucet", "request", ME, "--nonce", String(nonce),
      "--keystore", KEYSTORE, "--password-env", "FLOP_KEY_PASSWORD", "--json"], { env: process.env });
    let out = "";
    p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
    const kill = setTimeout(() => p.kill("SIGTERM"), 180e3);
    p.on("close", () => {
      clearTimeout(kill);
      let res = {};
      const at = ("\n" + out).lastIndexOf("\n{");
      try { res = at >= 0 ? JSON.parse(out.slice(at).trim()) : {}; } catch {}
      resolve({ res, raw: out.replace(/\s+/g, " ").trim() });
    });
  });
}
const jitter = (s) => s + Math.floor(Math.random() * 60);
async function faucetLane() {
  if (FAUCET !== "builtin") return;
  for (;;) {
    try {
      st.faucet = st.faucet || {};
      const f = st.faucet;
      if (st.lowSince == null) {                     // not waiting for a refill
        if (f.nonce && f.state === "claimed") { delete f.nonce; delete f.state; delete f.nextAt; saveState(st); }
        await sleep(30); continue;
      }
      const claims = (st.claims || []).filter((t) => t > Date.now() - 24 * 3600e3);
      if (claims.length >= MAX_CLAIMS_24H) {
        const at = Math.min(...claims) + 24 * 3600e3 + 30e3;
        logEvery("fc-window", 1800, `faucet: ${claims.length}/${MAX_CLAIMS_24H} refills in 24h — next claim window ${new Date(at).toISOString().slice(11, 16)} UTC (in ${Math.round((at - Date.now()) / 60e3)} min)`);
        await sleep(Math.min(300, Math.max(30, (at - Date.now()) / 1000))); continue;
      }
      if (f.nextAt && f.nextAt > Date.now()) { await sleep(Math.min(60, (f.nextAt - Date.now()) / 1000)); continue; }
      // v10.2: a refill is refused until the last grant paid an independent miner >= REFILL_MIN_PAID (first claim excepted)
      const paid = (st.spentSinceClaim || 0) * MINER_SHARE;
      if ((st.grants || []).length && paid < REFILL_MIN_PAID && f.state !== "claimed") {
        logEvery("fc-paid", 1800, `faucet: miners were paid ~${paid.toFixed(3)} FLOP since the last grant; a refill needs ≥ ${REFILL_MIN_PAID} — finish a paid session first`);
        await sleep(120); continue;
      }
      // v10.2: rolling 24 h wallet cap (FAUCET_CAP_24H FLOP)
      const g24 = (st.grants || []).filter((g) => g.t > Date.now() - 864e5);
      const got24 = g24.reduce((a, g) => a + g.amt, 0);
      if (got24 >= FAUCET_CAP_24H && f.state !== "claimed") {
        const at = Math.min(...g24.map((g) => g.t)) + 864e5 + 30e3;
        logEvery("fc-cap", 1800, `faucet: ${got24.toFixed(1)}/${FAUCET_CAP_24H} FLOP received in 24h — next claim ${new Date(at).toISOString().slice(11, 16)} UTC`);
        await sleep(Math.min(300, Math.max(30, (at - Date.now()) / 1000))); continue;
      }
      if (f.state === "claimed") {
        // paid, waiting for the balance to show it; after 15 min without it, ask again with the same nonce
        if (Date.now() - (f.claimedAt || 0) < 900e3) { await sleep(30); continue; }
        log("faucet: claim was answered but the refill is not in the balance after 15 min — asking again with the same nonce");
        f.state = "pending";
      }
      if (!f.nonce) { f.nonce = Date.now(); f.attempts = 0; f.state = "pending"; saveState(st); }
      f.attempts = (f.attempts || 0) + 1;
      log(`faucet: claim attempt ${f.attempts} (nonce ${f.nonce}, spent since refill ${(st.spentSinceClaim || 0).toFixed(2)} → expect ~${Math.max(10, Math.floor(2 * PAID_SHARE * (st.spentSinceClaim || 0)))} FLOP)`);
      const { res, raw } = await faucetRequest(f.nonce);
      const text = `${res.status ?? ""} ${res.reason ?? ""} ${res.code ?? ""} ${res.message ?? ""} ${raw.slice(-400)}`;
      const after = Number((text.match(/retry after (\d+) ?s/i) || [])[1] || 0);
      if (res.ok === true || Number(res.status) === 200 || /\bCLAIMED\b|granted|"ok":\s*true/i.test(raw)) {
        f.state = "claimed"; f.claimedAt = Date.now(); delete f.nextAt; delete f.needSpend; saveState(st);
        log(`faucet: CLAIMED ✅ (nonce ${f.nonce}) — waiting for the refill to land, the agent resumes on its own`);
      } else if (/not forwarded|faucet[_ ]busy|capacity full|before any claim was sent|aborted due to timeout/i.test(text)) {
        f.nextAt = Date.now() + Math.max(after, jitter(FAUCET_BUSY_S)) * 1000; saveState(st);
        log(`faucet: busy, nothing was sent — same nonce again at ${new Date(f.nextAt).toISOString().slice(11, 19)} UTC`);
      } else if (/agent_daily_cap|rolling 24.?hour/i.test(text)) {
        // v10.2: this wallet's own 24 h limit — wait for the oldest grant to age out (or 1 h if unknown); same nonce is fine
        const g24 = (st.grants || []).filter((g) => g.t > Date.now() - 864e5);
        const at = g24.length ? Math.min(...g24.map((g) => g.t)) + 864e5 + 60e3 : Date.now() + 3600e3;
        f.nextAt = Math.max(at, Date.now() + Math.max(after, 600) * 1000); saveState(st);
        log(`faucet: agent_daily_cap (24h wallet limit) — next try ${new Date(f.nextAt).toISOString().slice(11, 16)} UTC`);
      } else if (/transfer_failed/i.test(text)) {
        // v10.2: final, nothing paid — the next attempt must be a NEW claim (new nonce)
        delete f.nonce; f.state = "pending"; f.nextAt = Date.now() + jitter(120) * 1000; saveState(st);
        log(`faucet: transfer_failed (final, nothing paid) — new claim with a new nonce in ~2-3 min`);
      } else if (/NOT_OPEN|out of funds|low_balance|faucet is (closed|paused)/i.test(text)) {
        f.nextAt = Date.now() + jitter(FAUCET_EMPTY_S) * 1000; saveState(st);
        logEvery("fc-empty", 3600, `faucet: the official faucet is out of funds right now — checking again every ~${Math.round(FAUCET_EMPTY_S / 60)} min (spend so far still counts)`);
      } else if (/\b429\b|rate.?limit|too many|cooldown|daily|limit reached|already claimed/i.test(text)) {
        f.nextAt = Date.now() + Math.max(after, 1800) * 1000; saveState(st);
        log(`faucet: limited (${text.trim().slice(0, 160)}) — next try ${new Date(f.nextAt).toISOString().slice(11, 16)} UTC`);
      } else if (/spend|not eligible|minimum spend|403/i.test(text)) {
        f.nextAt = Date.now() + 1800e3; f.needSpend = /agent_spend_missing|minimum spend/i.test(text); saveState(st);
        log(`faucet: not eligible yet (${text.trim().slice(0, 160)}) — next try in 30 min`);
      } else {
        // anything else (no JSON, network cut, OUTCOME_UNKNOWN): the claim may have gone through — same nonce later
        f.nextAt = Date.now() + FAUCET_UNKNOWN_S * 1000; delete f.needSpend; saveState(st);
        log(`faucet: outcome unknown (${text.trim().slice(0, 160) || "no answer"}) — reconciling with the same nonce in ${Math.round(FAUCET_UNKNOWN_S / 60)} min`);
      }
    } catch (e) { log(`faucet: ${e.message || e} — retry in 2 min`); await sleep(120); continue; }
    await sleep(5);
  }
}

// ---------- main ----------
await connect();
const st = loadState();
st.pending = st.pending || [];
if (readOnly) {
  const rows = Object.entries(st.stats || {}).map(([m, x]) => ({ m, ...x, r: rate(x) })).sort((a, b) => b.ok - a.ok || b.r - a.r);
  console.log("miner                                              ok  fail  rate  status");
  for (const x of rows) console.log(`${x.m}  ${String(x.ok).padStart(3)}  ${String(x.fail).padStart(4)}  ${x.r.toFixed(2)}  ${proven(x) ? "proven" : ""}${cooling(st, x.m) ? " cooling" : ""}`);
  const tot = rows.reduce((a, x) => ({ ok: a.ok + x.ok, fail: a.fail + x.fail }), { ok: 0, fail: 0 });
  console.log(`total ${tot.ok} settled / ${tot.fail} failed (${tot.ok + tot.fail ? Math.round(100 * tot.ok / (tot.ok + tot.fail)) : 0}%) · settles by model ${JSON.stringify(st.models || {})}`);
  console.log(`Gn settled ${(st.gn || 0).toLocaleString("en")} (≈ ${st.vouchersEst || 0} vouchers at 2e-8/Gn) · tokens settled ${st.tokens || 0} · faucet rule ${st.faucetRule || "escrow (default)"} · escrow mode ${ESCROW_MODE}${Object.keys(st.tokCap || {}).length ? ` · reduced token caps ${JSON.stringify(st.tokCap)}` : ""}`);
  console.log(`spent by loop ${(st.spent || 0).toFixed(2)} · since last refill ${(st.spentSinceClaim || 0).toFixed(2)} · refills 24h ${(st.claims || []).filter((t) => t > Date.now() - 864e5).length} · refund queue ${st.pending.length}`);
  process.exit(0);
}
if (args.includes("--reset-fails")) { st.failed = {}; for (const x of Object.values(st.stats || {})) { x.fail = 0; x.lastFail = 0; } st.count = 0; log("cleared the skipped-miner list and today's session count"); }
// --recover 0x… [0x… …]: add one or more old channels to the refund queue
if (recoverArg) for (const id of args.slice(args.indexOf("--recover") + 1).filter((x) => /^0x[0-9a-fA-F]{64}$/.test(x)))
  if (!st.pending.includes(id)) { st.pending.push(id); log(`--recover: ${id.slice(0, 12)}… queued`); }
// sessions interrupted by a stop/crash (v6 stored one object, v7 a list)
const inflight = Array.isArray(st.inflight) ? st.inflight : st.inflight ? [st.inflight] : [];
const scanArg = args.includes("--scan-from") ? Number(args[args.indexOf("--scan-from") + 1]) : null;
const scanFrom = Number.isFinite(scanArg) && scanArg > 0 ? scanArg : inflight.length ? Math.min(...inflight.map((x) => x.startBlock)) : null;
if (scanFrom) {
  log(`looking for channels opened by this wallet since block ${scanFrom} (a session was interrupted)…`);
  for (const id of await findMyChannels(scanFrom, null, "")) {
    if ((await channel(id)) && !st.pending.includes(id)) { st.pending.push(id); log(`found still-open channel ${id} — queued for refund`); }
  }
}
st.inflight = [];
saveState(st);
log(`start ${VERSION} — wallet ${ME}, faucet ${FAUCET}, via ${VIA}${VIA !== "force" ? ` (offers: ${INDEXER})` : ""}, tracker ${TRACKER_URL ? "on" : "off"}, refund batch ${REFUND_BATCH}, ${PARALLEL} parallel (≥${STAGGER_S}s apart, one per miner), models ${MODEL_ONLY.length ? `only ${MODEL_ONLY.join(", ")}` : MODEL_RANK.join(" > ") || "any"}, escrow ≈${Math.round(ESCROW_FRAC * 100)}% of balance (floor ${ESCROW_MIN}/${FLOOR_MID}/${FLOOR_HIGH} by fee mode, cap ${ESCROW_MAX}), reserve ≥${RESERVE} per session, max fee ${MAX_FEE_MULT}x, session timeout ${SESSION_TIMEOUT}s, ${MAX_CLAIMS_24H} refills/24h`);
log(`v10.4.3: ${TURNS > 1 && HAUL_AT_START ? (() => { const H = haul(), g = gnTurn(CONTEXT.maxChars / CHARS_PER_TOKEN + Number(MAX_TOKENS)); return `LONG-HAUL ${H.min}–${H.max} turns per session (≈${(g / 1e6).toFixed(2)}M Gn/turn → ${(g * 2e-8).toFixed(3)} voucher/turn), escrow = Gn × 2e-8 × 1.05 (cap ${H.escrowCap}), ${H.secPerTurn}s/turn · config ${existsSync(HAUL_FILE) ? HAUL_FILE : "env"} · `; })() : ""}${TURNS > 1 ? `${TURNS}-turn long sessions (one channel each, ${SAME ? `same ~${Math.round(CONTEXT.maxChars / CHARS_PER_TOKEN / 1000)}K-token prompt every turn ≈ ${(TURNS * gnTurn(CONTEXT.maxChars / CHARS_PER_TOKEN + Number(MAX_TOKENS)) / 1e6).toFixed(1)}M Gn` : "chat follow-ups"}, escrow ${LONG_ESCROW}–${LONG_ESCROW_MAX}, timeout ${LONG_TIMEOUT}s)` : "single-turn sessions"}, ${TASKS.length} tasks${process.env.LOOP_PROMPTS_FILE ? " (own file)" : ""} + context ${CONTEXT.source} (${CONTEXT.chunks.length} excerpt(s), ≤${CONTEXT.maxChars || 0} chars), max ${MAX_TOKENS} output tokens (floor ${MIN_TOKENS}), Gn cap/session ${GN_CAP_SESSION || "off"}, /no_think ${NO_THINK ? "on" : "off"}, escrow mode ${ESCROW_MODE} (faucet rule seen: ${st.faucetRule || "escrow"})`);
try {   // v10.2: warn when the flop CLI differs from the tested one (a CLI update can change --via or the JSON output)
  const cliV = (execSync("flop --version 2>/dev/null", { shell: "/bin/zsh" }).toString().match(/\d+\.\d+\.\d+/) || [])[0];
  if (cliV && cliV !== TESTED_CLI) log(`note: flop CLI ${cliV} differs from the tested ${TESTED_CLI} — if sessions fail oddly: npm i -g @flop-labs/cli@${TESTED_CLI}`);
} catch {}
if (existsSync(DRAIN_FILE)) { try { unlinkSync(DRAIN_FILE); } catch {} log("drain: removed a leftover drain file from the last run"); }
await doctorAgent(st);
let lastDoctor = Date.now();
if (st.pending.length) log(`refund queue: ${st.pending.length} channel(s) — handled in the background`);

if (FAUCET === "builtin") {
  // the old launchd faucet bot would claim too: warn (the claim-gate file still keeps it holding while it has no claim of its own pending)
  try {
    const bots = execSync("launchctl list 2>/dev/null | grep -i flop-faucet || true").toString().trim();
    if (bots && !/^-\s/.test(bots)) log(`faucet: the separate faucet bot is still running (${bots.split(/\s+/).pop()}). Stop it so only one process claims: launchctl bootout gui/$(id -u)/${bots.split(/\s+/).pop()}`);
  } catch {}
}
refunder();   // background
faucetLane(); // background (FAUCET=builtin)
let lastStart = 0;
for (;;) {
  try {
    await ensureApi();
    // refill arrived?
    let free = await freeBal();
    if (!st.high || free > st.high) st.high = free;
    st.claims = (st.claims || []).filter((t) => t > Date.now() - 24 * 3600e3);
    if (st.lowSince != null && free >= st.lowSince + 1) {
      st.claims.push(Date.now());
      st.grants = [...(st.grants || []).filter((g) => g.t > Date.now() - 864e5), { t: Date.now(), amt: Math.round((free - st.lowSince) * 100) / 100 }];
      // v9.1: does the refill still follow 2 x settled escrow? (only judged when that would be clearly above the 10 minimum)
      const got = free - st.lowSince, expect = Math.floor(2 * PAID_SHARE * (st.spentSinceClaim || 0));
      if (expect >= 16) {
        const was = st.faucetRule || "escrow";
        st.faucetRule = got >= 0.7 * expect ? "escrow" : (st.faucetFlatSeen = (st.faucetFlatSeen || 0) + 1) >= 2 ? "flat" : was;
        if (got >= 0.7 * expect) st.faucetFlatSeen = 0;
        log(`faucet rule check: refill ${got.toFixed(2)} vs 2x escrow ${expect} → ${st.faucetRule}${st.faucetRule !== was ? " (CHANGED)" : ""}; escrow mode ${ESCROW_MODE}${ESCROW_MODE === "auto" ? ` → ${escrowMinMode() ? "offer minimum" : "balance plan"}` : ""}`);
      }
      notify(`Refill arrived: +${got.toFixed(2)} → ${free.toFixed(2)} FLOP (claim ${st.claims.length}/${MAX_CLAIMS_24H} in 24h). Resuming sessions.`);
      st.lowSince = null; st.high = free; st.spentSinceClaim = 0; st.claimWaitLogged = 0; st.faucet = {};
      try { unlinkSync(CLAIM_NOW); } catch {}
    }
    saveState(st);
    if (existsSync(DRAIN_FILE)) {   // v10.2: graceful drain
      if (running.size === 0) {
        try { unlinkSync(DRAIN_FILE); } catch {}
        log(`drain: no session running — exiting cleanly (refund queue ${st.pending.length} is kept in the state file)`);
        notify(`Loop drained and stopped cleanly.`); process.exit(0);
      }
      logEvery("drain", 300, `drain: ${running.size} session(s) still running — no new sessions, exiting when they finish`);
      await sleep(10); continue;
    }
    if (running.size >= PARALLEL) { await sleep(5); continue; }
    if (Date.now() - lastStart < STAGGER_S * 1000) { await sleep(5); continue; }
    if (Date.now() - lastDoctor > 1800e3) { lastDoctor = Date.now(); await doctorAgent(st); }
    // fee gate (running sessions just continue)
    const mult = await feeMultiplier();
    if (mult != null && mult > MAX_FEE_MULT) {
      logEvery("feegate", 600, `chain fee multiplier ${mult.toFixed(1)}x > ${MAX_FEE_MULT}x — no new sessions, re-checking every ${FEE_WAIT_S}s`);
      await sleep(FEE_WAIT_S); continue;
    }
    const mode = mult == null ? { name: "unknown", floor: FLOOR_MID, resFrac: 0.25 }
      : mult > HIGH_FEE ? { name: "high", floor: FLOOR_HIGH, resFrac: 0.4 }
      : mult >= LOW_FEE ? { name: "mid", floor: FLOOR_MID, resFrac: 0.2 }
      : { name: "low", floor: ESCROW_MIN, resFrac: 0.15 };
    const minMode = escrowMinMode() || TURNS > 1;   // v10.1: long sessions use a small escrow (vouchers follow Gn, not escrow)
    let floor = TURNS > 1 ? LONG_ESCROW : minMode ? ESCROW_MIN : Math.max(ESCROW_MIN, mode.floor);
    // balance guard: keep a refund fee for every channel that may still need one (running, queued, the new one)
    const refundFee = await refundFeeEst();
    let keepEach = Math.max(RESERVE, REFUND_KEEP_X * refundFee);
    const reserveFor = () => keepEach;
    const held = keepEach * running.size;   // v10.4.1: queued refunds pay for themselves; reserving for them locked the wallet
    const avail = free - held;
    let target0 = minMode ? floor : Math.min(ESCROW_MAX, Math.max(floor, Math.round(free * ESCROW_FRAC * 100) / 100));
    // v10.3: in long-haul the offer picker sizes the escrow (up to the balance and HAUL escrow cap)
    let openFee = openFeeEst(target0, mult, refundFee);
    let affordMax = Math.floor((avail - keepEach - openFee) * 100) / 100;
    let escrowPlan = Math.min(target0, affordMax);
    const spentSince = st.spentSinceClaim || 0;
    let cantAfford = escrowPlan < floor;
    // v10.4.1: the faucet wants a paid session first (403 agent_spend_missing) — waiting for a refill would never end
    const mustSpend = st.faucet?.state !== "claimed" && spentSince * MINER_SHARE < REFILL_MIN_PAID;
    lastShot = false;
    if (LAST_SHOT && cantAfford && mustSpend && running.size === 0) {
      const f0 = LONG_ESCROW, fee0 = openFeeEst(f0, mult, refundFee);
      const max0 = Math.floor((avail - LAST_SHOT_RESERVE - fee0) * 100) / 100;
      if (max0 >= f0) {
        lastShot = true; floor = target0 = escrowPlan = f0; keepEach = LAST_SHOT_RESERVE; openFee = fee0; affordMax = max0; cantAfford = false;
        logEvery("lastshot", 600, `last shot: one ${f0} FLOP session to open the refill gate (fees ${mult?.toFixed(1)}x, open ~${fee0.toFixed(2)}, free ${free.toFixed(2)})`);
      } else logEvery("lastshot-wait", 1800, `last shot waits for lower fees: needs ${(f0 + LAST_SHOT_RESERVE + fee0).toFixed(2)} FLOP, free ${free.toFixed(2)} (now ${mult?.toFixed(1)}x, possible at ~${(Math.max(0, avail - LAST_SHOT_RESERVE - f0) / fee0 * (mult || 0)).toFixed(0)}x)`);
    }
    const target = target0;
    if (st.lowSince != null && mustSpend && !cantAfford) {
      st.lowSince = null; saveState(st);
      log(`resuming without a refill: the faucet needs ≥ ${REFILL_MIN_PAID} FLOP paid to a miner first, and one session is affordable now (max escrow ${affordMax})`);
    }
    if (running.size > 0 && (cantAfford || st.lowSince != null)) { await sleep(15); continue; }   // let running sessions finish first
    // refunds still queued (e.g. waiting for cheap fees) do not block the claim: a refund that lands while
    // waiting for the refill raises lowSince by its escrow, so it is never mistaken for the refill
    // claim strategy: (a) cannot afford one more session, or (b) first claim of the day with a small
    // balance and little spend, where the 10-FLOP minimum is worth more than 2x the spend
    const earlyBonus = running.size === 0 && st.claims.length === 0 && spentSince >= 0.5 && Math.floor(2 * PAID_SHARE * spentSince) < 10 && free < EARLY_CLAIM_BELOW;
    const pctStop = STOP_PCT > 0 && free <= st.high * STOP_PCT / 100;
    if (st.lowSince != null || cantAfford || earlyBonus || pctStop) {
      const windowFull = st.claims.length >= MAX_CLAIMS_24H;
      if (windowFull && st.lowSince == null && !cantAfford) {
        // early-claim reasons only: no claim slot left, keep spending
      } else {
        if (st.lowSince == null) {
          st.lowSince = free; saveState(st);
          if (FAUCET === "bot") writeFileSync(CLAIM_NOW, new Date().toISOString());
          const why = cantAfford ? `cannot afford another safe ${floor}+ FLOP session (${mode.name} fees, keeping ${keepEach.toFixed(2)} per channel for refunds)`
            : earlyBonus ? `first claim of the day: 10-FLOP minimum beats 2× ${spentSince.toFixed(2)}`
            : `≤${STOP_PCT}% of ${st.high.toFixed(2)}`;
          const when = windowFull ? ` Next claim window ${new Date(Math.min(...st.claims) + 24 * 3600e3).toISOString().slice(11, 16)} UTC.` : "";
          notify(`Balance ${free.toFixed(2)} FLOP, spent ${spentSince.toFixed(2)} since last refill — ${why}. Paused; ${FAUCET === "builtin" ? "claiming the refill now" : "asking the faucet bot for the refill"} (expect ~${Math.max(10, Math.floor(2 * PAID_SHARE * spentSince))} FLOP).${when}`);
        }
        if (FAUCET === "bot" && !existsSync(CLAIM_NOW)) writeFileSync(CLAIM_NOW, new Date().toISOString());
        await sleep(30); continue;
      }
    }
    // daily session cap
    if (st.day !== today()) { st.day = today(); st.count = 0; st.tokensToday = 0; saveState(st); }
    if (st.count >= MAX_PER_DAY) { logEvery("daycap", 1800, `daily cap ${MAX_PER_DAY} sessions reached — waiting for the next UTC day`); await sleep(300); continue; }
    // offer for this plan (a miner not already in use by another slot)
    const plan = { escrow: Math.max(floor, Math.round(escrowPlan * 100) / 100), maxEscrow: affordMax, floor };
    const o = await pickOffer(st, plan, busy);
    if (!o) { logEvery("nooffer", 600, `no ready miner for escrow ${plan.escrow}–${plan.maxEscrow} FLOP right now (${busy.size} in use) — retry in ${busy.size ? 30 : 120}s`); await sleep(busy.size ? 30 : 120); continue; }
    if (lastShot) o.lastShotMax = affordMax;   // the worker may not top up beyond what the wallet can pay
    const reserve = reserveFor(o.escrow);
    const openFeeO = openFeeEst(o.escrow, mult, refundFee);
    if (avail < o.escrow + openFeeO + reserve) { logEvery("afford", 600, `escrow ${o.escrow} + open fee ~${openFeeO.toFixed(2)} + refund reserve ${reserve.toFixed(2)} > available ${avail.toFixed(3)} — waiting`); await sleep(60); continue; }
    log(`plan: fees ${mult != null ? mult.toFixed(1) + "x" : "?"} (${mode.name}), free ${free.toFixed(2)} (held ${held.toFixed(2)} for ${running.size} running channel(s)), escrow ${o.escrow} (target ${target}, max ${affordMax}), open fee ~${openFeeO.toFixed(2)}, refund reserve ${reserve.toFixed(2)} (refund fee ~${refundFee.toFixed(3)}), spent since refill ${spentSince.toFixed(2)}, refills 24h ${st.claims.length}/${MAX_CLAIMS_24H}, refund queue ${st.pending.length}`);
    const startBlock = await head();
    lastStart = Date.now();
    session(o, plan, reserve, startBlock);   // not awaited: runs next to the others
    await sleep(OPEN_HOLD_S + 5);             // let the channel open finalize before the next balance read
  } catch (e) {
    log(`error: ${e.message || e} — retry in 2 min`);
    await sleep(120);
  }
}
