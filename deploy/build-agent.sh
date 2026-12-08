#!/bin/bash
# Packs client-node into public/downloads/kukylink.tgz (served at /drippy.tgz for npx).
set -e
cd "$(dirname "$0")/../client-node"
f=$(npm pack --silent --pack-destination ../public/downloads)
mv -f "../public/downloads/$f" ../public/downloads/kukylink.tgz
echo "public/downloads/kukylink.tgz ($(du -h ../public/downloads/kukylink.tgz | cut -f1))"
