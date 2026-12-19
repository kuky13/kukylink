# Building

Versions used for releases:

| Tool | Version |
|---|---|
| JDK | 21 |
| Android platform / build-tools | 37.0 / 37.0.0 |
| NDK | r30 (30.0.16248370) |
| Rust | set by `rust/rust-toolchain.toml` |
| cargo-ndk | any recent version (`cargo install --locked cargo-ndk`) |
| Gradle | set by the wrapper |

```sh
export ANDROID_HOME=/path/to/sdk
export ANDROID_NDK_HOME=/path/to/ndk
cd android
./gradlew assembleRelease
```

Gradle builds the Rust library too. Without a signing key the result is
`app/build/outputs/apk/release/app-release-unsigned.apk`.

## Signing

The key never enters the repository. Create it once:

```sh
keytool -genkeypair -keystore easydex.p12 -storetype PKCS12 -alias easydex \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=EasyDex"
```

Beside it, write `signing.properties` with `storeFile`, `storePassword`, `keyAlias` and
`keyPassword`, and point `EASYDEX_SIGNING` at that file when building.

Back up both files. Android only accepts an update signed by the same key: lose it and
everyone has to uninstall and pair again.

## Reproducing a release

Build paths are removed from the Rust library, and the APK carries no commit or build
date. Two unsigned builds in different folders, with the same versions, give the same file. Checked on Windows on 2026-12-15:

```sh
sha256sum app/build/outputs/apk/release/app-release-unsigned.apk
```
