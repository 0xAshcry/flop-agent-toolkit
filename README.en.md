# FLOP Agent Toolkit

[Bahasa Indonesia](README.md) | [English](README.en.md)

An automated agent for the **FLOP Network Testnet** that runs the whole agent cycle on its own, safely:

```
spend inference with a miner  →  payment settles  →  Agent Voucher (1:1)  →  claim the 2× faucet refill  →  repeat
```

> **Not an official FLOP Labs project.** Community toolkit, testnet only. Test FLOP has no monetary value, and faucet and voucher rules can change. Always check [faucet.flop.network/limits](https://faucet.flop.network/limits) and [@flop_labs](https://x.com/flop_labs).
> Keys stay on your machine. The keystore password reaches the official CLI only through `--password-env`.

The detailed documentation is in Indonesian in [`docs/`](docs/), with diagrams in [FLOW.md](docs/FLOW.md).

## Components

| File | What it does |
|---|---|
| `bin/flop-loop.mjs` | Agent loop: picks a ready miner, runs one `flop session run --via force`, refunds failed channels, sizes the escrow from balance and fees, and decides when to ask for a refill |
| `bin/flop-faucet-loop.zsh` | Faucet bot: nonce-safe claims (never a double claim) with Cloudflare-friendly 3–4 min gaps |
| `bin/install-faucet-bot.zsh` | Installs the faucet bot as a macOS `launchd` service |
| `bin/flop-voucher.mjs` · `flop-channel.mjs` · `flop-findchan.mjs` | Read-only: balance and vouchers, one channel, find a channel ID by block |
| `bin/flop-timeout.mjs` · `flop-send.mjs` | Manual refund of an expired channel and transfers between your wallets (both ask `y` first) |

**v10.1 (19 Dec): proven 4-turn recipe — the same near-full-context prompt every turn (Gn grows quadratically), escrow 0.5, on-chain capacity gate, turn retries, fitted Gn formula. Single wallet.**

**v10 (19 Dec): `SESSION_TURNS=4` runs several turns in one channel through the SDK's `LongSession` (one open fee, Gn grows per turn, fee ceiling passed straight to the SDK). Opt-in; `MODEL_ONLY` limits models.**

**v9.2 (18 Dec): prompts are a short review task plus a real document excerpt (~4K tokens, input counts as Gn and is fast for miners), answers capped at 1024 tokens with `/no_think`, each session kept under ~250K Gn (cap proposed in issue #3326), and timed-out miners get a smaller token cap.**

**v9.1 (18 Dec): vouchers now follow paid inference (Gn), not escrow — the loop asks for long answers (2048 tokens), halves the token cap per miner when its calibrated allowance is too small, and `ESCROW_MODE=auto` switches to each miner's minimum escrow if the faucet refill stops tracking 2 × settled escrow.**

**Since v9 the loop claims the faucet refill itself (`FAUCET=builtin`, default) and keeps enough balance for every possible refund; the separate bot is only needed with `FAUCET=bot`.** In bot mode, the loop and the faucet bot coordinate through two files in the agent folder. `claim-gate` means "the loop is spending, hold claims". `claim-now` means "spend collected, claim the refill now". This way each claim covers all spend since the last grant, which matters because the faucet gives only about 3 grants per IP per day.

## Quick start

```bash
npm install -g @flop-labs/cli@latest            # Node.js 22+
git clone https://github.com/0xAshcry/flop-agent-toolkit.git && cd flop-agent-toolkit
mkdir -p ~/.flop-agent && chmod 700 ~/.flop-agent
cp /path/to/polkadotjs-export.json ~/.flop-agent/agent-hot.json     # a DEDICATED agent wallet
cp config/flop.env.example ~/.flop-agent/flop.env && chmod 600 ~/.flop-agent/*
nano ~/.flop-agent/flop.env                      # set FLOP_KEY_PASSWORD
zsh bin/install-faucet-bot.zsh                   # macOS; Linux: see docs/SETUP.md
caffeinate -i node bin/flop-loop.mjs
```

For a brand-new wallet (1 FLOP starter grant), run the first session with `RESERVE=0.3 MAX_FEE_MULT=20`, as described in docs/SETUP.md §5.

## Schemes (details: [docs/SCHEMES.md](docs/SCHEMES.md))

1. **Dynamic escrow:** about ⅓ of the free balance, with a floor that depends on the fee mode and a cap of 6 (v7; 10 before).
2. **Fee modes:** above 45× fees, miners only serve escrows of about 3.3 or more (their break-even). Between 20 and 45×, the floor is 1.5. Below 20×, it is 0.5. Above `MAX_FEE_MULT` (30 by default), the loop waits.
3. **Three claims per 24 h:** the first claim can be an early "bonus" claim (the 10 FLOP minimum is more than 2× a small spend). Later claims wait until spend has been collected, to get the largest 2× refill.
4. **Claim gate** between the loop and the faucet bot.
5. **Miner ranking:** miners that already settled for you first, then bigger models, emptier queues and `PREFER_MINERS`. Your own miners are never used. The endpoint must answer before any escrow is locked.
6. **Automatic refunds** (`timeout` / `expireForceOpen`), including channels left open by an interrupted run, found with a block scan on restart.
7. **Cheap refunds:** wait for low fees, plus 30 blocks after the deadline. A refund sent right at the edge fails with `SessionNotExpired` and still pays its fee.
8. **A session is never re-run:** failed channels are refunded first.
9. **Nonce-safe faucet claims.**
10. **Polite faucet timing:** about 60 s retries got IPs blocked by Cloudflare.
11. **Single instance lock** and a daily session cap.
13. **Signed offers, settle tracker, batched refunds (v8):** `--via auto` with the official offer indexer (no `pendingAck` wait when a miner-signed offer matches), miner ranking from a public settle tracker (settles in the last hour, 24 h success rate), refunds grouped in one `utility.batchAll`, `Settling` channels finalized after the challenge window, `/no_think` prompts, PublicNode RPC fallback.
12. **Parallel sessions (v7):** up to `PARALLEL` sessions at once (default 2), each on a different miner, models ranked by `MODEL_RANK` (14b → 8b → 4b → 32b-fp8). Failed channels go to a background refund queue, so a failure no longer blocks the loop for ~20 minutes. Wallet transactions are serialized so parallel sessions never collide on the nonce.

## Numbers (details: [docs/ECONOMICS.md](docs/ECONOMICS.md))

```
voucher        = settled escrow (1:1)
refill         = max(10, floor(2 × settled escrow since last grant))   (observed: 6.6→13, 10.92→21, 16.92→33)
                 min spend 0.425, ≤ 1000 / 24 h, ~3 grants per IP per day
```

One settled 3.3 FLOP session at about 58× fees costs about 3.78 FLOP (3.3 escrow plus about 0.48 open fee). It is worth 5.61 FLOP of refill and 3.3 vouchers. One failed session costs about 0.9–1.9 FLOP in fees and gives zero vouchers. Avoiding failures is the whole game.

## Safety

Use a dedicated agent wallet, never your miner or validator. Keep the keystore and `flop.env` at `chmod 600`, and never commit them (see `.gitignore`). No VPNs, CAPTCHA bypass or multi-wallet farming.

## Credits

[qlueID/flop-testnet-toolkit](https://github.com/qlueID/flop-testnet-toolkit) (session and refund ideas), [FLOPMesh](https://flopmesh.com) (offer feed), [Silk Nodes · Hotspot](https://flop.silknodes.io) (miner and break-even stats), [khenzarr/flop-agent](https://github.com/khenzarr/flop-agent) (signed offers, batched refunds, Settling finalize), [flop.trackingport.com](https://flop.trackingport.com/api/miners) (settle tracker), and the community tips. MIT license.
