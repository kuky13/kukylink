// Traffic meter and VPS monitor. Stores only aggregated metadata: bytes and request counts per day,
// user, device and IP. Never the content of what passes through.
import fs from 'node:fs';
import os from 'node:os';
import {db, now} from './db.mjs';

db.exec(`
CREATE TABLE IF NOT EXISTS traffic(
  day TEXT NOT NULL, user_id TEXT NOT NULL, device_id TEXT NOT NULL, ip TEXT NOT NULL,
  reqs INTEGER NOT NULL DEFAULT 0, bytes_in INTEGER NOT NULL DEFAULT 0, bytes_out INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day, user_id, device_id, ip));
CREATE INDEX IF NOT EXISTS traffic_user ON traffic(user_id, day);
CREATE TABLE IF NOT EXISTS netday(day TEXT PRIMARY KEY, rx INTEGER NOT NULL DEFAULT 0, tx INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

// ---------- settings ----------
const DEFAULTS = {mode: 'limited', franchise_tb: '8', user_quota_gb: '50', auto_block: '1', alert_pct: '80', rate_per_min: '600'};
export const getSetting = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? DEFAULTS[k] ?? null;
export const setSetting = (k, v) => db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
export const settings = () => Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, getSetting(k)]));
// Per-user quota in GB: an admin override for that user wins ('0' = unlimited); otherwise the plan's (plans.mjs), else the default.
let planQuota = () => null;
export const usePlanQuota = fn => { planQuota = fn; };
export const userQuotaGB = uid => { const v = getSetting('quota:' + uid); return v === null || v === '' ? (planQuota(uid) ?? Number(getSetting('user_quota_gb'))) : Number(v); };

// ---------- per-request metering ----------
const day = (t = now()) => new Date(t).toISOString().slice(0, 10);
const pending = new Map(); // key -> {day,user,device,ip,reqs,in,out}

export function meter(req, res, next) {
  // HTTP/1.1 handles one request at a time per connection, so everything the socket read and wrote since the
  // previous request ended belongs to this one (request line, headers and body included).
  const sock = req.socket, ip = req.ip || '';
  res.on('close', () => {
    const r0 = sock._klRead || 0, w0 = sock._klWritten || 0;
    sock._klRead = sock.bytesRead; sock._klWritten = sock.bytesWritten;
    const user = req.mcpUser?.id || req.device?.user_id || req.user?.id || '';
    const device = req.device?.id || '';
    const k = `${day()}|${user}|${device}|${ip}`;
    const e = pending.get(k) || {day: day(), user, device, ip, reqs: 0, in: 0, out: 0};
    e.reqs++; e.in += Math.max(sock.bytesRead - r0, 0); e.out += Math.max(sock.bytesWritten - w0, 0);
    pending.set(k, e);
  });
  next();
}

const upsert = db.prepare(`INSERT INTO traffic VALUES(?,?,?,?,?,?,?) ON CONFLICT(day,user_id,device_id,ip)
  DO UPDATE SET reqs=reqs+excluded.reqs, bytes_in=bytes_in+excluded.bytes_in, bytes_out=bytes_out+excluded.bytes_out`);
export function flush() {
  for (const e of pending.values()) upsert.run(e.day, e.user, e.device, e.ip, e.reqs, e.in, e.out);
  pending.clear();
  flushNet();
}

// ---------- quotas ----------
const monthPrefix = () => day().slice(0, 7);
const usageCache = new Map();
export function userMonthBytes(uid) {
  const c = usageCache.get(uid);
  if (c && now() - c.t < 30e3) return c.v;
  let v = db.prepare('SELECT COALESCE(SUM(bytes_in+bytes_out),0) n FROM traffic WHERE user_id=? AND day>=?').get(uid, monthPrefix() + '-01').n;
  for (const e of pending.values()) if (e.user === uid) v += e.in + e.out;
  usageCache.set(uid, {t: now(), v});
  return v;
}
// Returns a message when the user is over their monthly quota and auto-block is on.
export function quotaBlock(uid) {
  if (getSetting('auto_block') !== '1') return null;
  const q = userQuotaGB(uid);
  if (!q) return null;
  return userMonthBytes(uid) >= q * 1e9 ? `Franquia mensal de ${q} GB atingida. Ela renova no dia 1º; fale com o suporte se precisar de mais.` : null;
}
const hits = new Map(); // `${day}|${uid}` -> count of blocked or rate-limited requests
export const noteLimited = uid => { const k = `${day()}|${uid}`; hits.set(k, (hits.get(k) || 0) + 1); };

// ---------- VPS: network interface, CPU, memory, disk ----------
function defaultIface() {
  try {
    const line = fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1).find(l => l.split(/\s+/)[1] === '00000000');
    return line?.split(/\s+/)[0] || null;
  } catch { return null; }
}
const IFACE = defaultIface();
function nicCounters() {
  try {
    const l = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').find(x => x.trim().startsWith(IFACE + ':'));
    const f = l.split(':')[1].trim().split(/\s+/).map(Number);
    return {rx: f[0], tx: f[8]};
  } catch { return null; }
}
function cpuTimes() {
  try { const f = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number); return {idle: f[3] + (f[4] || 0), total: f.reduce((a, b) => a + b, 0)}; }
  catch { return null; }
}
const live = {rx_bps: 0, tx_bps: 0, cpu: 0, t: 0};
let lastNic = nicCounters(), lastCpu = cpuTimes(), lastT = now(), netPending = {rx: 0, tx: 0};
function sample() {
  const t = now(), n = nicCounters(), c = cpuTimes(), dt = (t - lastT) / 1000;
  if (n && lastNic && dt > 0) {
    const drx = n.rx >= lastNic.rx ? n.rx - lastNic.rx : n.rx, dtx = n.tx >= lastNic.tx ? n.tx - lastNic.tx : n.tx; // counter reset after reboot
    live.rx_bps = drx * 8 / dt; live.tx_bps = dtx * 8 / dt;
    netPending.rx += drx; netPending.tx += dtx;
  }
  if (c && lastCpu && c.total > lastCpu.total) live.cpu = 1 - (c.idle - lastCpu.idle) / (c.total - lastCpu.total);
  lastNic = n; lastCpu = c; lastT = t; live.t = t;
}
const netUpsert = db.prepare('INSERT INTO netday VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET rx=rx+excluded.rx, tx=tx+excluded.tx');
function flushNet() {
  if (netPending.rx || netPending.tx) netUpsert.run(day(), netPending.rx, netPending.tx);
  netPending = {rx: 0, tx: 0};
}
function memory() {
  try {
    const m = Object.fromEntries(fs.readFileSync('/proc/meminfo', 'utf8').split('\n').filter(Boolean).map(l => { const [k, v] = l.split(':'); return [k, parseInt(v) * 1024]; }));
    return {total: m.MemTotal, used: m.MemTotal - m.MemAvailable};
  } catch { return {total: os.totalmem(), used: os.totalmem() - os.freemem()}; }
}
function disk() {
  try { const s = fs.statfsSync('/'); return {total: s.blocks * s.bsize, used: (s.blocks - s.bfree) * s.bsize}; } catch { return {total: 0, used: 0}; }
}

export function startMonitor() {
  setInterval(sample, 5000).unref();
  setInterval(flush, 30_000).unref();
  for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => { try { flush(); } finally { process.exit(0); } });
}

// ---------- reports ----------
const monthStart = () => monthPrefix() + '-01';
function monthForecast(bytes) {
  const d = new Date(), days = new Date(d.getUTCFullYear(), d.getUTCMonth() + 1, 0).getDate();
  const elapsed = (d.getUTCDate() - 1) + (d.getUTCHours() * 60 + d.getUTCMinutes()) / 1440;
  return elapsed > 0.25 ? bytes / elapsed * days : null;
}

// Live numbers for the dashboard (polled every few seconds).
export function liveStats() {
  flushNet();
  const vps = db.prepare('SELECT COALESCE(SUM(rx),0) rx, COALESCE(SUM(tx),0) tx, MIN(day) since FROM netday WHERE day>=?').get(monthStart());
  const app = db.prepare('SELECT COALESCE(SUM(bytes_in),0) i, COALESCE(SUM(bytes_out),0) o FROM traffic WHERE day>=?').get(monthStart());
  for (const e of pending.values()) { app.i += e.in; app.o += e.out; }
  const mem = memory(), dk = disk();
  return {rx_bps: live.rx_bps, tx_bps: live.tx_bps, cpu: live.cpu, load: os.loadavg()[0], cores: os.cpus().length,
    mem_used: mem.used, mem_total: mem.total, disk_used: dk.used, disk_total: dk.total,
    vps_month: vps.rx + vps.tx, vps_since: vps.since, app_month: app.i + app.o, iface: IFACE};
}

export function report(periodDays = 7) {
  flush();
  const from = day(now() - (periodDays - 1) * 864e5), m0 = monthStart();
  const days = [];
  for (let i = periodDays - 1; i >= 0; i--) days.push(day(now() - i * 864e5));
  const byDay = Object.fromEntries(days.map(d => [d, {day: d, in: 0, out: 0, rx: 0, tx: 0}]));
  for (const r of db.prepare('SELECT day, SUM(bytes_in) i, SUM(bytes_out) o FROM traffic WHERE day>=? GROUP BY day').all(from)) if (byDay[r.day]) Object.assign(byDay[r.day], {in: r.i, out: r.o});
  for (const r of db.prepare('SELECT day, rx, tx FROM netday WHERE day>=?').all(from)) if (byDay[r.day]) Object.assign(byDay[r.day], {rx: r.rx, tx: r.tx});
  const users = db.prepare(`SELECT u.id, u.email, u.name, u.disabled, COALESCE(SUM(t.bytes_in+t.bytes_out),0) bytes, COALESCE(SUM(t.reqs),0) reqs
    FROM users u LEFT JOIN traffic t ON t.user_id=u.id AND t.day>=? GROUP BY u.id ORDER BY bytes DESC`).all(m0)
    .map(u => ({...u, quota_gb: userQuotaGB(u.id), custom: getSetting('quota:' + u.id) ?? '', limited_today: hits.get(`${day()}|${u.id}`) || 0}));
  const devices = db.prepare(`SELECT d.id, d.name, u.email, COALESCE(SUM(t.bytes_in+t.bytes_out),0) bytes, COALESCE(SUM(t.reqs),0) reqs
    FROM devices d JOIN users u ON u.id=d.user_id LEFT JOIN traffic t ON t.device_id=d.id AND t.day>=? GROUP BY d.id ORDER BY bytes DESC`).all(m0);
  const ips = db.prepare(`SELECT t.ip, GROUP_CONCAT(DISTINCT u.email) emails, SUM(t.bytes_in+t.bytes_out) bytes, SUM(t.reqs) reqs
    FROM traffic t LEFT JOIN users u ON u.id=t.user_id WHERE t.day>=? GROUP BY t.ip ORDER BY bytes DESC LIMIT 25`).all(m0);
  const months = db.prepare(`SELECT substr(day,1,7) month, SUM(rx+tx) vps FROM netday GROUP BY month ORDER BY month DESC LIMIT 12`).all()
    .map(m => ({...m, app: db.prepare('SELECT COALESCE(SUM(bytes_in+bytes_out),0) n FROM traffic WHERE day LIKE ?').get(m.month + '%').n}));
  const L = liveStats(), s = settings(), alertPct = Number(s.alert_pct) / 100, franchise = Number(s.franchise_tb) * 1e12;
  const forecast = monthForecast(L.vps_month);
  const alerts = [];
  if (s.mode === 'limited') {
    if (L.vps_month >= franchise * alertPct) alerts.push({level: 'serious', text: `A VPS já usou ${pct(L.vps_month / franchise)} da franquia mensal.`});
    else if (forecast && forecast > franchise) alerts.push({level: 'warning', text: `No ritmo atual, a VPS fecha o mês com ${fmtBytes(forecast)}, acima da franquia de ${s.franchise_tb} TB.`});
  }
  for (const u of users) {
    if (u.quota_gb && u.bytes >= u.quota_gb * 1e9) alerts.push({level: 'critical', text: `${u.email} atingiu a franquia de ${u.quota_gb} GB${s.auto_block === '1' ? ' e está bloqueado até o fim do mês' : ''}.`});
    else if (u.quota_gb && u.bytes >= u.quota_gb * 1e9 * alertPct) alerts.push({level: 'warning', text: `${u.email} já usou ${pct(u.bytes / (u.quota_gb * 1e9))} da franquia de ${u.quota_gb} GB.`});
    if (u.limited_today >= 50) alerts.push({level: 'warning', text: `${u.email} teve ${u.limited_today} pedidos barrados hoje por limite de velocidade ou franquia.`});
  }
  return {days: Object.values(byDay), users, devices, ips, months, live: L, settings: s, forecast, alerts, period: periodDays};
}

export function csv(periodDays) {
  flush();
  const rows = db.prepare(`SELECT t.day, COALESCE(u.email,'') email, COALESCE(d.name,'') device, t.ip, t.reqs, t.bytes_in, t.bytes_out
    FROM traffic t LEFT JOIN users u ON u.id=t.user_id LEFT JOIN devices d ON d.id=t.device_id WHERE t.day>=? ORDER BY t.day, email`).all(day(now() - (periodDays - 1) * 864e5));
  const q = v => /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v);
  return ['dia,usuario,computador,ip,pedidos,bytes_recebidos,bytes_enviados', ...rows.map(r => [r.day, r.email, r.device, r.ip, r.reqs, r.bytes_in, r.bytes_out].map(q).join(','))].join('\n') + '\n';
}

export function cleanupTraffic() {
  const cut = day(now() - 30 * 864e5); // IPs are kept 30 days only, then merged into an IP-less row
  db.prepare(`INSERT INTO traffic SELECT day, user_id, device_id, '', SUM(reqs), SUM(bytes_in), SUM(bytes_out) FROM traffic
    WHERE day<? AND ip<>'' GROUP BY day, user_id, device_id
    ON CONFLICT(day,user_id,device_id,ip) DO UPDATE SET reqs=reqs+excluded.reqs, bytes_in=bytes_in+excluded.bytes_in, bytes_out=bytes_out+excluded.bytes_out`).run(cut);
  db.prepare("DELETE FROM traffic WHERE day<? AND ip<>''").run(cut);
  db.prepare('DELETE FROM traffic WHERE day<?').run(day(now() - 400 * 864e5));
}

export const pct = x => `${(x * 100).toFixed(x < 0.1 ? 1 : 0).replace('.', ',')}%`;
export function fmtBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; n = Number(n) || 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${n.toFixed(n < 10 && i ? 2 : n < 100 && i ? 1 : 0).replace('.', ',')} ${u[i]}`;
}
export const fmtBps = b => b >= 1e6 ? `${(b / 1e6).toFixed(1).replace('.', ',')} Mbps` : `${Math.round(b / 1e3)} kbps`;
