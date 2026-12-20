// Device presence and job routing. Devices long-poll /node/poll; tools enqueue jobs here.
import {db, now, randomUUID, audit} from './db.mjs';
import {agentVersion} from './version.mjs';

// Every poll reply carries the newest agent version: agents update themselves as soon as a new one is deployed.
const reply = (res, o) => res.json({...o, ...(res.klExtra || {}), latest: agentVersion()});

const ONLINE_MS = 40_000;
const state = new Map();   // deviceId -> {seen, caps, workspace, waiter:{res,timer}|null, queue:[jobId]}
const jobs = new Map();    // jobId -> job
const approvals = new Map(); // id -> {id, kind:'command'|'admin'|'tela', userId, device, command, cwd, created} awaiting owner's OK in the dashboard
// Admin mode: the AI may touch the whole computer (any path, commands anywhere, no per-command approval).
// The computer itself must allow it (kukylink admin on|sempre); with "on" the owner approves each session here.
export const ADMIN_MS = 30 * 60_000;
const adminSessions = new Map(); // deviceId -> {userId, until}
// Screen control (sessão de tela): the AI sees and, in mode 'controlar', operates the screen of this computer.
// Off unless the computer allows it (caps.tela 'ask'); every session needs the owner's OK in the dashboard, also for full-access keys.
const TELA_MS = 30 * 60_000;
export const TELA_MODES = ['off', 'ask'];
export const TELA_SESSION_MODES = ['ver', 'controlar'];
const telaSessions = new Map(); // deviceId -> {userId, until, mode}
const ADMIN_MODES = ['off', 'ask', 'always'];
// "Approve this and the next ones": for the period the owner picks (1 hour to 1 year) their AIs run commands on that computer
// without asking again. Saved in the database so it survives restarts.
export const TRUST_CHOICES = {'1h': 3600e3, '4h': 4 * 3600e3, '1d': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3, '1a': 365 * 86400e3};
export function trustStatus(deviceId) {
  const r = db.prepare('SELECT trust_until FROM devices WHERE id=?').get(deviceId);
  return r?.trust_until > now() ? r.trust_until : null;
}
const trusted = (userId, deviceId) => !!db.prepare('SELECT 1 FROM devices WHERE id=? AND trust_user=? AND trust_until>?').get(deviceId, userId, now());
export function endTrust(userId, deviceId) {
  if (!trusted(userId, deviceId)) return false;
  db.prepare('UPDATE devices SET trust_user=NULL, trust_until=NULL WHERE id=?').run(deviceId);
  audit(userId, deviceId, 'comandos_liberados_encerrado', '', 'ok');
  return true;
}

const st = id => { let s = state.get(id); if (!s) state.set(id, s = {seen: 0, caps: {}, workspace: null, waiter: null, queue: []}); return s; };

export function presence(id) {
  const s = state.get(id);
  return {online: !!s && (s.waiter !== null || now() - s.seen < ONLINE_MS), caps: s?.caps || {}, workspace: s?.workspace || null, paused: isPaused(id)};
}

