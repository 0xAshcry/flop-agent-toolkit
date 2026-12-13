#!/usr/bin/env node
// flop-voucher.mjs — read-only: show an account's free FLOP and its Assets-pallet balances
// (the Agent Voucher asset shows up here once a paid session settles). Signs nothing.
// Based on qlueID/flop-testnet-toolkit scripts/flop-voucher.mjs, using the @flop-labs/cli libraries.
//
//   node flop-voucher.mjs <address>
import { createRequire } from "node:module";
import { execSync } from "node:child_process";

const who = process.argv[2];
if (!who) { console.error("usage: node flop-voucher.mjs <address>"); process.exit(1); }
const root = execSync("npm root -g").toString().trim();
const req = createRequire(`${root}/@flop-labs/cli/package.json`);
const { ApiPromise, WsProvider } = req("@polkadot/api");
const RPCS = (process.env.FLOP_RPCS || "wss://testnet.flop.network").split(/\s+/);
const fmt = (x, d = 18) => (Number(BigInt(x) * 10000n / 10n ** BigInt(d)) / 1e4).toFixed(4);

let api;
for (const url of RPCS) {
  const provider = new WsProvider(url);
  try {
    api = await Promise.race([ApiPromise.create({ provider, noInitWarn: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout after 30 s")), 30000))]);
    console.log("rpc     ", url); break;
  } catch (e) { console.log(`rpc ${url} failed: ${e.message}`); await provider.disconnect().catch(() => {}); api = null; }
}
if (!api) { console.error("no RPC reachable"); process.exit(1); }
try {
  console.log("head    ", (await api.rpc.chain.getHeader()).number.toNumber());
  const acc = await api.query.system.account(who);
  const d = acc.data;
  console.log("FLOP    ", fmt(d.free.toString()), "free |", fmt(d.reserved.toString()), "reserved |",
    fmt((d.frozen ?? d.miscFrozen ?? 0).toString()), "frozen");
  if (!api.query.assets) { console.log("no assets pallet on this chain"); }
  else {
    let found = 0;
    for (const key of await api.query.assets.asset.keys()) {
      const id = key.args[0].toString();
      const bal = (await api.query.assets.account(id, who)).toJSON();
      if (!bal) continue;
      const m = (await api.query.assets.metadata(id)).toJSON();
      const name = m.name && m.name.startsWith("0x") ? Buffer.from(m.name.slice(2), "hex").toString() : m.name;
      console.log(`asset ${id}`.padEnd(9), name || "?", "=", fmt(BigInt(bal.balance), m.decimals || 18));
      found++;
    }
    if (!found) console.log("assets   none held (no vouchers yet)");
  }
} catch (e) {
  console.error("error:", e.message || e);
  process.exitCode = 1;
} finally {
  await api.disconnect();
}
