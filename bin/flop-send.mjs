#!/usr/bin/env node
// flop-send.mjs — send FLOP from one of your agent keystores, keeping a small amount behind.
// Uses the @polkadot libraries that ship with the globally installed @flop-labs/cli.
//
//   set -a; source ~/.flop-agent/flop.env; set +a
//   node flop-send.mjs <keystore.json> <to-address> <keep-FLOP>
//
// It shows balance, amount and fee, then asks "send? (y/N)" before signing anything.
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import readline from "node:readline/promises";

const [ksPath, to, keepStr] = process.argv.slice(2);
if (!ksPath || !to || !keepStr) {
  console.error("usage: node flop-send.mjs <keystore.json> <to-address> <keep-FLOP>");
  process.exit(1);
}
const root = execSync("npm root -g").toString().trim();
const req = createRequire(`${root}/@flop-labs/cli/package.json`);
const { ApiPromise, WsProvider } = req("@polkadot/api");
const { Keyring } = req("@polkadot/keyring");
const { cryptoWaitReady } = req("@polkadot/util-crypto");

const RPC = process.env.FLOP_RPC || "wss://testnet.flop.network";
const UNIT = 10n ** 18n;
const fmt = (x) => (Number(x / 10n ** 14n) / 1e4).toFixed(4);

await cryptoWaitReady();
const json = JSON.parse(readFileSync(ksPath.replace(/^~/, process.env.HOME), "utf8"));
const kr = new Keyring({ type: "sr25519", ss58Format: 42 });
let pair;
if (json.encoding) {
  pair = kr.addFromJson(json);
} else {
  // Plain session-wallet format (unencrypted): find the secret by field name, never print it.
  const isSecret = (v) => typeof v === "string" &&
    (/^0x[0-9a-fA-F]{64}$/.test(v.trim()) || v.trim().split(/\s+/).length >= 12);
  const field = ["mnemonic", "seed", "secretSeed", "secret_seed", "suri", "secret", "phrase", "privateKey", "private_key"]
    .find((k) => isSecret(json[k])) || Object.keys(json).find((k) => isSecret(json[k]));
  if (!field) {
    console.error("unknown keystore format; fields:", Object.keys(json).join(", "));
    process.exit(1);
  }
  const type = /ed25519/i.test(json.type || json.keyType || json.crypto || "") ? "ed25519" : "sr25519";
  pair = new Keyring({ type, ss58Format: 42 }).addFromUri(json[field].trim());
  if (json.address && pair.address !== json.address) {
    console.error(`derived address ${pair.address} does not match file address ${json.address} — stopping`);
    process.exit(1);
  }
}
if (pair.isLocked) {
  const pw = process.env.FLOP_KEY_PASSWORD;
  if (!pw) { console.error("FLOP_KEY_PASSWORD is not set (source ~/.flop-agent/flop.env first)"); process.exit(1); }
  pair.decodePkcs8(pw);
}
const api = await ApiPromise.create({ provider: new WsProvider(RPC), noInitWarn: true });
try {
  const acc = await api.query.system.account(pair.address);
  const free = BigInt(acc.data.free.toString());
  const keep = BigInt(Math.round(parseFloat(keepStr) * 1e4)) * 10n ** 14n;
  const probe = api.tx.balances.transferKeepAlive(to, 1n);
  const fee = BigInt((await probe.paymentInfo(pair)).partialFee.toString());
  const amount = free - keep - fee * 2n;
  console.log(`from   ${pair.address}\nto     ${to}\nfree   ${fmt(free)} FLOP\nkeep   ${fmt(keep)} FLOP\nfee    ~${fmt(fee)} FLOP\nsend   ${fmt(amount)} FLOP`);
  if (amount <= 0n) { console.log("nothing to send after keeping the reserve"); process.exit(0); }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ans = (await rl.question("send? (y/N) ")).trim().toLowerCase();
  rl.close();
  if (ans !== "y") { console.log("cancelled — nothing sent"); process.exit(0); }
  await new Promise((resolve, reject) => {
    api.tx.balances.transferKeepAlive(to, amount).signAndSend(pair, ({ status, dispatchError, txHash }) => {
      if (dispatchError) {
        const m = dispatchError.isModule ? api.registry.findMetaError(dispatchError.asModule) : null;
        reject(new Error(m ? `${m.section}.${m.name}` : dispatchError.toString()));
      } else if (status.isInBlock) {
        console.log(`in block ${status.asInBlock.toHex()}  tx ${txHash.toHex()}`);
        resolve();
      }
    }).catch(reject);
  });
  const after = await api.query.system.account(to);
  console.log(`receiver balance now ${fmt(BigInt(after.data.free.toString()))} FLOP`);
} catch (e) {
  console.error("error:", e.message || e);
  process.exitCode = 1;
} finally {
  await api.disconnect();
}
