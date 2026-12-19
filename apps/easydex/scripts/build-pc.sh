#!/usr/bin/env bash
# Builds EasyDex.exe. Run it on Windows, from Git Bash.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -W)
# The C runtime goes inside, so nothing else has to be installed. Panic messages embed
# source paths, which would carry the builder's user name.
sep=$'\x1f'
home=$(cygpath -w "$HOME")
cargo_home=$(cygpath -w "${CARGO_HOME:-$HOME/.cargo}")
src=$(cygpath -w "$root")
export CARGO_ENCODED_RUSTFLAGS="-Ctarget-feature=+crt-static$sep--remap-path-prefix=$home=/home$sep--remap-path-prefix=$src=/easydex$sep--remap-path-prefix=$cargo_home=/cargo"
cd "$root/rust"
cargo build --release --locked -p easydex-pc --target x86_64-pc-windows-msvc
exe="${CARGO_TARGET_DIR:-target}/x86_64-pc-windows-msvc/release/EasyDex.exe"
if grep -aqi "$(basename "$HOME")" "$exe"; then
    echo "FAILED: the user name is inside the program"; exit 1
fi
echo "$exe"
