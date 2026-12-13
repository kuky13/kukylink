#!/bin/bash
# Atualiza o servidor a partir do GitHub (kuky13/kukylink, branch main).
# Roda sozinho pelo kukylink-update.timer a cada 5 minutos; na mão: sudo bash deploy/atualizar-servidor.sh [--forcar]
# Só troca a versão no ar se a nova passar num teste rápido; se o servidor não subir, volta a anterior.
set -euo pipefail
REPO=https://github.com/kuky13/kukylink.git
SRC=/opt/kukylink-src APP=/opt/drippy-mcp-v2 PREV=/opt/drippy-mcp-v2.prev RUNAS=kuky TESTPORT=18799
as() { sudo -u "$RUNAS" -H "$@"; }
health() { for _ in $(seq 30); do sleep 1; curl -fs "127.0.0.1:$1/health" >/dev/null && return 0; done; return 1; }

[ -d "$SRC/.git" ] || { install -d -o "$RUNAS" -g "$RUNAS" "$SRC"; as git clone -q "$REPO" "$SRC"; }
cd "$SRC"
as git fetch -q origin main
new=$(as git rev-parse origin/main)
cur=$(cat "$APP/.commit" 2>/dev/null || echo nenhum)
[ "$new" = "$cur" ] && [ "${1:-}" != "--forcar" ] && exit 0
echo "kukylink: atualizando ${cur:0:7} -> ${new:0:7}"
as git reset -q --hard "$new"
as npm ci --omit=dev --no-audit --no-fund --silent
(cd whatsapp && as npm ci --omit=dev --no-audit --no-fund --silent)
(cd discord && as npm ci --omit=dev --no-audit --no-fund --silent)
as bash deploy/build-agent.sh >/dev/null
as bash deploy/build-marketplace.sh >/dev/null

# teste rápido: a versão nova precisa subir com um banco vazio antes de ir para o ar
tmp=$(mktemp -d); chown "$RUNAS" "$tmp"
as env DRIPPY_DB="$tmp/t.sqlite" KUKYLINK_KEY_FILE="$tmp/t.key" KUKYLINK_WA_TOKEN_FILE=/nonexistent KUKYLINK_DC_TOKEN_FILE=/nonexistent \
  PORT=$TESTPORT DRIPPY_BASE_URL=http://127.0.0.1:$TESTPORT timeout 45 node server.mjs >"$tmp/log" 2>&1 &
if ! health $TESTPORT; then echo "kukylink: a versão nova não subiu no teste; nada foi trocado"; cat "$tmp/log"; rm -rf "$tmp"; exit 1; fi
home=$(curl -fs "127.0.0.1:$TESTPORT/" || true)
[[ "$home" == *kukylink* || "$home" == *"kuky<em>link"* ]] || { echo "kukylink: página inicial falhou no teste"; rm -rf "$tmp"; exit 1; }
kill %1 2>/dev/null || true; wait 2>/dev/null || true; rm -rf "$tmp"

wa_changed=0; diff -rq --exclude node_modules "$SRC/whatsapp" "$APP/whatsapp" >/dev/null 2>&1 || wa_changed=1
dc_changed=0; diff -rq --exclude node_modules "$SRC/discord" "$APP/discord" >/dev/null 2>&1 || dc_changed=1
rsync -a --delete "$APP/" "$PREV/"
rsync -a --delete --exclude .git --exclude test "$SRC/" "$APP/"
echo "$new" > "$APP/.commit"
chown -R "$RUNAS:$RUNAS" "$APP"
# Approximate city of IPs (connected devices): local GeoLite2 City copy, readable by the service; refreshed when CrowdSec updates it.
GEO_SRC=/var/lib/crowdsec/data/GeoLite2-City.mmdb GEO=/var/lib/kukylink-geo/city.mmdb
if [ -f "$GEO_SRC" ] && [ "$GEO_SRC" -nt "$GEO" ]; then install -d -m 755 /var/lib/kukylink-geo; install -m 644 "$GEO_SRC" "$GEO"; fi
systemctl restart drippy-mcp
[ $wa_changed = 1 ] && systemctl restart kukylink-whatsapp || true
# Discord bot: installed on the first update that brings it, restarted when its code changes
if ! cmp -s "$APP/deploy/kukylink-discord.service" /etc/systemd/system/kukylink-discord.service; then
  install -m 644 "$APP/deploy/kukylink-discord.service" /etc/systemd/system/; install -d -o "$RUNAS" -g "$RUNAS" -m 700 /var/lib/kukylink-dc
  systemctl daemon-reload; systemctl enable -q kukylink-discord; dc_changed=1
fi
[ $dc_changed = 1 ] && systemctl restart kukylink-discord || true
# Drippy's brain (AI) and the drippybot command: installed on the first update that brings them
dr_changed=0; diff -rq "$PREV/drippy" "$APP/drippy" >/dev/null 2>&1 || dr_changed=1
if ! cmp -s "$APP/deploy/drippybot.service" /etc/systemd/system/drippybot.service; then
  install -m 644 "$APP/deploy/drippybot.service" /etc/systemd/system/; install -d -o "$RUNAS" -g "$RUNAS" -m 700 /var/lib/drippybot
  systemctl daemon-reload; systemctl enable -q drippybot; dr_changed=1
fi
ln -sf "$APP/drippy/cli.mjs" /usr/local/bin/drippybot
[ $dr_changed = 1 ] && systemctl restart drippybot || true
if ! health 18771; then
  echo "kukylink: servidor não subiu; voltando a versão anterior"
  rsync -a --delete "$PREV/" "$APP/"; systemctl restart drippy-mcp
  [ $wa_changed = 1 ] && systemctl restart kukylink-whatsapp || true
  exit 1
fi
systemctl try-restart kukylink-demo || true  # the demo computer runs the agent file from this folder
echo "kukylink: no ar $(curl -fs 127.0.0.1:18771/health)"
