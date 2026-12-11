#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}/.."
ROOT="$HOME/Library/Application Support/PriceSentinel"
HOSTS="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
LABEL=local.pricesentinel.checks
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
NODE=$(command -v node)
ID=${1:-$(node -e 'console.log(require("crypto").createHash("sha256").update(process.cwd()).digest("hex").slice(0,32).replace(/./g,c=>String.fromCharCode(97+parseInt(c,16))))')}
[[ "$ID" =~ ^[a-p]{32}$ ]] || exit 1
mkdir -p "$ROOT/helper" "$ROOT/src" "$HOSTS" "$HOME/Library/LaunchAgents"
cp helper/*.mjs helper/package*.json "$ROOT/helper/"
cp src/{ozon-reader,wildberries,aliexpress}.js "$ROOT/src/"
(cd "$ROOT/helper" && npm ci --ignore-scripts --no-audit --no-fund)
cat >"$ROOT/native" <<SCRIPT
#!/bin/sh
exec "$NODE" "$ROOT/helper/native.mjs"
SCRIPT
chmod 700 "$ROOT/native"
cat >"$HOSTS/local.pricesentinel.json" <<JSON
{"name":"local.pricesentinel","description":"Price Sentinel","path":"$ROOT/native","type":"stdio","allowed_origins":["chrome-extension://$ID/"]}
JSON
cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>$LABEL</string>
<key>ProgramArguments</key><array><string>$NODE</string><string>$ROOT/helper/service.mjs</string></array>
<key>KeepAlive</key><true/><key>RunAtLoad</key><true/>
</dict></plist>
PLIST
if launchctl print "gui/$UID/$LABEL" >/dev/null 2>&1; then
  launchctl kickstart -k "gui/$UID/$LABEL"
else
launchctl bootstrap "gui/$UID" "$PLIST"
fi
echo "Price Sentinel: $ID"
