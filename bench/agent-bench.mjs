// Agent benchmark: the same workload against each agent build, through the real server and MCP.
//   node bench/agent-bench.mjs [--port 18862] [--idle 60] [--out file.json] [--agents node,rust] [--rust PATH]
// Measures: time until online, RAM at rest, CPU at rest, peak RAM, read_file latency, grep over a synthetic tree,
// reading the end of a 200 MB file, and the install size.
import {spawn, execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {startServer, callTool, waitOnline, stats, rssKB, cpuPercent, sleep, tmpDir, fmtKB, ROOT} from './lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const port = Number(arg('port', 18862)), idleSecs = Number(arg('idle', 60));
const rustBin = arg('rust', path.join(ROOT, 'agent-rs/target/release/kukylink'));
const which = arg('agents', 'node,rust').split(',');
const hwm = pid => { try { return Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]); } catch { return null; } };
const du = p => Number(execFileSync('du', ['-sk', p]).toString().split('\t')[0]);

const srv = await startServer({port, dir: tmpDir('agsrv')});
// Synthetic shared folder: 2000 text files in 40 folders (~20 MB) and one 200 MB log.
const data = tmpDir('agdata');
for (let d = 0; d < 40; d++) {
  fs.mkdirSync(path.join(data, 'pasta' + d));
  for (let f = 0; f < 50; f++) {
    const lines = Array.from({length: 200}, (_, i) => `linha ${i} do arquivo ${d}-${f} com algum texto para buscar ${i % 97 === 0 ? 'AGULHA' : 'palha'}`);
    fs.writeFileSync(path.join(data, 'pasta' + d, `arq${f}.txt`), lines.join('\n') + '\n');
  }
}
{
  const fd = fs.openSync(path.join(data, 'grande.log'), 'w');
  const block = Array.from({length: 20000}, (_, i) => `registro ${i} ${'x'.repeat(80)}`).join('\n') + '\n';
  while (fs.fstatSync(fd).size < 200e6) fs.writeSync(fd, block);
  fs.closeSync(fd);
}
fs.writeFileSync(path.join(data, 'pequeno.txt'), 'olá\n'.repeat(250));

const results = {when: new Date().toISOString(), host: (await import('node:os')).cpus()[0].model};
for (const kind of which) {
  const dev = srv.addDevice('bench-' + kind);
  const home = tmpDir('aghome-' + kind);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({server: srv.base, token: dev.token, workspace: data, name: dev.name,
    allow_write: true, allow_commands: true, command_approval: 'always', admin: 'off'}));
  const env = {...process.env, KUKYLINK_HOME: home, KUKYLINK_NO_UPDATE: '1', KUKYLINK_NO_SERVICE: '1', NO_COLOR: '1'};
  const cmd = kind === 'node' ? [process.execPath, [path.join(ROOT, 'client-node/kukylink.mjs'), 'run']] : [rustBin, ['run']];
  const t0 = performance.now();
  const proc = spawn(cmd[0], cmd[1], {env, stdio: 'ignore'});
  const online = await waitOnline(srv, dev.name, 30000);
  const r = {startup_to_online_ms: online == null ? null : +(online).toFixed(0)};
  r.spawn_to_online_ms = +(performance.now() - t0).toFixed(0);
  await sleep(10000);
  r.idle_rss_kb = rssKB(proc.pid);
  r.idle_cpu_pct = +(await cpuPercent(proc.pid, idleSecs * 1000)).toFixed(3);
  const lat = [];
  for (let i = 0; i < 200; i++) { const t = performance.now(); const x = await callTool(srv, 'read_file', {device: dev.name, path: 'pequeno.txt'}); lat.push(performance.now() - t); if (!x.ok) throw new Error(x.text); }
  r.read_small_ms = stats(lat);
  const g = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); const x = await callTool(srv, 'grep', {device: dev.name, query: 'agulha'}); g.push(performance.now() - t); if (!x.ok || !x.text.includes('AGULHA')) throw new Error(x.text.slice(0, 200)); }
  r.grep_2000_files_ms = stats(g);
  const s = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); const x = await callTool(srv, 'search_files', {device: dev.name, pattern: '**/arq4*.txt'}); s.push(performance.now() - t); if (!x.ok) throw new Error(x.text); }
  r.search_files_ms = stats(s);
  const big = [];
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    const x = await callTool(srv, 'read_file', {device: dev.name, path: 'grande.log', offset: 2_000_000, limit: 20});
    big.push(performance.now() - t);
    if (!x.ok) { r.read_200mb_tail_error = x.text.slice(0, 200); break; }
  }
  if (big.length) r.read_200mb_tail_ms = stats(big);
  r.peak_rss_kb = hwm(proc.pid);
  r.rss_after_work_kb = rssKB(proc.pid);
  r.install_size_kb = kind === 'node' ? du(path.join(ROOT, 'client-node')) : du(rustBin);
  r.needs_runtime = kind === 'node' ? `Node.js ${process.version} (${fmtKB(fs.statSync(fs.realpathSync(process.execPath)).size / 1024)} só o executável)` : 'nenhum';
  proc.kill('SIGTERM');
  await sleep(500);
  results[kind] = r;
  console.log(kind, JSON.stringify(r));
}
srv.stop();
const out = arg('out', null);
if (out) fs.writeFileSync(out, JSON.stringify(results, null, 2));
fs.rmSync(data, {recursive: true, force: true});
process.exit(0);
