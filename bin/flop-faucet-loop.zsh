#!/bin/zsh
# flop-faucet-loop.zsh v3 — keeps claiming the Testnet agent faucet (CLI >= 0.11.1).
# Install as a background bot:  zsh bin/install-faucet-bot.zsh     Log: ~/flop-faucet.log
# Manual run:  caffeinate -i zsh bin/flop-faucet-loop.zsh      Stop: Ctrl+C
#
# Timing is kept polite: requests every ~60 s get the IP blocked by Cloudflare for ~1 h,
# so every retry waits a random 3–4 min or longer.
#   claimed                      -> next try in 10–15 min (refills have no cooldown; they open
#                                   again as soon as new spend settles)
#   needs settled spend          -> check again every 20–25 min
#   shared cap full              -> sleep until next_free_at + random 20–80 s (no racing)
#   other retryable refusal      -> wait retry_after_seconds, at least 3–4 min, max 30 min
#   faucet busy, 503, timeout    -> keep retrying with backoff (3, 6, 12 … max 30 min)
#   FAUCET_OUTCOME_UNKNOWN       -> retry with the SAME --nonce, which reconciles that
#                                   claim instead of paying again (never double-claims)
#   per-wallet cap               -> wait until next_free_at (else 1 h)
#   setup error (password, keystore, bad args) -> stop
# Working with flop-loop.mjs: while ~/.flop-agent/claim-gate exists the bot sends no requests
# until ~/.flop-agent/claim-now appears (balance low, spend collected), so each claim is a big
# 2x refill instead of many 10-FLOP ones (the faucet allows only ~3 grants per IP per day).
setopt interactivecomments
export PATH="$(npm prefix -g)/bin:$PATH"