// ---------- pause: the device stays paired, but no AI can reach it until the owner turns it back on ----------
export const isPaused = id => !!db.prepare('SELECT paused FROM devices WHERE id=?').get(id)?.paused;
const pausedMsg = name => `O computador "${name}" está pausado no painel. O dono pode religar em mcp.kuky.solutions/painel.`;
export function setPaused(userId, deviceId, on) {
  const d = db.prepare('SELECT id, name, paused FROM devices WHERE id=? AND user_id=?').get(deviceId, userId);
  if (!d) return null;
  if (!!d.paused === !!on) return {name: d.name, changed: false};
  db.prepare('UPDATE devices SET paused=? WHERE id=?').run(on ? 1 : 0, d.id);
  audit(userId, d.id, on ? 'computador_pausado' : 'computador_religado', '', 'ok');
  if (on) {
    // whatever was waiting for this device stops now: queued jobs, command approvals, admin requests and sessions
    for (const a of [...approvals.values()]) if (a.deviceId === d.id) { approvals.delete(a.id); if (a.done) a.done(false, pausedMsg(d.name)); }
    // delivered ones too: whatever the computer sends back after the pause never reaches the AI
    for (const j of [...jobs.values()]) if (j.device === d.id) j.finish({ok: false, output: pausedMsg(d.name)});
    const s = state.get(d.id); if (s) s.queue = [];
    adminSessions.delete(d.id);
    telaSessions.delete(d.id);
  }
  return {name: d.name, changed: true};
}
export function setPausedAll(userId, on) {
  const ids = db.prepare('SELECT id FROM devices WHERE user_id=?').all(userId).map(r => r.id);
  return ids.map(id => setPaused(userId, id, on)).filter(r => r?.changed).length;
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
// Permissions of one computer: write, commands, approval ('ask' = each command in the dashboard, 'always' = no approval), admin.
export const PERMS_DEFAULT = {write: true, commands: true, approval: 'ask', admin: 'ask'};
export const PERMS_ALL = {write: true, commands: true, approval: 'always', admin: 'always'};
export function cleanPerms(p = {}) {
  return {write: !!p.write, commands: !!p.commands, approval: p.approval === 'always' ? 'always' : 'ask', admin: ADMIN_MODES.includes(p.admin) ? p.admin : 'ask'};
}
const capsToPerms = c => cleanPerms({write: c.write, commands: c.commands, approval: c.approval === 'none' ? 'always' : 'ask', admin: c.admin});

// The website changed this computer's permissions: hand them to the agent now (it applies them and confirms on the next poll).
export function pushSettings(deviceId) {
  const s = state.get(deviceId);
  if (s?.waiter) { clearTimeout(s.waiter.timer); const {res} = s.waiter; s.waiter = null; res.klExtra = settingsFor(deviceId, 0); reply(res, {job: null}); }
}
function settingsFor(deviceId, known) {
  const row = db.prepare('SELECT settings, settings_at FROM devices WHERE id=?').get(deviceId);
  if (!row?.settings || row.settings_at <= known) return null;
  try { return {settings: cleanPerms(JSON.parse(row.settings)), settings_at: row.settings_at}; } catch { return null; }
}

export function poll(device, body, res) {
  const s = st(device.id);
  s.seen = now();
  if (body && typeof body === 'object') {
    if (body.caps && typeof body.caps === 'object') s.caps = {write: !!body.caps.write, commands: !!body.caps.commands,
      approval: ['web', 'none'].includes(body.caps.approval) ? body.caps.approval : 'local',
      admin: ADMIN_MODES.includes(body.caps.admin) ? body.caps.admin : 'off',
      tela: TELA_MODES.includes(body.caps.tela) ? body.caps.tela : 'off'};
    if (typeof body.workspace === 'string') s.workspace = body.workspace.slice(0, 120);
    // The person stopped screen control on the device (Esc twice, red square, the app's button): end the session here too.
    if (body.tela_stop === true) {
      const t = telaSessions.get(device.id);
      if (t) { telaSessions.delete(device.id); audit(t.userId, device.id, 'tela_parada_no_aparelho', '', 'ok'); }
    }
    const agent = typeof body.version === 'string' ? body.version.slice(0, 40) : null;
    // last_seen only matters when the device is offline (presence itself is in memory): write it at most once a minute,
    // or right away when the agent version or the IP changed. Each idle computer polls every 25 s.
    const ip = res.req?.ip || null, w = s.written;
    if (!w || now() - w.t > 60e3 || (agent && agent !== w.agent) || (ip && ip !== w.ip)) {
      db.prepare('UPDATE devices SET last_seen=?, agent=COALESCE(?,agent), last_ip=COALESCE(?,last_ip) WHERE id=?').run(now(), agent, ip, device.id);
      s.written = {t: now(), agent, ip};
    }
    // Changed in the terminal: the computer's own choice becomes the saved one.
    if (body.settings_dirty === true && body.caps) {
      const at = now();
      db.prepare('UPDATE devices SET settings=?, settings_at=? WHERE id=?').run(JSON.stringify(capsToPerms(s.caps)), at, device.id);
      res.klExtra = {settings_ack: at};
    } else if (typeof body.settings_at === 'number') res.klExtra = settingsFor(device.id, body.settings_at);
  }
  if (s.waiter) { clearTimeout(s.waiter.timer); reply(s.waiter.res, {job: null}); s.waiter = null; }
  if (res.klExtra) return reply(res, {job: null}); // settings first; the agent polls again right away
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
// tela: 'ver' | 'controlar' | 'parar' for screen-control actions (needs a live approved session; 'parar' is always allowed).
export function dispatch(user, deviceId, action, args, {timeout = 30_000, need, admin = false, tela = null} = {}) {
  const d = db.prepare('SELECT id, name, legacy, paused FROM devices WHERE id=? AND user_id=?').get(deviceId, user.id);
  if (!d) return Promise.resolve({ok: false, output: 'Dispositivo não encontrado nesta conta.'});
  if (d.paused) return Promise.resolve({ok: false, output: pausedMsg(d.name)});
  const p = presence(d.id);
  if (!p.online) return Promise.resolve({ok: false, output: `O computador "${d.name}" está offline. Verifique se o Kukylink está rodando nele.`});
  if (tela) {
    const why = telaBlocked(user, d, p, tela);
    if (why) return Promise.resolve({ok: false, output: why});
    admin = false; need = null;
    args = {...(args || {})}; delete args.admin;
    // the device checks the mode again: 'agir' only in a 'controlar' session
    args.modo = tela === 'parar' ? 'parar' : telaSessions.get(d.id).mode;
  } else if (admin) {
    const why = adminBlocked(user, d, p);
    if (why) return Promise.resolve({ok: false, output: why});
    args = {...args, admin: true};
  } else if (args && 'admin' in args) { args = {...args}; delete args.admin; }
  if (need && !admin && !p.caps[need]) {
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
      audit(user.id, d.id, action, null, ok ? 'ok' : 'erro');
      resolve({ok, output, kind: r.kind, mime: r.mime, extra: typeof r.extra === 'string' ? r.extra.slice(0, 50_000) : undefined});
    };
    const timer = setTimeout(() => finish({ok: false, output: approvals.has(id)
      ? 'Ninguém aprovou o comando a tempo no painel (mcp.kuky.solutions/painel).'
      : 'O computador não respondeu a tempo.'}), timeout);
    jobs.set(id, {id, device: d.id, action, args, deadline: now() + timeout, delivered: false, finish});
    // Agents without a screen (npx) ask the owner in the web dashboard before a command runs.
    if (need === 'commands' && !admin && p.caps.approval === 'web' && !user.full && !trusted(user.id, d.id)) {
      approvals.set(id, {id, kind: 'command', userId: user.id, device: d.name, deviceId: d.id, command: String(args.command || ''), cwd: String(args.cwd || '.'), created: now()});
      return;
    }
    s.queue.push(id);
    deliver(d.id);
  });
}

