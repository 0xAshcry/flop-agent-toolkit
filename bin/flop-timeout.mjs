#!/usr/bin/env node
// flop-timeout.mjs — get the escrow back from an Open compute channel that never settled,
// by sending computeChannel.timeout once the channel's deadline has passed.
// Based on qlueID/flop-testnet-toolkit scripts/flop-timeout-recover.mjs, adapted to this Mac:
// uses the @flop-labs/cli libraries, ~/.flop-agent/agent-hot.json and FLOP_KEY_PASSWORD,
// tries your own RPC first, and asks "send? (y/N)" before signing.
//
//   set -a; source ~/.flop-agent/flop.env; set +a
//   node flop-timeout.mjs <0x…channelId>
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import readline from "node:readline/promises";

const id = process.argv[2];
if (!/^0x[0-9a-fA-F]{64}$/.test(id || "")) { console.error("usage: node flop-timeout.mjs <0x…channelId>"); process.exit(1); }
const pw = process.env.FLOP_KEY_PASSWORD;
if (!pw) { console.error("FLOP_KEY_PASSWORD is not set (source ~/.flop-agent/flop.env first)"); process.exit(1); }

const root = execSync("npm root -g").toString().trim();
const req = createRequire(`${root}/@flop-labs/cli/package.json`);
const { ApiPromise, WsProvider } = req("@polkadot/api");
const { Keyring } = req("@polkadot/keyring");
const { cryptoWaitReady } = req("@polkadot/util-crypto");

const KEYSTORE = (process.env.KEYSTORE || `${process.env.FLOP_AGENT_DIR || "~/.flop-agent"}/agent-hot.json`).replace(/^~/, process.env.HOME);
const RPCS = (process.env.FLOP_RPCS || "wss://testnet.flop.network").split(/\s+/);
const fmt = (x) => (Number(BigInt(x) / 10n ** 14n) / 1e4).toFixed(4);

await cryptoWaitReady();
const pair = new Keyring({ type: "sr25519", ss58Format: 42 }).addFromJson(JSON.parse(readFileSync(KEYSTORE, "utf8")));
pair.decodePkcs8(pw);

let api;
for (const url of RPCS) {
  const provider = new WsProvider(url);
  try {
    api = await Promise.race([ApiPromise.create({ provider, noInitWarn: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout after 30 s")), 30000))]);
    console.log("rpc       ", url); break;
  } catch (e) { console.log(`rpc ${url} failed: ${e.message}`); await provider.disconnect().catch(() => {}); api = null; }
}
if (!api) { console.error("no RPC reachable"); process.exit(1); }

try {
  const head = (await api.rpc.chain.getHeader()).number.toNumber();
  const opt = await api.query.computeChannel.channels(id);
  if (opt.isNone) { console.log("channel not found — already closed (settled, expired or timed out). Nothing to do."); process.exit(0); }
  const ch = opt.unwrap().toJSON();
  const state = Object.keys(ch.state)[0];
  const maxDur = Number(ch.sla?.maxDuration ?? ch.maxDuration ?? NaN);
  const deadline = Number(ch.openedAt) + maxDur;
  console.log("signer    ", pair.address);
  console.log("agent     ", ch.agent);
  console.log("state     ", state, " escrow", ch.escrow != null ? fmt(ch.escrow) + " FLOP" : "?");
  console.log("head      ", head, " openedAt", ch.openedAt, " maxDuration", maxDur, " deadline", deadline);
  if (ch.agent !== pair.address) { console.log("this channel's agent is not this keystore — stopping"); process.exit(1); }
  if (state.toLowerCase() !== "open") { console.log(`state is ${state}, not open — timeout does not apply`); process.exit(1); }
  if (!Number.isFinite(deadline)) { console.log("could not read the deadline — stopping; send the output to check"); process.exit(1); }
  if (head < deadline) {
    console.log(`too early: ${deadline - head} blocks left. Run this again after block ${deadline}.`);
    process.exit(0);
  }
  const tx = api.tx.computeChannel.timeout(id);
  const fee = (await tx.paymentInfo(pair)).partialFee.toString();
  console.log("fee       ~", fmt(fee), "FLOP");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ans = (await rl.question("send computeChannel.timeout? (y/N) ")).trim().toLowerCase();
  rl.close();
  if (ans !== "y") { console.log("cancelled — nothing sent"); process.exit(0); }
  await new Promise((resolve, reject) => {
    tx.signAndSend(pair, ({ status, dispatchError, txHash, events }) => {
      if (dispatchError) {
        const m = dispatchError.isModule ? api.registry.findMetaError(dispatchError.asModule) : null;
        return reject(new Error(m ? `${m.section}.${m.name}` : dispatchError.toString()));
      }
      if (status.isInBlock) console.log(`in block ${status.asInBlock.toHex()}  tx ${txHash.toHex()}`);
      if (status.isFinalized) {
        for (const { event } of events) if (event.section === "computeChannel") console.log("event     ", event.method);
        console.log("finalized ", status.asFinalized.toHex());
        resolve();
      }
    }).catch(reject);
  });
  const acc = await api.query.system.account(pair.address);
  console.log("agent free", fmt(acc.data.free.toString()), "FLOP");
} catch (e) {
  console.error("error:", e.message || e);
  process.exitCode = 1;
} finally {
  await api.disconnect();
}
