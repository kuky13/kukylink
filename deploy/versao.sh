#!/bin/bash
# Sets the version everywhere: deploy/versao.sh 3.2.0   (no argument: shows the current one)
set -e
cd "$(dirname "$0")/.."
cur=$(node -p "require('./package.json').version")
[ -z "$1" ] && { echo "app $cur · agente $(node -p "require('./client-node/package.json').version")"; exit 0; }
v="$1"; [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "versão inválida: $v (use X.Y.Z)"; exit 1; }
python3 - "$v" <<'PY'
import json, re, sys
v = sys.argv[1]
for p in ['package.json', 'client-node/package.json', 'claude-marketplace/plugins/kukylink/.claude-plugin/plugin.json', 'deploy/openai-plugin/plugin.json']:
    s = open(p).read(); s = re.sub(r'("version"\s*:\s*")[^"]+(")', lambda m: m.group(1) + v + m.group(2), s, count=1); open(p, 'w').write(s)
for p in ['.claude-plugin/marketplace.json', 'claude-marketplace/.claude-plugin/marketplace.json']:
    s = open(p).read(); s = re.sub(r'("version"\s*:\s*")[^"]+(")', lambda m: m.group(1) + v + m.group(2), s); open(p, 'w').write(s)
p = 'agent-rs/Cargo.toml'; s = open(p).read(); s, n = re.subn(r'(?m)^version = "[\d.]+"', f'version = "{v}"', s, count=1); assert n == 1; open(p, 'w').write(s)
p = 'client-node/kukylink.mjs'; s = open(p).read()
s, n = re.subn(r"const VERSION = '[\d.]+';", f"const VERSION = '{v}';", s, count=1); assert n == 1; open(p, 'w').write(s)
PY
npm install --package-lock-only --silent >/dev/null 2>&1 || true
echo "versão $cur -> $v (app, agente, plugins). Depois: commit, push; o servidor se atualiza pelo GitHub."
