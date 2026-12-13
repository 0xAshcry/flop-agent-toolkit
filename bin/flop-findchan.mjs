#!/usr/bin/env node
// flop-findchan.mjs — read-only: list computeChannel events for an agent in one block,
// to recover the full channel ID (e.g. from the forceOpen block shown on Flopscan). Signs nothing.
//
//   node flop-findchan.mjs <blockNumber> [agentAddress]
import { createRequire } from "node:module";
import { execSync } from "node:child_process";

const [blk, agent] = process.argv.slice(2);
if (!/^\d+$/.test(blk || "")) { console.error("usage: node flop-findchan.mjs <blockNumber> [agentAddress]"); process.exit(1); }
const root = execSync("npm root -g").toString().trim();
const req = createRequire(`${root}/@flop-labs/cli/package.json`);
const { ApiPromise, WsProvider } = req("@polkadot/api");
const RPCS = (process.env.FLOP_RPCS || "wss://testnet.flop.network").split(/\s+/);

let api;
for (const url of RPCS) {
  const provider = new WsProvider(url);
  try {
    api = await Promise.race([ApiPromise.create({ provider, noInitWarn: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout after 30 s")), 30000))]);
    break;
  } catch (e) { console.log(`rpc ${url} failed: ${e.message}`); await provider.disconnect().catch(() => {}); api = null; }
}
if (!api) { console.error("no RPC reachable"); process.exit(1); }
try {
  const hash = await api.rpc.chain.getBlockHash(Number(blk));
  const events = await (await api.at(hash)).query.system.events();
  let n = 0;
  for (const { event } of events) {
    if (event.section !== "computeChannel") continue;
    const data = event.data.toJSON();
    const text = JSON.stringify(data);
    if (agent && !text.includes(agent)) continue;
    console.log(event.method.padEnd(22), text);
    n++;
  }
  if (!n) console.log("no matching computeChannel events in block", blk);
} catch (e) {
  console.error("error:", e.message || e);
  process.exitCode = 1;
} finally {
  await api.disconnect();
}
