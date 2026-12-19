# Credits

Inspired by the idea behind sam1am/localdex. This is an independent implementation written in Kotlin and Rust. It contains no localdex code and is not affiliated with or endorsed by its author or by Samsung.

- [scrcpy](https://github.com/Genymobile/scrcpy), by Genymobile and Romain Vimont, creates the display and captures it. EasyDex runs its server unmodified and speaks its protocol.
- The [Android Open Source Project](https://source.android.com) documents and implements the ADB protocols that `rust/adb` speaks.
- [Bricolage Grotesque](https://github.com/ateliertriay/bricolage), by Mathieu Triay.
- [rustls](https://github.com/rustls/rustls), [ring](https://github.com/briansmith/ring) and [curve25519-dalek](https://github.com/dalek-cryptography/curve25519-dalek) do the cryptography.
