#!/bin/bash
# Packs client-node into public/downloads/drippy.tgz (served at /drippy.tgz for npx).
set -e
cd "$(dirname "$0")/../client-node"
f=$(npm pack --silent --pack-destination ../public/downloads)
mv -f "../public/downloads/$f" ../public/downloads/drippy.tgz
echo "public/downloads/drippy.tgz ($(du -h ../public/downloads/drippy.tgz | cut -f1))"
