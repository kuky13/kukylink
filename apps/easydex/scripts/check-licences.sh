#!/usr/bin/env bash
# Checks the licence of everything that goes into the app, then plants a GPL
# dependency on each side to prove the checks would notice one.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cd "$root/rust"
cargo deny --locked check licenses bans sources

mkdir "$tmp/rust" "$tmp/rust/planted" "$tmp/rust/planted/src"
cp -r Cargo.toml Cargo.lock deny.toml adb core ffi cli pc "$tmp/rust/"
printf '[package]\nname = "planted"\nversion = "1.0.0"\nedition = "2024"\nlicense = "GPL-3.0-only"\n' > "$tmp/rust/planted/Cargo.toml"
touch "$tmp/rust/planted/src/lib.rs"
printf '\n[dependencies.planted]\npath = "../planted"\n' >> "$tmp/rust/core/Cargo.toml"
if (cd "$tmp/rust" && cargo deny check licenses) > "$tmp/rust.log" 2>&1; then
    echo "FAILED: a planted GPL crate was accepted"; exit 1
fi
grep -q 'GPL-3.0-only' "$tmp/rust.log" || { cat "$tmp/rust.log"; exit 1; }
echo "Rust: planted GPL crate rejected"

cd "$root/android"
./gradlew -q checkLicences
cat > "$tmp/planted.gradle" <<'G'
allprojects { afterEvaluate { if (it.name == "app") it.dependencies.add("implementation", "com.mysql:mysql-connector-j:9.1.0") } }
G
if ./gradlew -q --no-configuration-cache -I "$(cygpath -m "$tmp/planted.gradle" 2>/dev/null || echo "$tmp/planted.gradle")" checkLicences > "$tmp/gradle.log" 2>&1; then
    echo "FAILED: a planted GPL library was accepted"; exit 1
fi
grep -q 'licence not accepted: {com.mysql' "$tmp/gradle.log" || { cat "$tmp/gradle.log"; exit 1; }
echo "Android: planted GPL library rejected"