export const pendingApprovals = userId => [...approvals.values()].filter(a => a.userId === userId)
  .map(({id, kind, device, command, cwd, created, reason, mode}) => ({id, kind, device, command, cwd, created, reason, mode}));

// Why admin mode can't be used on this device right now (null when it can).
function adminBlocked(user, d, p) {
  const mode = p.caps.admin || 'off';
  if (mode === 'off') return `O modo admin está desligado no computador "${d.name}". O dono pode ligar nele com: npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz admin on`;
  // "always" on the computer, or the full-access key of the AI living on a paired computer: no approval.
  if (mode === 'always' || user.full) return null;
  const a = adminSessions.get(d.id);
  if (a && a.userId === user.id && a.until > now()) return null;
  return `O modo admin não está ativo em "${d.name}". Use start_admin_mode para pedir a aprovação do dono.`;
}

export function adminStatus(deviceId) {
  const a = adminSessions.get(deviceId);
  return a && a.until > now() ? a.until : null;
}

// Asks the owner (dashboard + security notice) to open an admin session. Resolves {ok, output}.
export function requestAdmin(user, deviceId, reason, {timeout = 180_000, onAsk} = {}) {
  const d = db.prepare('SELECT id, name, paused FROM devices WHERE id=? AND user_id=?').get(deviceId, user.id);
  if (!d) return Promise.resolve({ok: false, output: 'Dispositivo não encontrado nesta conta.'});
  if (d.paused) return Promise.resolve({ok: false, output: pausedMsg(d.name)});
  const p = presence(d.id);
  if (!p.online) return Promise.resolve({ok: false, output: `O computador "${d.name}" está offline.`});
  const mode = p.caps.admin || 'off';
  if (mode === 'off') return Promise.resolve({ok: false, output: adminBlocked(user, d, p)});
  const until = adminStatus(d.id);
  if (mode === 'always' || user.full) return Promise.resolve({ok: true, output: `Modo admin liberado sem aprovação em "${d.name}": pode usar admin=true direto.`});
  if (until && adminSessions.get(d.id).userId === user.id) return Promise.resolve({ok: true, output: `Modo admin já ativo em "${d.name}" até ${new Date(until).toISOString()}.`});
  const id = randomUUID();
  return new Promise(resolve => {
    const timer = setTimeout(() => { if (approvals.delete(id)) resolve({ok: false, output: 'Ninguém aprovou o modo admin a tempo no painel (mcp.kuky.solutions/painel).'}); }, timeout);
    approvals.set(id, {id, kind: 'admin', userId: user.id, device: d.name, deviceId: d.id, command: '', cwd: '', reason: String(reason || '').slice(0, 500), created: now(),
      done: (allow, why) => {
        clearTimeout(timer);
        if (!allow) return resolve({ok: false, output: why || 'O dono recusou o modo admin.'});
        const until = now() + ADMIN_MS;
        adminSessions.set(d.id, {userId: user.id, until});
        resolve({ok: true, output: `Modo admin aprovado em "${d.name}" por 30 minutos. Use admin=true nas ferramentas (caminhos absolutos valem). Chame end_admin_mode ao terminar.`});
      }});
    onAsk?.(d);
  });
}

