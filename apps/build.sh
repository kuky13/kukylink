#!/usr/bin/env bash
# Builds every Kukylink app artifact into dist/apps/ (gitignored) with low priority and a memory cap.
#   bash apps/build.sh [linux] [windows] [android] [tests]     (no argument = all)
# Toolchains (user space): Rust in ~/.cargo, zig 0.13 in ~/.local/opt, JDK 17 and Gradle 8.11.1 in ~/.local/opt,
# Android SDK + NDK 27 in ~/android-sdk. Release signing for the APK reads KL_KEYSTORE and KL_KEYSTORE_PASS_FILE.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APPS="$ROOT/apps"
DIST="$ROOT/dist/apps"
VER="$(grep -m1 '^version' "$APPS/Cargo.toml" | cut -d'"' -f2)"
export PATH="$HOME/.cargo/bin:$HOME/.local/opt/zig-linux-x86_64-0.13.0:$HOME/.local/opt/win-tools/usr/bin:$PATH"  # win-tools: mingw windres for the icon
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/kl-apps-target}" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" CARGO_PROFILE_RELEASE_LTO=false
export JAVA_HOME="${JAVA_HOME:-$HOME/.local/opt/jdk-17.0.21.1+2}" ANDROID_HOME="${ANDROID_HOME:-$HOME/android-sdk}" GRADLE_USER_HOME="${GRADLE_USER_HOME:-$HOME/.cache/kl-gradle}"
export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"
# No fontconfig -dev package on the build server: a tiny pkg-config stand-in links the system libfontconfig.so.1.
[ -x "$HOME/.local/opt/fakepc/bin/pkg-config" ] && export PKG_CONFIG="$HOME/.local/opt/fakepc/bin/pkg-config"
LOW=(systemd-run --user --scope -q -p MemoryMax=3G -p MemorySwapMax=1G nice -n 19)
STEPS=("$@")
has() { [ ${#STEPS[@]} -eq 0 ] || [[ " ${STEPS[*]} " == *" $1 "* ]]; }
mkdir -p "$DIST"
cd "$APPS"

if has tests; then
  "${LOW[@]}" cargo test --release -p kl-core
fi

if has linux; then
  "${LOW[@]}" cargo build --release -p kl-desktop
  install -m 755 "$CARGO_TARGET_DIR/release/kukylink-app" "$DIST/kukylink-linux-x86_64-$VER"
fi

if has windows; then
  # EasyDex for Windows goes inside the app.
  (cd "$APPS/easydex/rust" && CARGO_TARGET_DIR="$CARGO_TARGET_DIR/easydex-win" "${LOW[@]}" cargo zigbuild --release --locked --target x86_64-pc-windows-gnu -p easydex-pc)
  export KL_EASYDEX="$CARGO_TARGET_DIR/easydex-win/x86_64-pc-windows-gnu/release/EasyDex.exe"
  "${LOW[@]}" cargo zigbuild --release --target x86_64-pc-windows-gnu -p kl-desktop
  APP_EXE="$CARGO_TARGET_DIR/x86_64-pc-windows-gnu/release/kukylink-app.exe"
  KL_PAYLOAD="$APP_EXE" "${LOW[@]}" cargo zigbuild --release --target x86_64-pc-windows-gnu -p kl-installer
  cp "$CARGO_TARGET_DIR/x86_64-pc-windows-gnu/release/kukylink-setup.exe" "$DIST/kukylink-setup-$VER.exe"
  tmp="$(mktemp -d)"; mkdir "$tmp/Kukylink"
  cp "$APP_EXE" "$tmp/Kukylink/kukylink.exe"
  # Créditos e licenças vão junto (Slint sob GPLv3, scrcpy-server Apache-2.0, open-skydive e demais MIT).
  mkdir "$tmp/Kukylink/licencas" && cp "$APPS/licencas/"*.txt "$APPS/CREDITOS.md" "$APPS/TERCEIROS.md" "$tmp/Kukylink/licencas/"
  printf 'Kukylink %s (portátil)\r\n\r\nAbra kukylink.exe. Nada é instalado; as configurações ficam em %%APPDATA%%\\Kukylink.\r\nCréditos e licenças: pasta licencas e https://mcp.kuky.solutions/apps#creditos\r\nCódigo-fonte: https://github.com/kuky13/kukylink\r\n' "$VER" > "$tmp/Kukylink/LEIA-ME.txt"
  (cd "$tmp" && rm -f "$DIST/kukylink-windows-portatil-$VER.zip" && python3 -c "import shutil,sys; shutil.make_archive(sys.argv[1], 'zip', '.', 'Kukylink')" "$DIST/kukylink-windows-portatil-$VER")
  rm -r "$tmp"
fi

if has android; then
  "${LOW[@]}" cargo ndk -t arm64-v8a -t armeabi-v7a -t x86_64 -P 26 -o "$APPS/android/app/src/main/jniLibs" build --release -p kl-ffi
  # EasyDex (DeX desktop on Galaxy phones): 64-bit ARM only, its own Rust workspace.
  (cd "$APPS/easydex/rust" && CARGO_TARGET_DIR="$CARGO_TARGET_DIR/easydex" CARGO_PROFILE_RELEASE_LTO=fat "${LOW[@]}" cargo ndk -t arm64-v8a -P 30 -o "$APPS/android/app/src/main/jniLibs" build --release --locked -p easydex-ffi)
  (cd "$APPS/android" && "${LOW[@]}" "$HOME/.local/opt/gradle-8.11.1/bin/gradle" --no-daemon -q :app:assembleRelease)
  cp "$APPS/android/app/build/outputs/apk/release/app-release.apk" "$DIST/kukylink-android-$VER.apk"
fi

cd "$DIST" && sha256sum kukylink-* | tee SHA256SUMS.txt
