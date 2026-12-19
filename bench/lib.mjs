// Shared helpers for the Kukylink benchmarks. Everything runs against a throwaway server on a temp database:
// never the production database (DRIPPY_DB is always set here).
import {spawn, execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = t => createHash('sha256').update(t).digest('hex');
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const CLK = 100; // USER_HZ on Linux

// ---- process metrics from /proc ----
export function rssKB(pid) {
  try { return Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]); } catch { return null; }
}
// RSS of a process and all its descendants (npx/sh wrappers, children).
export function treeRssKB(pid) {
  let total = rssKB(pid) || 0;
  try {
    for (const t of fs.readdirSync(`/proc/${pid}/task`)) {
      const kids = fs.readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8').trim().split(/\s+/).filter(Boolean);
      for (const k of kids) total += treeRssKB(Number(k));
    }
  } catch {}
  return total;
}
export function cpuTicks(pid) {
  try {
    const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    return Number(f[11]) + Number(f[12]); // utime + stime (fields 14,15)
  } catch { return null; }
}
// Average CPU% of pid over ms (100% = one core).
export async function cpuPercent(pid, ms) {
  const a = cpuTicks(pid), t0 = performance.now();
  await sleep(ms);
  const b = cpuTicks(pid), dt = (performance.now() - t0) / 1000;
  return (b - a) / CLK / dt * 100;
}
export const pct = (arr, p) => { const s = [...arr].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };
export const stats = arr => ({n: arr.length, mean: +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3),
  p50: +pct(arr, 50).toFixed(3), p95: +pct(arr, 95).toFixed(3), p99: +pct(arr, 99).toFixed(3), max: +Math.max(...arr).toFixed(3)});

// ---- throwaway server ----
export async function startServer({port, dir, serverRoot = ROOT, env = {}}) {
  fs.mkdirSync(dir, {recursive: true});
  const db = path.join(dir, 'db.sqlite');
  const base = `http://127.0.0.1:${port}`;
  const ENV = {...process.env, DRIPPY_DB: db, KUKYLINK_KEY_FILE: path.join(dir, 'test.key'), DRIPPY_BASE_URL: base, PORT: String(port),
    KUKYLINK_WA_TOKEN_FILE: '/nonexistent', KUKYLINK_DC_TOKEN_FILE: '/nonexistent', DRIPPY_TOKEN_FILE: '/nonexistent',
    DRIPPY_BLOG_DIR: path.join(dir, 'blog'), KUKYLINK_ADMIN_2FA: '0', ...env};
  execFileSync(process.execPath, ['admin.mjs', 'create-admin', 'bench@test.local', 'Bench'], {cwd: serverRoot, env: ENV, stdio: 'ignore'});
  const log = fs.openSync(path.join(dir, 'srv.log'), 'a');
  const proc = spawn(process.execPath, ['server.mjs'], {cwd: serverRoot, env: ENV, stdio: ['ignore', log, log]});
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(base + '/health'); if (r.ok) break; } catch {}
    await sleep(100);
  }
  // Benchmark account: admin (Pro limits) and a very high MCP rate so the limiter does not shape the latency numbers.
  const d = new DatabaseSync(db);
  d.exec('PRAGMA busy_timeout=3000');
  const user = d.prepare("SELECT id FROM users WHERE email='bench@test.local'").get().id;
  d.prepare("INSERT INTO settings VALUES('rate_per_min','1000000') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  const apiToken = 'bench_' + randomBytes(24).toString('base64url');
  d.prepare('INSERT INTO api_tokens(id,user_id,name,token,created_at,full) VALUES(?,?,?,?,?,1)').run(randomUUID(), user, 'bench', sha(apiToken), Date.now());
  const addDevice = name => {
    const id = randomUUID(), token = 'drd_' + randomBytes(32).toString('base64url');
    d.prepare('INSERT INTO devices(id,user_id,name,os,token,created_at) VALUES(?,?,?,?,?,?)').run(id, user, name, 'bench', sha(token), Date.now());
    return {id, token, name};
  };
  return {proc, base, db, user, apiToken, addDevice, stop: () => { try { d.close(); } catch {} proc.kill('SIGTERM'); }};
}

// ---- MCP client ----
const agent = new http.Agent({keepAlive: true, maxSockets: 256});
export function rawPost(base, p, body, token, timeoutMs = 60000) {
  const u = new URL(base + p), data = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({host: u.hostname, port: u.port, path: u.pathname, method: 'POST', agent, timeout: timeoutMs,
      headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Content-Length': data.length,
        Authorization: 'Bearer ' + token}}, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString(); try { resolve({status: res.statusCode, body: t ? JSON.parse(t) : {}}); } catch { resolve({status: res.statusCode, body: t}); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}
let rpc = 1;
export async function callTool(srv, name, args, p = '/mcp/avancado') {
  const r = await rawPost(srv.base, p, {jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: {name, arguments: args}}, srv.apiToken);
  const res = r.body?.result;
  return {ok: r.status === 200 && res && !res.isError, text: res?.content?.[0]?.text ?? JSON.stringify(r.body), raw: r.body};
}
export async function waitOnline(srv, name, ms = 20000) {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    const r = await callTool(srv, 'list_devices', {});
    try { const list = JSON.parse(r.text); if (list.some?.(d => (d.nome ?? d.name) === name && d.online)) return performance.now() - t0; } catch {
      if (r.text.includes(name) && /online/i.test(r.text.split(name)[1]?.split('\n')[0] || '')) return performance.now() - t0;
    }
    await sleep(50);
  }
  return null;
}

// ---- fake device: answers every job instantly (measures the server's own overhead) ----
export function fakeDevice(srv, dev, {answer = j => ({ok: true, output: 'x'}), wait = 25} = {}) {
  let stop = false;
  const loop = async () => {
    while (!stop) {
      try {
        const r = await rawPost(srv.base, '/node/poll', {wait, version: 'bench', workspace: 'w', caps: {write: true, commands: true, approval: 'none', admin: 'off'}}, dev.token, 40000);
        const job = r.body?.job;
        if (job) rawPost(srv.base, '/node/result', {id: job.id, ...answer(job)}, dev.token).catch(() => {});
      } catch { await sleep(200); }
    }
  };
  loop();
  return {stop: () => { stop = true; }};
}

export function tmpDir(tag) { return fs.mkdtempSync(path.join(process.env.BENCH_TMP || os.tmpdir(), `kl-${tag}-`)); }
export const fmtKB = kb => kb == null ? '?' : kb > 10240 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB';
