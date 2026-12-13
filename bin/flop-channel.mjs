#!/usr/bin/env node
// flop-channel.mjs — read-only: show one compute channel's state and the agent's balance.
// Uses the @polkadot libraries that ship with the globally installed @flop-labs/cli. Signs nothing.
//
//   node flop-channel.mjs <channelIdHex> [agentAddress]
import { createRequire } from "node:module";
import { execSync } from "node:child_process";

const [id, agent] = process.argv.slice(2);
if (!/^0x[0-9a-fA-F]{64}$/.test(id || "")) {
  console.error("usage: node flop-channel.mjs <0x…channelId> [agentAddress]");
  process.exit(1);
}
const root = execSync("npm root -g").toString().trim();
const req = createRequire(`${root}/@flop-labs/cli/package.json`);
const { ApiPromise, WsProvider } = req("@polkadot/api");

const RPCS = (process.env.FLOP_RPCS || "wss://testnet.flop.network").split(/\s+/);
const fmt = (x) => (Number(BigInt(x) / 10n ** 14n) / 1e4).toFixed(4);

let api;
for (const url of RPCS) {
  const provider = new WsProvider(url);
  try {
    api = await Promise.race([
      ApiPromise.create({ provider, noInitWarn: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout after 30 s")), 30000)),
    ]);
    console.log("rpc        ", url);
    break;
  } catch (e) {
    console.log(`rpc ${url} failed: ${e.message}`);
    await provider.disconnect().catch(() => {});
    api = null;
  }
}
if (!api) { console.error("no RPC reachable"); process.exit(1); }

try {
  const best = (await api.rpc.chain.getHeader()).number.toNumber();
  const fin = (await api.rpc.chain.getHeader(await api.rpc.chain.getFinalizedHead())).number.toNumber();
  console.log("head       ", best, " finalized", fin);
  const opt = await api.query.computeChannel.channels(id);
  if (opt.isNone) {
    console.log("channel    ", id, "-> NOT FOUND (closed and removed: settled, expired or timed out)");
  } else {
    const ch = opt.unwrap().toJSON();
    console.log("channel    ", id);
    console.log("state      ", JSON.stringify(ch.state));
    console.log("openedAt   ", ch.openedAt, " maxDuration", ch.maxDuration);
    console.log("miner      ", ch.miner);
    console.log("agent      ", ch.agent);
    if (ch.escrow != null) console.log("escrow     ", fmt(ch.escrow), "FLOP");
    console.log("settled    ", JSON.stringify(ch.settledTurns ?? null), " consumed", JSON.stringify(ch.lockedComputeConsumed ?? null));
    if (process.env.FULL) console.log("full       ", JSON.stringify(ch, null, 1));
  }
  if (agent) {
    const acc = await api.query.system.account(agent);
    console.log("agent free ", fmt(acc.data.free.toString()), "FLOP  reserved", fmt(acc.data.reserved.toString()), "FLOP");
  }
} catch (e) {
  console.error("error:", e.message || e);
  process.exitCode = 1;
} finally {
  await api.disconnect();
}
