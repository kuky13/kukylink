#!/bin/bash
# Creates the reviewer account + demo computer once, then (re)installs the demo service. Run with sudo.
set -e
CREDS=/home/kuky/.config/drippy-mcp/kukylink-demo.json
install -d -o kuky -g kuky -m 700 /var/lib/kukylink-demo /var/lib/kukylink-demo/home /var/lib/kukylink-demo/pasta
if [ ! -s "$CREDS" ]; then
  cd /opt/drippy-mcp-v2
  runuser -u kuky -- env DRIPPY_DB=/var/lib/drippy-mcp/v2.sqlite node admin.mjs create-demo review@kuky.solutions "OpenAI Review" "Demo-Laptop" > "$CREDS"
  chown kuky:kuky "$CREDS"; chmod 600 "$CREDS"
fi
python3 - "$CREDS" <<'PY'
import json, sys, os
c = json.load(open(sys.argv[1]))
conf = {"server": "https://mcp.kuky.solutions", "token": c["device_token"], "workspace": "/var/lib/kukylink-demo/pasta",
        "allow_write": True, "allow_commands": False, "admin": "off", "name": c["device"]}
p = "/var/lib/kukylink-demo/home/config.json"
open(p, "w").write(json.dumps(conf, indent=2)); os.chmod(p, 0o600); os.chown(p, 1000, 1000)
PY
install -m 644 /opt/drippy-mcp-v2/deploy/kukylink-demo.service /etc/systemd/system/kukylink-demo.service
systemctl daemon-reload
systemctl enable --now kukylink-demo.service
systemctl restart kukylink-demo.service
