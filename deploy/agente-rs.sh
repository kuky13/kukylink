#!/bin/bash
# Release of the native agent: builds every target, writes manifest.json, signs it (Ed25519) and installs the files in
# the folder the server serves at /kukylink/rs/ (KUKYLINK_RS_DIR, default /var/lib/drippy-mcp/kukylink-rs).
#   bash deploy/agente-rs.sh                 # build + sign + install
#   SKIP_BUILD=1 bash deploy/agente-rs.sh    # only sign and install binaries already built
# Needs: rust (~/.cargo/bin), zig + cargo-zigbuild, openssl 3, the private key (never in git):
#   KUKYLINK_SIGN_KEY (default ~/kukylink-release-keys/update-ed25519.pem) and its .pub.hex beside it.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=$HOME/.cargo/bin:$HOME/.local/bin:$PATH
KEY=${KUKYLINK_SIGN_KEY:-$HOME/kukylink-release-keys/update-ed25519.pem}
PUB=$(cat "${KEY%.pem}.pub.hex")
OUT=${KUKYLINK_RS_DIR:-/var/lib/drippy-mcp/kukylink-rs}
TARGET_DIR=${CARGO_TARGET_DIR:-$PWD/agent-rs/target}
TARGETS="x86_64-unknown-linux-musl aarch64-unknown-linux-musl x86_64-pc-windows-gnu x86_64-apple-darwin aarch64-apple-darwin"
VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' agent-rs/Cargo.toml | head -1)
[[ ${#PUB} == 64 ]] || { echo "chave pública inválida"; exit 1; }
if [[ -z ${SKIP_BUILD:-} ]]; then
  for t in $TARGETS; do
    echo "== $t"
    (cd agent-rs && KUKYLINK_UPDATE_PUBKEY=$PUB CARGO_TARGET_DIR=$TARGET_DIR CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-2} \
      nice -n 19 cargo zigbuild --release --target "$t" -q)
  done
fi
STAGE=$(mktemp -d); trap 'rm -rf "$STAGE"' EXIT
python3 - "$VERSION" "$STAGE" "$TARGET_DIR" $TARGETS <<'PY'
import hashlib, json, os, shutil, sys
version, stage, tdir, *targets = sys.argv[1:]
m = {"version": version, "targets": {}}
for t in targets:
    exe = '.exe' if 'windows' in t else ''
    src = os.path.join(tdir, t, 'release', 'kukylink' + exe)
    name = f'kukylink-{t}{exe}'
    shutil.copyfile(src, os.path.join(stage, name))
    b = open(src, 'rb').read()
    m["targets"][t] = {"url": f"/kukylink/rs/{name}", "sha256": hashlib.sha256(b).hexdigest(), "size": len(b)}
open(os.path.join(stage, 'manifest.json'), 'w').write(json.dumps(m, separators=(',', ':')))
PY
openssl pkeyutl -sign -inkey "$KEY" -rawin -in "$STAGE/manifest.json" | xxd -p -c 128 > "$STAGE/manifest.sig"
# check the signature with the public key before publishing anything
openssl pkey -in "$KEY" -pubout -out "$STAGE/pub.pem"
xxd -r -p "$STAGE/manifest.sig" > "$STAGE/sig.bin"
openssl pkeyutl -verify -pubin -inkey "$STAGE/pub.pem" -rawin -in "$STAGE/manifest.json" -sigfile "$STAGE/sig.bin" >/dev/null
rm "$STAGE/pub.pem" "$STAGE/sig.bin"
mkdir -p "$OUT"; chmod 755 "$OUT"
# binaries first, manifest last, so an agent never sees a manifest pointing at a missing file
for f in "$STAGE"/kukylink-*; do install -m 644 "$f" "$OUT/"; done
install -m 644 "$STAGE/manifest.sig" "$OUT/manifest.sig.new"; install -m 644 "$STAGE/manifest.json" "$OUT/manifest.json.new"
mv "$OUT/manifest.sig.new" "$OUT/manifest.sig"; mv "$OUT/manifest.json.new" "$OUT/manifest.json"
echo "agente nativo $VERSION publicado em $OUT:"; ls -la "$OUT"
