#!/bin/zsh
set -eu
cd "${0:A:h}"
read 'id?Price Sentinel extension ID (Settings > Updates): '
case "$(uname -m)" in
  arm64) arch=arm64 ;;
  x86_64) arch=amd64 ;;
  *) echo "Unsupported architecture"; exit 1 ;;
esac
"./bin/updater-darwin-$arch" register "$id"
