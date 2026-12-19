#!/usr/bin/env bash
# Pairs the official `adb` with our device-side implementation, N times with the
# right code and once with a wrong one. Needs no phone.
# Usage: ADB=/path/to/adb scripts/interop-pairing.sh [rounds]
set -u
cd "$(dirname "$0")/../rust"
ADB=${ADB:-adb}; ROUNDS=${1:-10}
TMP=$(mktemp -d); trap 'rm -rf "$TMP"; "$ADB" -P 5038 kill-server >/dev/null 2>&1' EXIT
command -v cygpath >/dev/null && TMP=$(cygpath -m "$TMP")
cargo build -q -p easydex-cli || exit 1
# A throwaway home keeps the developer's own adb key out of the test.
export ANDROID_USER_HOME="$TMP" HOME="$TMP" USERPROFILE="$TMP"
CLI="${CARGO_TARGET_DIR:-target}/debug/easydex-cli"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -outform DER -out "$TMP/raw.der" 2>/dev/null
openssl pkcs8 -topk8 -nocrypt -inform DER -in "$TMP/raw.der" -outform DER -out "$TMP/key.der"

round() { # server-code client-code
  "$CLI" serve-pairing "$TMP/key.der" 0 "$1" >"$TMP/out" 2>&1 & local pid=$!
  for _ in $(seq 50); do grep -q waiting "$TMP/out" && break; sleep 0.1; done
  local addr; addr=$(sed -n 's/waiting on //p' "$TMP/out" | tr -d '\r')
  timeout 20 "$ADB" -P 5038 pair "$addr" "$2" 2>&1 | tr -d '\r'; wait $pid
}
ok=0
for i in $(seq "$ROUNDS"); do
  code=$(printf %06d $((RANDOM * 30 % 1000000)))
  r=$(round "$code" "$code"); echo "$i: $r"
  # The encoding of the keys themselves is covered by a vector test in rust/adb.
  grep -q "^Successfully paired" <<<"$r" && grep -qE "[A-Za-z0-9+/]{600,}" "$TMP/out" && ok=$((ok + 1))
done
wrong=$(round 111111 222222); echo "wrong code: $wrong / $(tr -d '\r' <"$TMP/out" | tail -1)"
echo "$ok/$ROUNDS paired"
[ "$ok" = "$ROUNDS" ] && ! grep -q "^Successfully" <<<"$wrong"
