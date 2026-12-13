#!/bin/zsh
# install-faucet-bot.zsh — run flop-faucet-loop.zsh as a background service on macOS (launchd).
#
#   zsh bin/install-faucet-bot.zsh            # install / update and start
#   zsh bin/install-faucet-bot.zsh status     # state + last 10 log lines
#   zsh bin/install-faucet-bot.zsh stop       # stop and unload
#
# Linux: run `caffeinate`-free with systemd or tmux instead, see docs/SETUP.md.
set -e
AGENT_DIR="${FLOP_AGENT_DIR:-$HOME/.flop-agent}"
LABEL="${FAUCET_BOT_LABEL:-io.flop-agent.faucet}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SRC="${0:A:h}/flop-faucet-loop.zsh"
DST="$AGENT_DIR/flop-faucet-loop.zsh"
LOG="${LOG:-$HOME/flop-faucet.log}"
DOM="gui/$(id -u)"

case "${1:-install}" in
  status)
    launchctl print "$DOM/$LABEL" 2>/dev/null | grep -E 'state|pid|last exit' || echo "bot is not installed"
    tail -n 10 "$LOG" 2>/dev/null; exit 0 ;;
  stop)
    launchctl bootout "$DOM/$LABEL" 2>/dev/null && echo "bot stopped" || echo "bot was not running"; exit 0 ;;
esac

[[ -f "$SRC" ]] || { echo "flop-faucet-loop.zsh must be next to this script"; exit 1; }
[[ -f "$AGENT_DIR/agent-hot.json" ]] || { echo "keystore $AGENT_DIR/agent-hot.json not found (see docs/SETUP.md)"; exit 1; }
[[ -f "$AGENT_DIR/flop.env" ]] || { echo "$AGENT_DIR/flop.env not found (copy config/flop.env.example)"; exit 1; }
grep -q 'FLOP_KEY_PASSWORD' "$AGENT_DIR/flop.env" || { echo "FLOP_KEY_PASSWORD missing in flop.env"; exit 1; }
chmod 600 "$AGENT_DIR/flop.env" "$AGENT_DIR/agent-hot.json"

NPMBIN="$(npm prefix -g)/bin"
"$NPMBIN/flop" --version >/dev/null 2>&1 || { echo "flop CLI not installed: npm i -g @flop-labs/cli@latest"; exit 1; }
echo "flop CLI $("$NPMBIN/flop" --version)"

install -m 700 "$SRC" "$DST"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/bin/zsh</string><string>$DST</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$NPMBIN:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>LOG</key><string>$LOG</string>
    <key>FLOP_AGENT_DIR</key><string>$AGENT_DIR</string>
    <key>RPCS</key><string>${RPCS:-wss://testnet.flop.network}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>300</integer>
  <key>StandardOutPath</key><string>$AGENT_DIR/faucet-bot.out</string>
  <key>StandardErrorPath</key><string>$AGENT_DIR/faucet-bot.err</string>
</dict></plist>
EOF

launchctl bootout "$DOM/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOM" "$PLIST"
launchctl enable "$DOM/$LABEL"
sleep 20
echo "== status =="; launchctl print "$DOM/$LABEL" | grep -E 'state|pid' || true
echo "== log =="; tail -n 5 "$LOG" 2>/dev/null || echo "(no log yet)"
echo "Running in the background. Check: zsh bin/install-faucet-bot.zsh status | Stop: zsh bin/install-faucet-bot.zsh stop"
echo "Before re-installing, make sure the last log line is NOT 'unknown outcome' (the pending nonce lives in memory)."
