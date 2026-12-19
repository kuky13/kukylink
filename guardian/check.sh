#!/bin/bash
# Checks every Guardian proof with AnTT (github.com/anthropics/rattle, folder antt/).
# Usage: ANTT_DIR=/path/to/rattle/antt bash guardian/check.sh [--allow-holes] [FILE]
# Build the checker once: cd $ANTT_DIR && cargo build --release -p antt
set -e
cd "$(dirname "$0")"
ANTT_DIR=${ANTT_DIR:?defina ANTT_DIR com a pasta antt do repositório rattle}
cat > antt-project.json <<J
{"name": "guardian", "mounts": {"std": "$ANTT_DIR/lib", "native": "$ANTT_DIR/lib/native"}, "native-extensions": ["nat"]}
J
exec "$ANTT_DIR/target/release/antt" check "${@:-src}"
