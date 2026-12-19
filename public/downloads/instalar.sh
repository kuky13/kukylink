#!/bin/sh
# Kukylink: instala o app nativo (sem Node.js) no Linux e no macOS.
#   curl -fsSL __BASE__/instalar.sh | sh
#   curl -fsSL __BASE__/instalar.sh | sh -s -- --pasta ~/Documentos
set -eu
BASE="__BASE__"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64|Linux-amd64) T=x86_64-unknown-linux-musl ;;
  Linux-aarch64|Linux-arm64) T=aarch64-unknown-linux-musl ;;
  Darwin-arm64) T=aarch64-apple-darwin ;;
  Darwin-x86_64) T=x86_64-apple-darwin ;;
  *) echo "Este sistema ($(uname -s) $(uname -m)) ainda não tem o app nativo. Use: npx -y --allow-remote=all $BASE/kukylink.tgz"; exit 1 ;;
esac
if [ -n "${PREFIX:-}" ] && [ -d "${PREFIX}/etc" ] && [ -n "${TERMUX_VERSION:-}" ]; then
  echo "No Termux use: npx -y --allow-remote=all $BASE/kukylink.tgz"; exit 1
fi
F="kukylink-$T"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
echo "Baixando o Kukylink para $T..."
curl -fsSL "$BASE/kukylink/rs/manifest.json" -o "$TMP/manifest.json"
SHA=$(tr -d '\n ' < "$TMP/manifest.json" | sed -n "s/.*\"$T\":{[^}]*\"sha256\":\"\([0-9a-f]\{64\}\)\".*/\1/p")
[ -n "$SHA" ] || { echo "Versão para $T não encontrada no servidor."; exit 1; }
curl -fSL --progress-bar "$BASE/kukylink/rs/$F" -o "$TMP/kukylink"
if command -v sha256sum >/dev/null 2>&1; then GOT=$(sha256sum "$TMP/kukylink" | cut -d' ' -f1); else GOT=$(shasum -a 256 "$TMP/kukylink" | cut -d' ' -f1); fi
[ "$GOT" = "$SHA" ] || { echo "O arquivo baixado não confere (SHA-256). Nada foi instalado."; exit 1; }
chmod +x "$TMP/kukylink"
[ "$(uname -s)" = Darwin ] && xattr -d com.apple.quarantine "$TMP/kukylink" 2>/dev/null || true
"$TMP/kukylink" instalar --servidor "$BASE" "$@"
