// Device presence and job routing. Devices long-poll /node/poll; tools enqueue jobs here.
import {db, now, randomUUID, audit} from './db.mjs';
import {agentVersion} from './version.mjs';

// Every poll reply carries the newest agent version: agents update themselves as soon as a new one is deployed.
const reply = (res, o) => res.json({...o, latest: agentVersion()});

const ONLINE_MS = 40_000;
const state = new Map();   // deviceId -> {seen, caps, workspace, waiter:{res,timer}|null, queue:[jobId]}
const jobs = new Map();    // jobId -> job
const approvals = new Map(); // jobId -> {id, userId, device, command, cwd, created} awaiting owner's OK in the dashboard

const st = id => { let s = state.get(id); if (!s) state.set(id, s = {seen: 0, caps: {}, workspace: null, waiter: null, queue: []}); return s; };

export function presence(id) {
  const s = state.get(id);
  return {online: !!s && (s.waiter !== null || now() - s.seen < ONLINE_MS), caps: s?.caps || {}, workspace: s?.workspace || null};
}

function deliver(deviceId) {
  const s = st(deviceId);
  if (!s.waiter) return;
  while (s.queue.length) {
    const j = jobs.get(s.queue.shift());
    if (!j || j.delivered) continue;
    j.delivered = true;
    const {res, timer} = s.waiter; clearTimeout(timer); s.waiter = null;
    reply(res, {job: {id: j.id, action: j.action, args: j.args, deadline: j.deadline}});
    return;
  }
}

// Called by /node/poll. body: {wait?:seconds, caps?, workspace?, version?}
export function poll(device, body, res) {
  const s = st(device.id);
  s.seen = now();
  if (body && typeof body === 'object') {
    if (body.caps && typeof body.caps === 'object') s.caps = {write: !!body.caps.write, commands: !!body.caps.commands, approval: body.caps.approval === 'web' ? 'web' : 'local'};
    if (typeof body.workspace === 'string') s.workspace = body.workspace.slice(0, 120);
    const agent = typeof body.version === 'string' ? body.version.slice(0, 40) : null;
    db.prepare('UPDATE devices SET last_seen=?, agent=COALESCE(?,agent) WHERE id=?').run(now(), agent, device.id);
  }
  if (s.waiter) { clearTimeout(s.waiter.timer); reply(s.waiter.res, {job: null}); s.waiter = null; }
  const wait = Math.min(Math.max(Number(body?.wait) || 0, 0), 25);
  const timer = setTimeout(() => { if (s.waiter?.res === res) { s.waiter = null; s.seen = now(); reply(res, {job: null}); } }, wait * 1000);
  s.waiter = {res, timer};
  res.on('close', () => { if (s.waiter?.res === res) { clearTimeout(timer); s.waiter = null; s.seen = now(); } });
  deliver(device.id);
}

export function result(device, body) {
  const j = jobs.get(body?.id);
  if (!j || j.device !== device.id || !j.delivered) return false;
  j.finish(body);
  return true;
}

// Sends one action to a device and resolves with the agent's reply {ok, output, kind?, mime?}.
export function dispatch(user, deviceId, action, args, {timeout = 30_000, need} = {}) {
  const d = db.prepare('SELECT id, name, legacy FROM devices WHERE id=? AND user_id=?').get(deviceId, user.id);
  if (!d) return Promise.resolve({ok: false, output: 'Dispositivo não encontrado nesta conta.'});
  const p = presence(d.id);
  if (!p.online) return Promise.resolve({ok: false, output: `O computador "${d.name}" está offline. Verifique se o Kukylink está rodando nele.`});
  if (need && !p.caps[need]) {
    const what = need === 'write' ? 'editar arquivos' : 'executar comandos';
    return Promise.resolve({ok: false, output: `O computador "${d.name}" não permite ${what}. O dono pode ativar no computador com o comando: npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz ${need === 'write' ? 'edicao' : 'comandos'} on`});
  }
  const s = st(d.id);
  if (s.queue.length >= 10) return Promise.resolve({ok: false, output: 'Computador ocupado; tente de novo em instantes.'});
  const id = randomUUID();
  return new Promise(resolve => {
    const finish = r => {
      clearTimeout(timer); jobs.delete(id); approvals.delete(id);
      const ok = r.ok === true;
      const output = typeof r.output === 'string' ? r.output : '';
      audit(user.id, d.id, action, args?.path || args?.command || args?.query || args?.pattern || '', ok ? 'ok' : 'erro');
      resolve({ok, output, kind: r.kind, mime: r.mime});
    };
    const timer = setTimeout(() => finish({ok: false, output: approvals.has(id)
      ? 'Ninguém aprovou o comando a tempo no painel (mcp.kuky.solutions/painel).'
      : 'O computador não respondeu a tempo.'}), timeout);
    jobs.set(id, {id, device: d.id, action, args, deadline: now() + timeout, delivered: false, finish});
    // Agents without a screen (npx) ask the owner in the web dashboard before a command runs.
    if (need === 'commands' && p.caps.approval === 'web' && !user.full) {
      approvals.set(id, {id, userId: user.id, device: d.name, command: String(args.command || ''), cwd: String(args.cwd || '.'), created: now()});
      return;
    }
    s.queue.push(id);
    deliver(d.id);
  });
}

export const pendingApprovals = userId => [...approvals.values()].filter(a => a.userId === userId)
  .map(({id, device, command, cwd, created}) => ({id, device, command, cwd, created}));

// Owner's decision on a pending command. Returns false when it no longer exists.
export function decide(userId, id, allow) {
  const a = approvals.get(id), j = jobs.get(id);
  if (!a || a.userId !== userId || !j) return false;
  approvals.delete(id);
  if (!allow) { j.finish({ok: false, output: 'O dono do computador recusou o comando.'}); return true; }
  audit(userId, j.device, 'comando_aprovado', a.command, 'ok');
  st(j.device).queue.push(id);
  deliver(j.device);
  return true;
}
