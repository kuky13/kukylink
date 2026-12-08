#!/bin/bash
# Builds the ChatGPT plugin ZIP. Usage: deploy/build-openai-zip.sh [demo_video_url]
set -e
cd "$(dirname "$0")/openai-plugin"
out="${OUT:-$HOME/kukylink-openai-plugin.zip}"
tmp=$(mktemp -d); cp -r plugin.json mcp.json assets "$tmp/"
if [ -n "$1" ]; then
  python3 -c "import json,sys;p=sys.argv[1];d=json.load(open(p));d['extensions']['com.openai']['review']['demo_recording_url']=sys.argv[2];json.dump(d,open(p,'w'),indent=2,ensure_ascii=False)" "$tmp/plugin.json" "$1"
fi
rm -f "$out"; (cd "$tmp" && zip -qr "$out" plugin.json mcp.json assets); rm -rf "$tmp"
echo "$out"
