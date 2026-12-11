#!/bin/zsh
set -eu
launchctl bootout "gui/$UID/local.pricesentinel.checks" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/local.pricesentinel.checks.plist" "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/local.pricesentinel.json"
echo "Price Sentinel stopped. Local data and the profile have been kept."
