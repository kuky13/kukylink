// Server benchmark: RAM/CPU at rest, MCP latency (server overhead with an instant fake device),
// throughput under concurrency, and RAM/CPU with many idle computers long-polling.
//   node bench/server-bench.mjs [--root DIR] [--port N] [--devices 1000] [--calls 2000] [--out file.json]
// The server always runs on a throwaway temp database.
import http from 'node:http';
import fs from 'node:fs';
import {startServer, callTool, rawPost, fakeDevice, stats, rssKB, cpuPercent, sleep, tmpDir, fmtKB, waitOnline, ROOT} from './lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const root = arg('root', ROOT), port = Number(arg('port', 18850)), nIdle = Number(arg('devices', 1000)), nCalls = Number(arg('calls', 2000));
const out = {root, when: new Date().toISOString(), node: process.version};

const srv = await startServer({port, dir: tmpDir('srv'), serverRoot: root});
try {
  await sleep(3000);
  out.idle_rss_kb = rssKB(srv.proc.pid);
  out.idle_cpu_pct = +(await cpuPercent(srv.proc.pid, 10000)).toFixed(3);
  console.log(`em repouso: RAM ${fmtKB(out.idle_rss_kb)}, CPU ${out.idle_cpu_pct}%`);

  // ---- latency: one instant fake device ----
  // Each computer may make 1200 requests a minute (a real limit of the server), so the calls are spread over 16 fake ones.
  const fds = [];
  for (let i = 0; i < 16; i++) { fds.push(fakeDevice(srv, srv.addDevice('bench-pc' + i), {answer: () => ({ok: true, output: 'ok'})})); await waitOnline(srv, 'bench-pc' + i); }
  let rr = 0; const nextDev = () => 'bench-pc' + (rr++ % 16);
  for (let i = 0; i < 300; i++) await callTool(srv, 'file_info', {path: 'a.txt', device: nextDev()});
  const lat = [], list = [];
  for (let i = 0; i < nCalls; i++) {
    const t = performance.now(); const r = await callTool(srv, 'file_info', {path: 'a.txt', device: nextDev()}); lat.push(performance.now() - t);
    if (!r.ok) throw new Error('chamada falhou: ' + r.text);
  }
  for (let i = 0; i < 300; i++) {
    const t = performance.now(); await rawPost(srv.base, '/mcp/avancado', {jsonrpc: '2.0', id: i, method: 'tools/list', params: {}}, srv.apiToken); list.push(performance.now() - t);
  }
  out.tool_call_ms = stats(lat); out.tools_list_ms = stats(list);
  console.log('tools/call (ida e volta pelo computador falso):', out.tool_call_ms);
  console.log('tools/list:', out.tools_list_ms);

  // ---- throughput: 32 concurrent AIs ----
  const conc = 32, total = 3000; let done = 0;
  const t0 = performance.now(); const cpuA = (await import('./lib.mjs')).cpuTicks(srv.proc.pid);
  await Promise.all(Array.from({length: conc}, async () => { while (done < total) { done++; const r = await callTool(srv, 'file_info', {path: 'a.txt', device: nextDev()}); if (!r.ok) throw new Error(r.text); } }));
  const secs = (performance.now() - t0) / 1000, cpuB = (await import('./lib.mjs')).cpuTicks(srv.proc.pid);
  out.throughput_calls_per_s = +(total / secs).toFixed(1);
  out.cpu_ms_per_call = +((cpuB - cpuA) * 10 / total).toFixed(3);
  out.rss_after_load_kb = rssKB(srv.proc.pid);
  console.log(`vazão: ${out.throughput_calls_per_s} chamadas/s com ${conc} simultâneas; CPU do servidor ${out.cpu_ms_per_call} ms por chamada; RAM ${fmtKB(out.rss_after_load_kb)}`);
  fds.forEach(f => f.stop());

  // ---- many idle computers long-polling ----
  const ag = new http.Agent({keepAlive: true, maxSockets: Infinity});
  const devs = Array.from({length: nIdle}, (_, i) => srv.addDevice('idle-' + i));
  let polls = 0, errors = 0, stop = false;
  const pollOnce = d => new Promise(res => {
    const body = Buffer.from(JSON.stringify({wait: 25, version: 'bench', workspace: 'w', caps: {write: true, commands: false, approval: 'web', admin: 'off'}}));
    const q = http.request({host: '127.0.0.1', port, path: '/node/poll', method: 'POST', agent: ag,
      headers: {'Content-Type': 'application/json', 'Content-Length': body.length, Authorization: 'Bearer ' + d.token}}, r => { r.resume(); r.on('end', () => { polls++; res(r.statusCode); }); });
    q.on('error', () => { errors++; res(0); }); q.end(body);
  });
  for (const d of devs) (async () => { await sleep(Math.random() * 3000); while (!stop) { if ((await pollOnce(d)) !== 200) await sleep(1000); } })();
  await sleep(10000);
  const rssIdleN = rssKB(srv.proc.pid);
  const cpuIdleN = await cpuPercent(srv.proc.pid, 30000);
  out.idle_devices = {n: nIdle, rss_kb: rssIdleN, cpu_pct: +cpuIdleN.toFixed(2), polls_answered_in_40s: polls, errors};
  // latency while all of them are connected
  const fd2 = fakeDevice(srv, srv.addDevice('bench-pc-2'), {answer: () => ({ok: true, output: 'ok'})});
  await waitOnline(srv, 'bench-pc-2');
  const lat2 = [];
  for (let i = 0; i < 300; i++) { const t = performance.now(); const r = await callTool(srv, 'file_info', {path: 'a.txt', device: 'bench-pc-2'}); lat2.push(performance.now() - t); if (!r.ok) throw new Error(r.text); }
  out.idle_devices.tool_call_ms = stats(lat2);
  console.log(`${nIdle} computadores ociosos conectados: RAM ${fmtKB(rssIdleN)}, CPU ${cpuIdleN.toFixed(2)}%, erros ${errors}; latência`, out.idle_devices.tool_call_ms);
  stop = true; fd2.stop(); ag.destroy();
} finally {
  srv.stop();
}
const file = arg('out', null);
if (file) fs.writeFileSync(file, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out));
process.exit(0);
