#!/bin/bash
# Volta para a v1. Run: sudo bash /home/kuky/drippy-mcp-v2/deploy/rollback.sh
rm -f /etc/systemd/system/drippy-mcp.service.d/v2.conf
systemctl daemon-reload && systemctl restart drippy-mcp
cp /etc/caddy/Caddyfile.pre-drippy-v2.20261208-080341 /etc/caddy/Caddyfile && systemctl reload caddy
echo "v1 restaurada"
