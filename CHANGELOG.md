# Changelog

## 1.0.0 — 2026-12-14
First public release.

- `flop-loop.mjs`: dynamic escrow, fee modes, 3-claims-per-24h strategy, claim gate, ranked miner selection with endpoint check, automatic refunds (timeout / expireForceOpen) with +30-block margin and fee wait, restart scan for interrupted sessions, single-instance lock.
- `flop-faucet-loop.zsh` v3: nonce-safe claims, Cloudflare-friendly random gaps, claim-gate support, no 24 h sleep after a claim.
- Helper scripts: `flop-voucher`, `flop-channel`, `flop-findchan`, `flop-timeout`, `flop-send`.
- Docs: setup, flow diagrams, schemes, economics, config, lessons, troubleshooting.
