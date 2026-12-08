#!/bin/bash
# Publishes claude-marketplace/ as a read-only git repo served at /claude.git (dumb HTTP; no GitHub needed).
set -e
cd "$(dirname "$0")/.."
OUT=public/claude.git; TMP=$(mktemp -d)
cp -a claude-marketplace/. "$TMP/"
git -C "$TMP" init -q -b main
git -C "$TMP" -c user.email=kukysolutions@gmail.com -c user.name="Kuky Solutions" add -A
git -C "$TMP" -c user.email=kukysolutions@gmail.com -c user.name="Kuky Solutions" commit -qm "Kukylink $(python3 -c "import json;print(json.load(open('claude-marketplace/.claude-plugin/marketplace.json'))['metadata']['version'])")"
rm -rf "$OUT"; git clone -q --bare "$TMP" "$OUT"; git -C "$OUT" update-server-info; rm -rf "$TMP"
echo "$OUT pronto ($(git -C "$OUT" log --oneline | head -1))"