// Why this screen action can't run on this device right now (null when it can).
function telaBlocked(user, d, p, need) {
  if ((p.caps.tela || 'off') === 'off') return `O controle de tela está desligado em "${d.name}". O dono pode ligar no app Kukylink desse aparelho (Ajustes > Controle de tela).`;
  if (need === 'parar') return null;
  const t = telaSessions.get(d.id);
  if (!t || t.userId !== user.id || t.until <= now()) return `Não há sessão de tela ativa em "${d.name}". Use start_screen_control para pedir a aprovação do dono.`;
  if (need === 'controlar' && t.mode !== 'controlar') return `A sessão de tela em "${d.name}" é só para ver. Para agir na tela, peça de novo com start_screen_control e mode=controlar.`;
  return null;
}

export function telaStatus(deviceId) {
  const t = telaSessions.get(deviceId);
  return t && t.until > now() ? {until: t.until, mode: t.mode} : null;
}

// Asks the owner (dashboard + notice) to open a screen session: 'ver' (screenshots only) or 'controlar' (also clicks and typing).
export function requestTela(user, deviceId, reason, mode, {timeout = 180_000, onAsk} = {}) {
  const d = db.prepare('SELECT id, name, paused FROM devices WHERE id=? AND user_id=?').get(deviceId, user.id);
  if (!d) return Promise.resolve({ok: false, output: 'Dispositivo não encontrado nesta conta.'});
  if (d.paused) return Promise.resolve({ok: false, output: pausedMsg(d.name)});
  if (!TELA_SESSION_MODES.includes(mode)) return Promise.resolve({ok: false, output: 'mode deve ser ver ou controlar.'});
  const p = presence(d.id);
  if (!p.online) return Promise.resolve({ok: false, output: `O computador "${d.name}" está offline.`});
  const off = telaBlocked(user, d, p, 'parar');
  if (off) return Promise.resolve({ok: false, output: off});
  const cur = telaStatus(d.id);
  if (cur && telaSessions.get(d.id).userId === user.id && (cur.mode === 'controlar' || mode === 'ver'))
    return Promise.resolve({ok: true, output: `Sessão de tela (${cur.mode}) já ativa em "${d.name}" até ${new Date(cur.until).toISOString()}.`});
  const id = randomUUID();
  return new Promise(resolve => {
    const timer = setTimeout(() => { if (approvals.delete(id)) resolve({ok: false, output: 'Ninguém aprovou o controle de tela a tempo no painel (mcp.kuky.solutions/painel).'}); }, timeout);
    approvals.set(id, {id, kind: 'tela', mode, userId: user.id, device: d.name, deviceId: d.id, command: '', cwd: '', reason: String(reason || '').slice(0, 500), created: now(),
      done: (allow, why) => {
        clearTimeout(timer);
        if (!allow) return resolve({ok: false, output: why || 'O dono recusou o controle de tela.'});
        telaSessions.set(d.id, {userId: user.id, until: now() + TELA_MS, mode});
        resolve({ok: true, output: `Controle de tela aprovado em "${d.name}" por 30 minutos (${mode === 'controlar' ? 'ver e agir' : 'só ver'}). Use screen_view${mode === 'controlar' ? ' e screen_act' : ''}. Chame end_screen_control ao terminar.`});
      }});
    onAsk?.(d);
  });
}

