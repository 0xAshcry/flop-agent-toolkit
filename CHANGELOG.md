# Changelog

## 1.2.0 — 2026-12-14 (loop v7)
- Parallel sessions: `PARALLEL` (default 2) sessions at once, at least `STAGGER_S` apart, one per miner.
- Background refund queue: a failed channel no longer blocks the loop; the slot is reused at once.
- Wallet transactions are serialized (`OPEN_HOLD_S` after each session start, refunds in between) to avoid nonce collisions.
- Refund reserve is held per running session.
- `MODEL_RANK` replaces `BIG_MODEL_FIRST`: auto model choice 14b → 8b → 4b → 32b-fp8, other models skipped.
- `SESSION_TIMEOUT` (default 600 s) replaces the fixed `MAX_DURATION`+120 s kill.
- Late-settle detection reads the channel's chain events instead of guessing from the balance.
- Defaults: `ESCROW_MAX` 6 (was 10), `MAX_SESSIONS_PER_DAY` 60 (was 20). `GAP_SECONDS` removed.
- `--stats` shows totals, settles per model and the refund queue; it no longer takes the lock.
- Docs: SCHEMES §12, LESSONS #13, ECONOMICS §8, CONFIG parallel section.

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
