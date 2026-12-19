#!/bin/bash
# Publish an already tested, signed APK and its corresponding Windows installer.
# Run on the Kukylink host as the service account. No service restart is needed.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^version = "\([0-9.]*\)"/\1/p' apps/Cargo.toml | head -1)
dest=/var/lib/drippy-mcp/apps-public
apk="kukylink-android-$version.apk"
win="kukylink-setup-$version.exe"
portable="kukylink-windows-portatil-$version.zip"
for d in /opt/kukylink-src/public/static /opt/drippy-mcp-v2/public/static; do
  test -d "$d"
  if [[ -e "$d/apps" || -L "$d/apps" ]]; then
    [[ $(readlink "$d/apps") == "$dest" ]] || { echo "Existing apps path is managed elsewhere"; exit 1; }
  fi
done
test -s "dist/apps/$portable"
node apps/channel.mjs
test ! -L "$dest"
install -d -m 0755 "$dest"
for f in "$apk" "$win" "$portable" channel.json; do
  src="dist/app-channel/$f"
  if [[ "$f" == "$portable" ]]; then src="dist/apps/$f"; fi
  if [[ "$f" != channel.json && -e "$dest/$f" ]]; then
    cmp "$src" "$dest/$f" || { echo "Bump the version before replacing a release"; exit 1; }
  fi
  tmp=$(mktemp "$dest/.release.XXXXXXXX")
  install -m 0644 "$src" "$tmp"
  mv -fT "$tmp" "$dest/$f"
done
for d in /opt/kukylink-src/public/static /opt/drippy-mcp-v2/public/static; do
  if [[ ! -L "$d/apps" ]]; then ln -sT "$dest" "$d/apps"; fi
done
for f in channel.json "$apk" "$win" "$portable"; do
  curl --fail --silent --show-error --max-time 120 "https://mcp.kuky.solutions/static/apps/$f" | cmp - "$dest/$f"
  echo "OK  $f"
done
