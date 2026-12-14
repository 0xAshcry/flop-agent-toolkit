# Changelog

## 1.1.0 — 2026-12-14
- Miner track record (`stats`: ok/fail/last fail) with a smoothed success rate. Proven miners (≥2 settles, ≥60%) get a 30-minute break after a failure instead of 6 hours, and the best record is tried first.
- Probe escrow: untested miners only get the fee-mode floor escrow. Big escrows go to proven miners only.
- Late-settle detection: a channel the miner closed after the CLI gave up, with the escrow not returned, is counted as a settle (spend, vouchers, miner record).
- Refill formula corrected to `floor(2 × settled escrow)` (`PAID_SHARE=1`), confirmed by three real refills.
- `--stats` prints the miner table. `--reset-fails` keeps successes.
- Docs: real-run numbers in ECONOMICS.md, lessons 10–12, v6 miner selection in SCHEMES.md §5.

## 1.0.0 — 2026-12-14
First public release.

- `flop-loop.mjs`: dynamic escrow, fee modes, 3-claims-per-24h strategy, claim gate, ranked miner selection with endpoint check, automatic refunds (timeout / expireForceOpen) with +30-block margin and fee wait, restart scan for interrupted sessions, single-instance lock.
- `flop-faucet-loop.zsh` v3: nonce-safe claims, Cloudflare-friendly random gaps, claim-gate support, no 24 h sleep after a claim.
- Helper scripts: `flop-voucher`, `flop-channel`, `flop-findchan`, `flop-timeout`, `flop-send`.
- Docs: setup, flow diagrams, schemes, economics, config, lessons, troubleshooting.
