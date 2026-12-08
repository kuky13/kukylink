#!/bin/bash
# Drippy v2 deploy + dns.kuky.solutions/install page. Run: sudo bash /home/kuky/drippy-mcp-v2/deploy/deploy-v2.sh
set -euo pipefail
SRC=/home/kuky/drippy-mcp-v2
DST=/opt/drippy-mcp-v2
TS=$(date +%Y%m%d-%H%M%S)

echo "== 1. Página do DNS (dns.kuky.solutions/install)"
bash /home/kuky/adguard-setup/install-site.sh

echo "== 2. Copiando Drippy v2 para $DST"
mkdir -p $DST
rsync -a --delete --exclude .git --exclude test $SRC/ $DST/
chown -R kuky:kuky $DST

echo "== 3. Serviço drippy-mcp -> v2"
mkdir -p /etc/systemd/system/drippy-mcp.service.d
cat > /etc/systemd/system/drippy-mcp.service.d/v2.conf <<UNIT
[Service]
WorkingDirectory=$DST
ExecStart=
ExecStart=/usr/bin/node $DST/server.mjs
Environment=DRIPPY_DB=/var/lib/drippy-mcp/v2.sqlite
Environment=DRIPPY_BASE_URL=https://mcp.kuky.solutions
Environment=DRIPPY_SIGNUP=invite
Environment=NODE_NO_WARNINGS=1
UNIT
systemctl daemon-reload
systemctl restart drippy-mcp
sleep 2
curl -fsS http://127.0.0.1:18771/health && echo

echo "== 4. Caddy: mcp.kuky.solutions -> app v2 (OAuth no lugar do código piloto)"
cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.pre-drippy-v2.$TS
python3 $SRC/deploy/caddy_mcp.py /etc/caddy/Caddyfile
( set -a; . /etc/caddy/drippy-pilot.env; set +a; caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | tail -1 )
systemctl reload caddy

echo "== 5. Limpando serviços de backup antigos que falharam"
systemctl reset-failed 'drippy-openbot-backup*' 2>/dev/null || true

cat > $SRC/deploy/rollback.sh <<RB
#!/bin/bash
# Volta para a v1. Run: sudo bash $SRC/deploy/rollback.sh
rm -f /etc/systemd/system/drippy-mcp.service.d/v2.conf
systemctl daemon-reload && systemctl restart drippy-mcp
cp /etc/caddy/Caddyfile.pre-drippy-v2.$TS /etc/caddy/Caddyfile && systemctl reload caddy
echo "v1 restaurada"
RB
echo "== PRONTO: https://mcp.kuky.solutions  (para desfazer: sudo bash $SRC/deploy/rollback.sh)"