// The owner opens a session from the dashboard to see or control the device themselves (phone to PC, phase 5).
// The dashboard is already where every session is approved, so no second approval; the device must still allow it.
export function startTelaOwner(user, deviceId, mode) {
  const d = db.prepare('SELECT id, name, paused FROM devices WHERE id=? AND user_id=?').get(deviceId, user.id);
  if (!d) return {ok: false, output: 'Dispositivo não encontrado nesta conta.'};
  if (d.paused) return {ok: false, output: pausedMsg(d.name)};
  if (!TELA_SESSION_MODES.includes(mode)) return {ok: false, output: 'Modo inválido.'};
  const p = presence(d.id);
  if (!p.online) return {ok: false, output: `"${d.name}" está offline.`};
  const off = telaBlocked(user, d, p, 'parar');
  if (off) return {ok: false, output: off};
  telaSessions.set(d.id, {userId: user.id, until: now() + TELA_MS, mode});
  audit(user.id, d.id, 'tela_aprovado', null, 'ok');
  return {ok: true, output: '', name: d.name};
}

export function endTela(userId, deviceId) {
  const t = telaSessions.get(deviceId);
  if (!t || t.userId !== userId) return false;
  telaSessions.delete(deviceId);
  audit(userId, deviceId, 'tela_encerrada', '', 'ok');
  return true;
}

export function endAdmin(userId, deviceId) {
  const a = adminSessions.get(deviceId);
  if (!a || a.userId !== userId) return false;
  adminSessions.delete(deviceId);
  audit(userId, deviceId, 'admin_encerrado', '', 'ok');
  return true;
}

// Owner's decision on a pending command. Returns false when it no longer exists.
// always = a key of TRUST_CHOICES: approve this one and open that window (also releases other pending commands for that computer).
export function decide(userId, id, allow, always = null) {
  const a = approvals.get(id);
  if ((a?.kind === 'admin' || a?.kind === 'tela') && a.userId === userId) {
    approvals.delete(id);
    audit(userId, a.deviceId, `${a.kind}_${allow ? 'aprovado' : 'recusado'}`, null, 'ok');
    a.done(allow);
    return true;
  }
  const j = jobs.get(id);
  if (!a || a.userId !== userId || !j) return false;
  approvals.delete(id);
  if (!allow) { j.finish({ok: false, output: 'O dono do computador recusou o comando.'}); return true; }
  if (isPaused(j.device)) { j.finish({ok: false, output: 'O computador está pausado no painel.'}); return true; }
  audit(userId, j.device, 'comando_aprovado', null, 'ok');
  st(j.device).queue.push(id);
  if (always && TRUST_CHOICES[always]) {
    db.prepare('UPDATE devices SET trust_user=?, trust_until=? WHERE id=?').run(userId, now() + TRUST_CHOICES[always], j.device);
    audit(userId, j.device, 'comandos_liberados', always, 'ok');
    for (const o of [...approvals.values()]) {
      if (o.kind !== 'command' || o.userId !== userId || o.deviceId !== j.device || !jobs.has(o.id)) continue;
      approvals.delete(o.id);
      st(j.device).queue.push(o.id);
    }
  }
  deliver(j.device);
  return true;
}