AGENT_DIR="${FLOP_AGENT_DIR:-$HOME/.flop-agent}"
KEYSTORE="${KEYSTORE:-$AGENT_DIR/agent-hot.json}"
ENVFILE="${ENVFILE:-$AGENT_DIR/flop.env}"
RPCS=(${=RPCS:-wss://testnet.flop.network})   # first healthy one wins
RPC_I=1
LOG="${LOG:-$HOME/flop-faucet.log}"

set -a; source "$ENVFILE"; set +a
[[ -z "${FLOP_KEY_PASSWORD:-}" ]] && { echo "FLOP_KEY_PASSWORD missing in $ENVFILE"; exit 1; }

log() { print -r -- "$(date -u +%FT%TZ) $*" | tee -a "$LOG"; }
nap() { log "sleep $(( ($1 + 59) / 60 )) min"; sleep "$1"; }

PENDING_NONCE=""     # nonce of a claim whose outcome is unknown; reused until settled
BACKOFF=180          # transient-error backoff, doubles up to 30 min
BURST=0              # quick retries left right after a slot frees (first come, first served)
BURST_TRIES=${BURST_TRIES:-0}   # quick retries per freed slot — off: fast retries get the IP blocked by Cloudflare for ~1 h
BURST_GAP=${BURST_GAP:-200}     # seconds between quick retries if you turn them back on
jit() { print $(( 180 + RANDOM % 61 )); }   # polite random gap 180–240 s between faucet requests

log "start — flop $(flop --version 2>/dev/null) keystore=${KEYSTORE:t} rpcs=${RPCS[*]}"
GATE="${GATE:-$AGENT_DIR/claim-gate}"      # present while flop-loop.mjs runs: claim only when it asks
CLAIM_NOW="${CLAIM_NOW:-$AGENT_DIR/claim-now}"  # flop-loop.mjs creates this when the balance is low
GATE_LOGGED=0
while true; do
  if [[ -f "$GATE" ]] && ! kill -0 "$(cat "$GATE" 2>/dev/null)" 2>/dev/null; then
    log "claim-gate left by a stopped flop-loop — removing it"; rm -f "$GATE" "$CLAIM_NOW"
  fi
  if [[ -f "$GATE" && ! -f "$CLAIM_NOW" && -z "$PENDING_NONCE" ]]; then
    (( GATE_LOGGED )) || log "flop-loop is spending — holding claims until it asks for a refill (no faucet requests meanwhile)"
    GATE_LOGGED=1; sleep 300; continue
  fi
  GATE_LOGGED=0
  RPC="${RPCS[$RPC_I]}"
  args=(--network testnet --rpc "$RPC" faucet request
        --keystore "$KEYSTORE" --password-env FLOP_KEY_PASSWORD --json)
  [[ -n "$PENDING_NONCE" ]] && args+=(--nonce "$PENDING_NONCE")
  OUT=$(flop "${args[@]}" 2>&1)

  read OK RETRY AFTER CODE NEXTFREE NONCE MSG <<< "$(print -r -- "$OUT" | python3 -c '
import sys, json, re, datetime as dt
t = sys.stdin.read(); m = re.search(r"\{.*\}", t, re.S)
try: d = json.loads(m.group(0)) if m else {}
except Exception: d = {}
msg = (d.get("message") or (t.strip().splitlines() or ["no output"])[-1])
nf, secs = d.get("next_free_at") or "", "-"
if nf:
    try: secs = max(0, int((dt.datetime.fromisoformat(str(nf).replace("Z","+00:00")) - dt.datetime.now(dt.timezone.utc)).total_seconds()))
    except Exception: pass
n = d.get("nonce") or (re.search(r"nonce\D{0,3}(\d+)", msg) or [None, None])[1] or "-"
print(str(d.get("ok", False)).lower(), str(d.get("retryable", False)).lower(),
      d.get("retry_after_seconds") or 0, d.get("code") or "-", secs, n,
      msg.replace(" ", "_")[:1500])')"
  M="${MSG//_/ }"

  if [[ "$OK" == "true" ]]; then
    log "CLAIMED ✅ $M"; PENDING_NONCE=""; BACKOFF=180; BURST=0; rm -f "$CLAIM_NOW"
    # refills have no cooldown any more: the next one opens as soon as new spend settles
    nap $(( 600 + RANDOM % 300 ))

  elif [[ "$CODE" == *OUTCOME_UNKNOWN* || ( "$CODE" == "-" && "$NONCE" != "-" ) ]]; then
    [[ "$NONCE" != "-" ]] && PENDING_NONCE="$NONCE"
    log "unknown outcome [$CODE] nonce=${PENDING_NONCE:-?} — will reconcile with the same nonce: $M"
    nap $(( BACKOFF + RANDOM % 30 )); BACKOFF=$(( BACKOFF*2 > 1800 ? 1800 : BACKOFF*2 ))

  elif [[ "$RETRY" == "true" ]]; then
    PENDING_NONCE=""
    if (( BURST > 0 )); then
      # just after a slot opened: short, limited retries so we are among the first
      BURST=$(( BURST - 1 )); log "race [$CODE] — retry in ${BURST_GAP}s (${BURST} left)"; sleep $BURST_GAP
    elif [[ "$NEXTFREE" != "-" ]] && (( NEXTFREE <= 1800 )); then
      # sleep until the exact second the next slot frees, then race for it
      log "wait [$CODE] next slot in ${NEXTFREE}s (+ random 20–80 s)"
      sleep $(( NEXTFREE + 20 + RANDOM % 61 )); BURST=$BURST_TRIES
    else
      J=$(jit); W=$(( AFTER < J ? J : (AFTER > 1800 ? 1800 : AFTER) ))
      log "wait [$CODE] $M"; nap $W
    fi

  elif [[ "${M:l}" == *"spend missing"* || "${M:l}" == *"insufficient approved finalized spend"* ]]; then
    # no new settled spend since the last grant: nothing to do until a session settles
    log "needs spend [$CODE] — waiting for a settled session (next check in ~20–25 min)"
    PENDING_NONCE=""; nap $(( 1200 + RANDOM % 300 ))

  elif [[ "$CODE" == *DAILY* || "$CODE" == *RATE* || "${M:l}" == *agent_daily_cap* || "${M:l}" == *per*wallet* ]]; then
    W=$([[ "$NEXTFREE" == "-" ]] && echo 3600 || echo $(( NEXTFREE + 120 )))
    log "wallet cap [$CODE] $M"; PENDING_NONCE=""; nap $W

  elif [[ "${M:l}" == *password* || "${M:l}" == *keystore* || "${M:l}" == *decrypt* \
       || "$CODE" == *USAGE* || "$CODE" == *INVALID_ARG* || "$CODE" == *SIGNER* ]]; then
    log "STOP [$CODE] $M — fix this, then start the loop again"; exit 1

  else   # faucet busy / 503 / timeout / RPC hiccup: never give up
    if [[ "${M:l}" == *rpc* || "${M:l}" == *websocket* || "${M:l}" == *connect* || "${M:l}" == *genesis* ]]; then
      RPC_I=$(( RPC_I % ${#RPCS} + 1 )); log "switching RPC -> ${RPCS[$RPC_I]}"
    fi
    log "busy [$CODE] $M"
    nap $(( BACKOFF + RANDOM % 30 )); BACKOFF=$(( BACKOFF*2 > 1800 ? 1800 : BACKOFF*2 ))
  fi
done
