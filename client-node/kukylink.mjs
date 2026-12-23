#!/usr/bin/env node
// Kukylink agent: connects one folder of this computer to your Kukylink account so ChatGPT/Claude can use it.
//   npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz            install, pair, and run in the background
//   npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz status     (also: stop, start, logs, pasta, edicao, comandos, admin, desinstalar)
//   kukylink computadores | rodar PC COMANDO | chamar FERRAMENTA JSON | mcp      for the AI running on this computer
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, execFile, exec} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const VERSION = '3.25.2';
const HOME = os.homedir();
const ENV = k => process.env['KUKYLINK_' + k] ?? process.env['DRIPPY_' + k];
const DIR = ENV('HOME') || path.join(HOME, '.kukylink');
// Agents installed before the rename to Kukylink live here (only the npx agent: it has app/drippy.mjs).
const LEGACY = ENV('LEGACY_HOME') || (ENV('HOME') ? null : path.join(HOME, '.drippy'));
const APP = path.join(DIR, 'app');
const CONF = path.join(DIR, 'config.json');
const STATE = path.join(DIR, 'state.json');
const LOG = path.join(DIR, 'kukylink.log');
const PID = path.join(DIR, 'kukylink.pid');
const SELF = fileURLToPath(import.meta.url);
const INSTALLED = path.join(APP, 'kukylink.mjs');
const TRASH = '.kukylink-lixeira';
const SKIP = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', TRASH, '.drippy-lixeira', '.next', 'dist', 'build']);
// Credentials and keys are never read, written, listed in searches or grepped, even inside the shared folder.
const SECRET = [
  /(^|\/)\.env(\.[^/]*)?$/i, /(^|\/)\.(ssh|gnupg|aws|azure|kube|docker)(\/|$)/i, /(^|\/)\.config\/(gcloud|gh)(\/|$)/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/i, /\.(pem|key|p12|pfx|jks|keystore|kdbx|ovpn|asc|gpg)$/i,
  /(^|\/)\.(npmrc|pypirc|netrc|git-credentials|pgpass)$/i, /(^|\/)credentials(\.[a-z]+)?$/i,
  /(^|\/)(secrets?|tokens?)\.(json|ya?ml|toml|txt)$/i, /(^|\/)(Login Data|Cookies|Web Data|key[34]\.db|logins\.json)$/i,
  /(^|\/)\.kukylink(\/|$)/i, /(^|\/)\.drippy(\/|$)/i
];
const isSecret = rel => SECRET.some(rx => rx.test(rel));
const IMAGES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp'};
const TEXT_LIMIT = 256 * 1024, IMAGE_LIMIT = 4 * 1024 * 1024;
const WIN = process.platform === 'win32', MAC = process.platform === 'darwin', ANDROID = process.platform === 'android' || !!process.env.TERMUX_VERSION;
const TERMUX_BOOT = path.join(HOME, '.termux', 'boot', 'kukylink');
const NO_SERVICE = !!ENV('NO_SERVICE'); // tests: skip autostart registration
const NPX = 'npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz';

// ---------------- config / state ----------------
const readJson = (f, d = {}) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(f, v) {
  fs.mkdirSync(DIR, {recursive: true});
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2), {mode: 0o600});
  fs.renameSync(tmp, f);
}
const conf = () => ({server: 'https://mcp.kuky.solutions', allow_write: true, allow_commands: true, command_approval: 'ask', admin: 'ask', ...readJson(CONF)});
// Permissions are also changed on the website; a change made here is marked settings_dirty and sent on the next poll.
const approvalMode = c => c.command_approval === 'always' ? 'always' : 'ask';
const markDirty = c => { c.settings_dirty = true; return c; };
// Admin mode lets the AI work on the whole computer. off: never; ask: each session approved by the owner in the dashboard; always: no approval.
const ADMIN_MODES = ['off', 'ask', 'always'];
const adminMode = c => ADMIN_MODES.includes(c.admin) ? c.admin : 'ask';
const ADMIN_LABEL = {off: 'desligado', ask: 'ligado (cada sessão aprovada no painel)', always: 'SEMPRE ligado (sem pedir aprovação)'};
const saveConf = c => writeJson(CONF, c);

function log(msg) {
  try {
    fs.mkdirSync(DIR, {recursive: true});
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, LOG + '.1');
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`);
  } catch {}
}
const human = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const stamp = t => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

// ---------------- HTTP ----------------
async function post(server, p, body, token, timeoutMs = 15000) {
  const r = await fetch(server + p, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    headers: {'Content-Type': 'application/json', 'User-Agent': `kukylink-node/${VERSION}`, ...(token ? {Authorization: 'Bearer ' + token} : {})},
    body: JSON.stringify(body)
  });
  const text = await r.text();
  if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; e.body = text; throw e; }
  return text ? JSON.parse(text) : {};
}

// ---------------- workspace ----------------
class Workspace {
  constructor(root, {write, commands} = {}) {
    this.root = fs.realpathSync(root);
    if (!fs.statSync(this.root).isDirectory()) throw new Error('a pasta não existe');
    let home = HOME; try { home = fs.realpathSync(HOME); } catch {}
    if (this.root === path.parse(this.root).root || this.root === home) throw new Error('escolha uma pasta específica, não a pasta pessoal inteira nem a raiz do disco');
    this.write = !!write; this.commands = !!commands; this.adminMode = 'ask';
    this.home = home;
  }
  // A view of this workspace for one admin job: the whole computer, not only the shared folder.
  asAdmin() { return Object.create(this, {adm: {value: true}}); }
  inside(real) { return real === this.root || real.startsWith(this.root + path.sep); }
  // Resolves a relative path, following symlinks, and guarantees it stays in the workspace.
  resolve(p, mustExist = true) {
    if (typeof p !== 'string' || p.includes('\0')) throw new Error('caminho inválido');
    const norm = p.replaceAll('\\', '/');
    const abs = path.isAbsolute(norm) || path.win32.isAbsolute(p) || /^[a-zA-Z]:/.test(p);
    if (abs && !this.adm) throw new Error('use um caminho relativo à pasta compartilhada (caminhos absolutos só no modo admin)');
    const target = this.adm && (norm === '~' || norm.startsWith('~/')) ? path.join(HOME, norm.slice(1)) : path.resolve(this.root, WIN && abs ? p : norm);
    let existing = target; const rest = [];
    while (!fs.existsSync(existing)) { rest.unshift(path.basename(existing)); existing = path.dirname(existing); }
    const real = path.join(fs.realpathSync(existing), ...rest);
    if (!this.adm && !this.inside(real)) throw new Error('caminho fora da pasta compartilhada (só no modo admin)');
    if (isSecret(this.rel(real))) throw new Error('por segurança, arquivos de senhas, chaves e credenciais não são acessados');
    if (mustExist && rest.length) throw new Error(`não existe: ${p}`);
    return real;
  }
  rel(real) { return this.inside(real) ? path.relative(this.root, real).split(path.sep).join('/') || '.' : real.split(path.sep).join('/'); }
  needWrite() { if (!this.write && !this.adm) throw new Error('edição desativada neste computador'); }
  // Even in admin mode the disk root and the home folder themselves are never moved or deleted.
  vital(real) { return real === this.root || real === path.parse(real).root || real === this.home; }

  async run(action, a) {
    const fn = this['do_' + action];
    if (typeof fn !== 'function') throw new Error(`ação desconhecida: ${action}`);
    return fn.call(this, a || {});
  }
  do_system_info() { return JSON.stringify({os: os.type(), release: os.release(), machine: os.arch()}); }
  do_list_directory({path: p = '.'}) {
    const dir = this.resolve(p);
    if (!fs.statSync(dir).isDirectory()) throw new Error('não é uma pasta');
    const items = fs.readdirSync(dir, {withFileTypes: true}).map(it => {
      let s = null; try { s = fs.statSync(path.join(dir, it.name)); } catch {}
      return {name: it.name, s, d: !!s?.isDirectory()};
    }).sort((a, b) => (b.d - a.d) || a.name.localeCompare(b.name, 'pt-BR', {sensitivity: 'base'}));
    if (!items.length) return `${this.rel(dir)}/ está vazia`;
    const rows = items.slice(0, 1000).map(({name, s, d}) => s
      ? `${d ? '[D]' : '   '} ${name}${d ? '/' : ''}\t${d ? '' : human(s.size)}\t${stamp(s.mtime)}`
      : `    ${name}\t(sem acesso)`);
    return `${this.rel(dir)}/ (${items.length} itens)\n${rows.join('\n')}${items.length > 1000 ? `\n… e mais ${items.length - 1000} itens` : ''}`;
  }
  do_file_info({path: p}) {
    const real = this.resolve(p), s = fs.statSync(real);
    return JSON.stringify({caminho: this.rel(real), tipo: s.isDirectory() ? 'pasta' : 'arquivo', tamanho_bytes: s.size,
      modificado: s.mtime.toISOString(), criado: s.birthtime.toISOString()});
  }
  do_read_file({path: p, offset, limit}) {
    const real = this.resolve(p), s = fs.statSync(real);
    if (!s.isFile()) throw new Error('não é um arquivo');
    const ext = path.extname(real).toLowerCase();
    if (IMAGES[ext]) {
      if (s.size > IMAGE_LIMIT) throw new Error('imagem maior que 4 MB');
      return {kind: 'image', mime: IMAGES[ext], output: fs.readFileSync(real).toString('base64')};
    }
    const fd = fs.openSync(real, 'r'), head = Buffer.alloc(8192), n = fs.readSync(fd, head, 0, 8192, 0); fs.closeSync(fd);
    if (head.subarray(0, n).includes(0)) throw new Error(`arquivo binário (${ext || 'sem extensão'}, ${human(s.size)}); só texto e imagens podem ser lidos`);
    if (offset == null && limit == null && s.size > TEXT_LIMIT) {
      const fd2 = fs.openSync(real, 'r'), buf = Buffer.alloc(TEXT_LIMIT); fs.readSync(fd2, buf, 0, TEXT_LIMIT, 0); fs.closeSync(fd2);
      const t = buf.toString('utf8');
      return `${t}\n\n[arquivo grande (${human(s.size)}): mostrados os primeiros 256 KB (~${t.split('\n').length} linhas). Use offset/limit para ler o resto.]`;
    }
    const lines = fs.readFileSync(real, 'utf8').split(/(?<=\n)/);
    const start = Number(offset || 0), end = limit ? start + Number(limit) : lines.length;
    let out = lines.slice(start, end).join('');
    if (Buffer.byteLength(out) > TEXT_LIMIT) out = Buffer.from(out).subarray(0, TEXT_LIMIT).toString('utf8') + '\n[cortado em 256 KB; reduza limit]';
    if (offset != null || limit != null) out = `[linhas ${start + 1}-${Math.min(end, lines.length)} de ${lines.length}]\n${out}`;
    return out;
  }
  *walk(base) {
    const stack = [base];
    while (stack.length) {
      const d = stack.pop();
      let entries; try { entries = fs.readdirSync(d, {withFileTypes: true}); } catch { continue; }
      for (const e of entries) {
        const full = path.join(d, e.name);
        if (isSecret(this.rel(full))) continue;
        if (e.isDirectory()) { if (!SKIP.has(e.name)) stack.push(full); }
        else if (e.isFile()) yield full;
      }
    }
  }
  do_search_files({pattern, path: p = '.'}) {
    const base = this.resolve(p), rx = globRx(pattern), found = [];
    for (const f of this.walk(base)) {
      const r = path.relative(base, f).split(path.sep).join('/');
      if (rx.test(r) || rx.test(path.basename(f))) { found.push(this.rel(f)); if (found.length >= 500) break; }
    }
    return found.length ? found.join('\n') + (found.length >= 500 ? '\n[limite de 500 resultados]' : '') : 'Nada encontrado.';
  }
  do_grep({query, path: p = '.', regex = false, case_sensitive = false}) {
    const base = this.resolve(p);
    const rx = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), case_sensitive ? '' : 'i');
    const hits = [], files = fs.statSync(base).isFile() ? [base] : this.walk(base);
    for (const f of files) {
      try {
        if (fs.statSync(f).size > 5e6) continue;
        const buf = fs.readFileSync(f);
        if (buf.subarray(0, 4096).includes(0)) continue;
        const lines = buf.toString('utf8').split('\n');
        for (let i = 0; i < lines.length; i++) if (rx.test(lines[i])) {
          hits.push(`${this.rel(f)}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
          if (hits.length >= 300) return hits.join('\n') + '\n[limite de 300 resultados]';
        }
      } catch {}
    }
    return hits.length ? hits.join('\n') : 'Nenhuma ocorrência.';
  }
  atomicWrite(real, text) { const tmp = real + '.kukylink-tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, real); }
  do_write_file({path: p, content}) {
    this.needWrite();
    const real = this.resolve(p, false), existed = fs.existsSync(real);
    if (existed && fs.statSync(real).isDirectory()) throw new Error('existe uma pasta com esse nome');
    fs.mkdirSync(path.dirname(real), {recursive: true});
    this.atomicWrite(real, content);
    log(`arquivo ${existed ? 'alterado' : 'criado'}: ${this.rel(real)}`);
    return `${existed ? 'Substituído' : 'Criado'}: ${this.rel(real)} (${human(Buffer.byteLength(content))})`;
  }
  do_edit_file({path: p, old_text, new_text, replace_all = false}) {
    this.needWrite();
    const real = this.resolve(p), data = fs.readFileSync(real, 'utf8'), n = data.split(old_text).length - 1;
    if (!n) throw new Error('old_text não encontrado no arquivo');
    if (n > 1 && !replace_all) throw new Error(`old_text aparece ${n} vezes; inclua mais contexto ou use replace_all`);
    this.atomicWrite(real, replace_all ? data.split(old_text).join(new_text) : data.replace(old_text, () => new_text));
    log(`arquivo editado: ${this.rel(real)}`);
    return `Editado: ${this.rel(real)} (${replace_all ? n : 1} substituição)`;
  }
  do_create_directory({path: p}) { this.needWrite(); const r = this.resolve(p, false); fs.mkdirSync(r, {recursive: true}); return `Pasta pronta: ${this.rel(r)}`; }
  do_move_path(a) {
    this.needWrite();
    const src = this.resolve(a.from), dst = this.resolve(a.to, false);
    if (this.vital(src)) throw new Error('não é possível mover essa pasta');
    if (fs.existsSync(dst)) throw new Error('o destino já existe');
    fs.mkdirSync(path.dirname(dst), {recursive: true});
    fs.renameSync(src, dst);
    log(`movido: ${this.rel(dst)}`);
    return `Movido: ${a.from} → ${this.rel(dst)}`;
  }
  do_delete_path({path: p}) {
    this.needWrite();
    const real = this.resolve(p);
    if (this.vital(real)) throw new Error('não é possível apagar essa pasta');
    const bin = path.join(this.inside(real) ? this.root : HOME, TRASH, new Date().toISOString().replace(/[-:]/g, '').slice(0, 15));
    fs.mkdirSync(bin, {recursive: true});
    const dest = path.join(bin, path.basename(real));
    try { fs.renameSync(real, dest); }
    catch (e) { if (e.code !== 'EXDEV') throw e; fs.cpSync(real, dest, {recursive: true}); fs.rmSync(real, {recursive: true, force: true}); }
    log(`lixeira: ${this.rel(dest)}`);
    return `Enviado para a lixeira: ${this.rel(dest)} (recuperável)`;
  }
  // The owner already approved this command in the web dashboard before the server delivered the job.
  do_run_command({command, cwd = '.', deadline}) {
    if (!this.commands && !this.adm) throw new Error('comandos desativados neste computador');
    const wd = this.resolve(cwd);
    const timeout = Math.max(5000, Math.min(120000, (deadline || Date.now() + 125000) - Date.now() - 5000));
    log(`executando${this.adm ? ' (admin)' : ''}: ${command}`);
    return new Promise(resolve => {
      exec(command, {cwd: wd, timeout, maxBuffer: 20e6, windowsHide: true, encoding: 'utf8'}, (err, stdout, stderr) => {
        const code = err ? (err.killed ? 'tempo esgotado' : err.code ?? 1) : 0;
        let out = `código de saída: ${code}\n`;
        if (stdout) out += '--- saída ---\n' + stdout.slice(-40000);
        if (stderr) out += '\n--- erros ---\n' + stderr.slice(-20000);
        resolve(out);
      });
    });
  }
}

function globRx(pattern) {
  let s = '';
  const p = pattern.replaceAll('\\', '/');
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') { const slash = p[i + 2] === '/'; s += slash ? '(?:.*/)?' : '.*'; i += slash ? 2 : 1; }
    else if (c === '*') s += '[^/]*';
    else if (c === '?') s += '[^/]';
    else s += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + s + '$', 'i');
}

// ---------------- self-update ----------------
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
// Downloads a newer agent into ~/.kukylink/app. Source: the Kukylink server; if it is unreachable, the
// public GitHub repository. Returns the new version or null.
const GITHUB_RAW = 'https://raw.githubusercontent.com/kuky13/kukylink/main/client-node/';
async function fetchUpdate(server, timeoutMs = 8000) {
  const get = async (url, ms) => { const r = await fetch(url, {signal: AbortSignal.timeout(ms), redirect: 'error'}); if (!r.ok) throw new Error('HTTP ' + r.status); return r; };
  const sources = [
    {version: async () => (await (await get(server + '/kukylink/versao', timeoutMs)).json()).version, code: server + '/kukylink/kukylink.mjs'},
    {version: async () => (await (await get(GITHUB_RAW + 'package.json', timeoutMs)).json()).version, code: GITHUB_RAW + 'kukylink.mjs'}
  ];
  for (const src of sources) {
    try {
      const version = await src.version();
      if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) continue;
      if (!newer(version, VERSION)) return null; // this source answered: we are up to date
      const code = await (await get(src.code, 20000)).text();
      if (!code.startsWith('#!/usr/bin/env node') || !code.includes(`const VERSION = '${version}'`)) continue;
      fs.mkdirSync(APP, {recursive: true});
      fs.writeFileSync(INSTALLED + '.new', code); fs.renameSync(INSTALLED + '.new', INSTALLED);
      fs.writeFileSync(path.join(APP, 'package.json'), JSON.stringify({type: 'module', private: true}));
      return version;
    } catch {}
  }
  return null;
}

// ---------------- daemon ----------------
const setState = s => { try { writeJson(STATE, {...s, pid: process.pid, updated: Date.now()}); } catch {} };
const readPid = () => { try { return Number(fs.readFileSync(PID, 'utf8')) || null; } catch { return null; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

async function daemon() {
  fs.mkdirSync(DIR, {recursive: true});
  const other = readPid();
  if (other && other !== process.pid && alive(other)) { log(`já existe uma instância rodando (pid ${other}); saindo`); return; }
  fs.writeFileSync(PID, String(process.pid));
  process.on('exit', () => { try { if (readPid() === process.pid) fs.unlinkSync(PID); } catch {} });
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { setState({connected: false, stopped: true}); process.exit(0); });

  const c = conf();
  let ws;
  try { ws = new Workspace(c.workspace, {write: c.allow_write, commands: c.allow_commands}); ws.adminMode = adminMode(c); ws.approval = approvalMode(c); }
  catch (e) { log('pasta inválida: ' + e.message); setState({connected: false, error: 'pasta inválida: ' + e.message}); return; }
  installLauncher(); // keeps the "kukylink" command (and its PATH entry) for installs made before it existed
  log(`iniciado v${VERSION} · pasta ${ws.root} · edição ${ws.write ? 'sim' : 'não'} · comandos ${ws.commands ? 'sim' : 'não'} · admin ${ws.adminMode}`);
  let connected = false, backoff = 2000, nextUpdate = Date.now() + 60_000, lastPush = 0;
  while (true) {
    if (!ENV('NO_UPDATE') && Date.now() > nextUpdate) {
      nextUpdate = Date.now() + 3600e3;
      const v = await fetchUpdate(c.server);
      if (v) {
        log(`atualizado para v${v}; reiniciando`);
        try { fs.unlinkSync(PID); } catch {}
        if (managed()) process.exit(75); // systemd/launchd restart us with the new file
        spawn(process.execPath, [INSTALLED, 'run'], {detached: true, stdio: 'ignore', windowsHide: true, env: process.env}).unref();
        process.exit(0);
      }
    }
    // Pick up permission changes made with "edicao"/"comandos" without a restart.
    const fresh = readJson(CONF, null);
    if (fresh) {
      if (fresh.token !== c.token) { log('token mudou; saindo'); return; }
      ws.write = fresh.allow_write !== false; ws.commands = fresh.allow_commands !== false; ws.adminMode = adminMode(fresh); ws.approval = approvalMode(fresh);
    }
    const cur = fresh || c;
    try {
      const body = {wait: connected ? 25 : 0, version: VERSION + '-node', workspace: path.basename(ws.root),
        caps: {write: ws.write, commands: ws.commands, approval: ws.approval === 'always' ? 'none' : 'web', admin: ws.adminMode},
        settings_at: Number(cur.settings_at) || 0, ...(cur.settings_dirty ? {settings_dirty: true} : {})};
      const {job, latest, settings, settings_at, settings_ack} = await post(c.server, '/node/poll', body, c.token, 40000);
      if (settings_ack || settings) applySettings(settings, settings_at, settings_ack);
      // The server announces each new agent: update right away (retry at most every 10 minutes).
      if (typeof latest === 'string' && newer(latest, VERSION) && Date.now() - lastPush > 600e3) { lastPush = nextUpdate = Date.now(); log(`nova versão ${latest} disponível`); }
      if (!connected) { connected = true; backoff = 2000; log('conectado'); setState({connected: true, since: Date.now()}); }
      if (job) handle(c, ws, job);
    } catch (e) {
      if (e.status === 401) { log('computador removido da conta; pareie de novo'); setState({connected: false, error: 'removido da conta: rode o comando de instalação de novo'}); return; }
      if (connected) log('desconectado: ' + (e.status ? `HTTP ${e.status}` : e.name));
      connected = false; setState({connected: false, error: e.status ? `HTTP ${e.status}` : 'sem conexão'});
      await new Promise(r => setTimeout(r, backoff)); backoff = Math.min(backoff * 2, 30000);
    }
  }
}
// Saves what the website chose (or the server's receipt for a change made here). Re-reads the file so nothing else is lost.
function applySettings(settings, at, ack) {
  const c = readJson(CONF, null);
  if (!c) return;
  if (ack) { c.settings_at = ack; delete c.settings_dirty; }
  else if (settings && !c.settings_dirty) {
    if (c.web_control === false) { markDirty(c); log('mudança de permissões pelo site ignorada (controle pelo site desligado aqui)'); }
    else {
      c.allow_write = !!settings.write; c.allow_commands = !!settings.commands;
      c.command_approval = settings.approval === 'always' ? 'always' : 'ask'; c.admin = ADMIN_MODES.includes(settings.admin) ? settings.admin : 'ask';
      c.settings_at = at;
      log(`permissões mudadas pelo site: edição ${c.allow_write ? 'sim' : 'não'} · comandos ${c.allow_commands ? 'sim' : 'não'} · aprovação ${c.command_approval} · admin ${c.admin}`);
    }
  }
  saveConf(c);
}
async function handle(c, ws, job) {
  const args = {...(job.args || {})};
  if (job.action === 'run_command') args.deadline = job.deadline;
  let payload;
  try {
    // The server only sends admin jobs inside a session the owner approved, but this computer decides whether admin exists at all.
    if (args.admin && ws.adminMode === 'off') throw new Error('modo admin desligado neste computador');
    const r = await (args.admin ? ws.asAdmin() : ws).run(job.action, args);
    payload = typeof r === 'object' ? {ok: true, ...r} : {ok: true, output: String(r)};
  } catch (e) {
    // macOS blocks background apps from Desktop, Documents, Downloads and external drives until the person allows it
    const tcc = MAC && (e.code === 'EPERM' || /operation not permitted/i.test(e.message || ''));
    payload = {ok: false, output: (e.message || String(e)) + (tcc ? '\nO macOS bloqueou o acesso a essa pasta. No Mac, abra Ajustes do Sistema > Privacidade e Segurança > Acesso Total ao Disco e ligue para o "node". Depois rode: kukylink stop e kukylink start.' : '')};
  }
  payload.output = payload.output.slice(0, payload.kind === 'image' ? 6e6 : 4e5);
  try { await post(c.server, '/node/result', {id: job.id, ...payload}, c.token, 30000); } catch {}
}

// ---------------- background service / autostart ----------------
const sh = (cmd, args) => new Promise(res => execFile(cmd, args, {windowsHide: true}, (e, o, er) => res({ok: !e, out: String(o || '') + String(er || '')})));
const unitPath = path.join(HOME, '.config/systemd/user/kukylink.service');
const plistPath = path.join(HOME, 'Library/LaunchAgents/solutions.kuky.kukylink.plist');
const startupDir = () => path.join(process.env.APPDATA || path.join(HOME, 'AppData/Roaming'), 'Microsoft/Windows/Start Menu/Programs/Startup');
const startupVbs = () => path.join(startupDir(), 'Kukylink.vbs');
const hasSystemd = async () => !WIN && !MAC && fs.existsSync('/run/systemd/system') && (await sh('systemctl', ['--user', 'show-environment'])).ok;

async function enableAutostart() {
  if (NO_SERVICE) return 'none';
  const node = process.execPath;
  if (WIN) {
    fs.mkdirSync(path.dirname(startupVbs()), {recursive: true});
    fs.writeFileSync(startupVbs(), `CreateObject("WScript.Shell").Run """${node}"" ""${INSTALLED}"" run", 0, False\r\n`);
    return 'windows';
  }
  if (MAC) {
    fs.mkdirSync(path.dirname(plistPath), {recursive: true});
    fs.writeFileSync(plistPath, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>solutions.kuky.kukylink</string>
<key>ProgramArguments</key><array><string>${node}</string><string>${INSTALLED}</string><string>run</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>StandardOutPath</key><string>${LOG}</string><key>StandardErrorPath</key><string>${LOG}</string>
</dict></plist>\n`);
    return 'launchd';
  }
  if (ANDROID) {
    // Termux: keeps the phone from pausing Termux, and starts with the phone if the Termux:Boot app is installed.
    spawn('termux-wake-lock', [], {stdio: 'ignore', detached: true}).on('error', () => {}).unref();
    fs.mkdirSync(path.dirname(TERMUX_BOOT), {recursive: true});
    fs.writeFileSync(TERMUX_BOOT, `#!/data/data/com.termux/files/usr/bin/sh\ntermux-wake-lock\nexec "${node}" "${INSTALLED}" run\n`, {mode: 0o755});
    return 'termux';
  }
  if (await hasSystemd()) {
    fs.mkdirSync(path.dirname(unitPath), {recursive: true});
    fs.writeFileSync(unitPath, `[Unit]\nDescription=Kukylink (IA no seu computador)\nAfter=network-online.target\n\n[Service]\n${ENV('HOME') ? `Environment="KUKYLINK_HOME=${DIR}"\n` : ''}ExecStart="${node}" "${INSTALLED}" run\nRestart=on-failure\nRestartSec=10\n\n[Install]\nWantedBy=default.target\n`);
    await sh('systemctl', ['--user', 'daemon-reload']);
    await sh('systemctl', ['--user', 'enable', 'kukylink.service']);
    return 'systemd';
  }
  return 'none';
}
async function disableAutostart() {
  if (WIN) { try { fs.unlinkSync(startupVbs()); } catch {} }
  if (ANDROID) { try { fs.unlinkSync(TERMUX_BOOT); } catch {} spawn('termux-wake-unlock', [], {stdio: 'ignore'}).on('error', () => {}); }
  if (MAC && fs.existsSync(plistPath)) { await sh('launchctl', ['unload', '-w', plistPath]); fs.unlinkSync(plistPath); }
  if (!WIN && !MAC && fs.existsSync(unitPath)) { await sh('systemctl', ['--user', 'disable', '--now', 'kukylink.service']); fs.unlinkSync(unitPath); await sh('systemctl', ['--user', 'daemon-reload']); }
}
const managed = () => !NO_SERVICE && ((MAC && fs.existsSync(plistPath)) || (!WIN && !MAC && fs.existsSync(unitPath)));
async function startBackground() {
  await stopBackground();
  if (!NO_SERVICE && MAC && fs.existsSync(plistPath)) { await sh('launchctl', ['load', '-w', plistPath]); return; }
  if (!NO_SERVICE && !WIN && !MAC && fs.existsSync(unitPath)) { await sh('systemctl', ['--user', 'restart', 'kukylink.service']); return; }
  spawn(process.execPath, [INSTALLED, 'run'], {detached: true, stdio: 'ignore', windowsHide: true, env: process.env}).unref();
}
async function stopBackground() {
  if (managed()) {
    if (MAC) await sh('launchctl', ['unload', plistPath]);
    else await sh('systemctl', ['--user', 'stop', 'kukylink.service']);
  }
  const pid = readPid();
  if (pid && alive(pid)) { try { process.kill(pid); } catch {} }
  for (let i = 0; i < 30 && pid && alive(pid); i++) await new Promise(r => setTimeout(r, 150));
  try { fs.unlinkSync(PID); } catch {}
}

// ---------------- migration from Drippy ----------------
const legacyUnit = path.join(HOME, '.config/systemd/user/drippy.service');
const legacyPlist = path.join(HOME, 'Library/LaunchAgents/solutions.kuky.drippy.plist');
const legacyVbs = () => path.join(startupDir(), 'Drippy.vbs');
let legacyAutostart = false;

// Copies the Drippy config into ~/.kukylink and stops the old agent. Returns true when it migrated.
async function migrateLegacy() {
  if (!LEGACY || fs.existsSync(CONF) || !fs.existsSync(path.join(LEGACY, 'app', 'drippy.mjs'))) return false;
  const old = readJson(path.join(LEGACY, 'config.json'), null);
  if (!old?.token) return false;
  writeJson(CONF, old);
  installSelf();
  legacyAutostart = fs.existsSync(legacyUnit) || fs.existsSync(legacyPlist) || (WIN && fs.existsSync(legacyVbs()));
  const pid = Number(readJson(path.join(LEGACY, 'state.json')).pid) || null;
  if (pid && pid !== process.pid && alive(pid)) { try { process.kill(pid); } catch {} }
  log('migrado do Drippy (~/.drippy) para o Kukylink');
  if (legacyAutostart) await enableAutostart();
  return true;
}
// Removes the old autostart entry. Called last: when we run under the old service, removing it may end this process.
async function finishLegacy() {
  if (WIN) { try { fs.unlinkSync(legacyVbs()); } catch {} }
  if (MAC && fs.existsSync(legacyPlist)) { fs.unlinkSync(legacyPlist); await sh('launchctl', ['remove', 'solutions.kuky.drippy']); }
  if (!WIN && !MAC && fs.existsSync(legacyUnit)) {
    let self = false; try { self = fs.readFileSync('/proc/self/cgroup', 'utf8').includes('drippy.service'); } catch {}
    await sh('systemctl', ['--user', 'disable', ...(self ? [] : ['--now']), 'drippy.service']);
    fs.unlinkSync(legacyUnit); await sh('systemctl', ['--user', 'daemon-reload']);
  }
  try { fs.renameSync(path.join(LEGACY, 'config.json'), path.join(LEGACY, 'config.migrado-para-kukylink.json')); } catch {}
  try { fs.rmSync(path.join(LEGACY, 'app'), {recursive: true, force: true}); } catch {}
}

// ---------------- CLI ----------------
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const C = {o: s => tty ? `\x1b[38;5;208m${s}\x1b[0m` : s, g: s => tty ? `\x1b[32m${s}\x1b[0m` : s,
  r: s => tty ? `\x1b[31m${s}\x1b[0m` : s, b: s => tty ? `\x1b[1m${s}\x1b[0m` : s, d: s => tty ? `\x1b[2m${s}\x1b[0m` : s};
const out = (...a) => console.log(...a);

function openBrowser(url) {
  if (ENV('NO_BROWSER')) return;
  const [cmd, args] = WIN ? ['cmd', ['/c', 'start', '""', url]] : MAC ? ['open', [url]]
    : process.platform === 'android' ? ['termux-open-url', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, {stdio: 'ignore', detached: true, windowsHide: true}).on('error', () => {}).unref(); } catch {}
}

function installSelf() {
  fs.mkdirSync(APP, {recursive: true});
  // npx can hand us an old cached copy: never downgrade an install that already self-updated.
  const ver = f => { try { return (/const VERSION = '([\d.]+)'/.exec(fs.readFileSync(f, 'utf8')) || [])[1] || '0'; } catch { return '0'; } };
  if (path.resolve(SELF) !== path.resolve(INSTALLED) && !newer(ver(INSTALLED), VERSION)) fs.copyFileSync(SELF, INSTALLED);
  fs.writeFileSync(path.join(APP, 'package.json'), JSON.stringify({type: 'module', private: true}));
}

async function pair(c, extra = {}) {
  const r = await post(c.server, '/api/pair/start', {name: os.hostname().replace(/\.local$/, ''), os: `${os.type()} ${os.release()}`, ...extra});
  out('\n  ' + C.b('Confirme este computador na sua conta Kukylink:'));
  out('\n      ' + C.o(C.b(r.user_code)) + '\n');
  out('  Abrindo o navegador em ' + C.o(r.verification_uri_complete));
  out(C.d('  (se não abrir, copie o link acima; o código vale 10 minutos)\n'));
  openBrowser(r.verification_uri_complete);
  const end = Date.now() + (r.expires_in || 600) * 1000;
  let dots = 0;
  while (Date.now() < end) {
    await new Promise(res => setTimeout(res, (r.interval || 3) * 1000));
    if (tty) process.stdout.write(`\r  Aguardando aprovação${'.'.repeat(++dots % 4).padEnd(3)}`);
    let s;
    try { s = await post(c.server, '/api/pair/poll', {device_code: r.device_code}); }
    catch (e) { if (e.status === 400) break; continue; }
    if (s.status === 'approved') { if (tty) process.stdout.write('\r' + ' '.repeat(30) + '\r'); return s; }
    if (s.status === 'denied') throw new Error('pareamento recusado no site');
  }
  throw new Error('o código expirou; rode o comando de novo');
}

async function waitConnected(ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const s = readJson(STATE);
    if (s.updated >= t0 && s.connected) return true;
    if (s.updated >= t0 && s.error) return false;
    await new Promise(r => setTimeout(r, 400));
  }
  return false;
}

const expand = p => path.resolve(String(p).replace(/^~(?=$|[\\/])/, HOME));

async function setup(flags) {
  const [maj] = process.versions.node.split('.').map(Number);
  if (maj < 18) { out(C.r('O Kukylink precisa do Node.js 18 ou mais novo: https://nodejs.org')); process.exit(1); }
  if (!WIN && process.getuid?.() === 0) { out(C.r('Não rode o Kukylink como root/administrador.')); process.exit(1); }
  const c = conf();
  if (flags.servidor) c.server = String(flags.servidor).replace(/\/$/, '');
  out('\n  ' + C.o(C.b('kukylink')) + C.d(` v${VERSION}`) + '  ·  sua IA nos arquivos deste computador');
  if (flags.servidor && readJson(CONF).server && readJson(CONF).server !== c.server) delete c.token;
  if (flags.pasta) c.workspace = expand(flags.pasta);
  // On Android the folder goes to the phone's normal storage (visible in the Files app) when Termux has access to it.
  if (!c.workspace) c.workspace = ANDROID && fs.existsSync(path.join(HOME, 'storage', 'shared')) ? path.join(HOME, 'storage', 'shared', 'Kukylink') : path.join(HOME, 'Kukylink');
  if (!fs.existsSync(c.workspace)) {
    fs.mkdirSync(c.workspace, {recursive: true});
    fs.writeFileSync(path.join(c.workspace, 'LEIA-ME.txt'), 'Esta é a pasta que a sua IA (ChatGPT/Claude) consegue acessar pelo Kukylink.\nColoque aqui os arquivos com que você quer que ela trabalhe.\n');
  }
  if (flags['somente-leitura']) c.allow_write = false;
  if (flags['sem-comandos']) c.allow_commands = false;
  new Workspace(c.workspace); // validates the folder
  installSelf();
  if (c.token && !c.ai_token) {
    // Paired before AI access existed: one more approval gives the AI on this computer its key.
    out('\n  ' + C.b('Falta liberar a IA deste computador.'));
    try { const p = await pair(c, {device_token: c.token}); c.ai_token = p.ai_token; }
    catch (e) { if (e.status !== 401) throw e; delete c.token; } // computer was removed: pair from scratch
  }
  if (!c.token) {
    const p = await pair(c);
    c.token = p.token; c.ai_token = p.ai_token; c.name = p.name;
    out('  ' + C.g('✓ Computador pareado como ') + C.b(p.name));
  }
  saveConf(c);
  const launcher = installLauncher();
  const mode = await enableAutostart();
  await startBackground();
  out('  Iniciando em segundo plano…');
  if (await waitConnected()) {
    out('\n  ' + C.g(C.b('● Conectado!')) + ' O Kukylink está rodando em segundo plano' + (mode === 'termux' ? '. Para ligar sozinho quando o celular iniciar, instale o app Termux:Boot.' : mode !== 'none' ? ' e liga sozinho quando o computador iniciar.' : '.'));
  } else {
    out('\n  ' + C.r('○ Ainda não conectou.') + ` Veja o motivo com: ${NPX} logs`);
  }
  out('\n' + panelText());
  if (c.ai_token) out(aiHelp(launcher));
  out(`\n  Outras IAs (Claude, ChatGPT): ${C.o(c.server + '/painel')}`);
  const k = launcher === 'kukylink' ? 'kukylink' : NPX;
  out(`  Painel no terminal: ${C.o(k)}${WIN ? C.d(' (num terminal novo)') : ''}  ${C.d('·  todos os comandos: ' + k + ' ajuda')}`);
  out(C.d('  Atualiza sozinho: assim que sai uma versão nova ela é instalada em segundos.\n'));
}

// ---------------- the AI on this computer ----------------
// Pairing also gives this computer a key with full access to the account, so an AI that can run shell
// commands here (Muse, Codex, an agent in a VM) uses every computer of the account through these commands.
function installLauncher() {
  try {
    if (WIN) {
      const f = path.join(APP, 'kukylink.cmd');
      fs.writeFileSync(f, `@echo off\r\n"${process.execPath}" "${INSTALLED}" %*\r\n`);
      // So "kukylink" works in any new terminal: add the app folder to the user's PATH once (never the system PATH).
      if (!ENV('HOME') && !(process.env.PATH || '').toLowerCase().split(';').includes(APP.toLowerCase())) {
        const ps = `$p=[Environment]::GetEnvironmentVariable('Path','User'); if(-not $p){$p=''}; if(($p -split ';') -notcontains '${APP.replace(/'/g, "''")}'){[Environment]::SetEnvironmentVariable('Path',($p.TrimEnd(';')+';${APP.replace(/'/g, "''")}').TrimStart(';'),'User')}`;
        try { spawn('powershell', ['-NoProfile', '-Command', ps], {stdio: 'ignore', windowsHide: true}).on('error', () => {}); } catch {}
      }
      return 'kukylink';
    }
    // Termux keeps ~/.local/bin off the PATH; its own bin folder is always on it.
    const bin = ENV('HOME') ? path.join(DIR, 'bin') : ANDROID && process.env.PREFIX ? path.join(process.env.PREFIX, 'bin') : path.join(HOME, '.local', 'bin'), f = path.join(bin, 'kukylink');
    fs.mkdirSync(bin, {recursive: true});
    fs.writeFileSync(f, `#!/bin/sh\nexec "${process.execPath}" "${INSTALLED}" "$@"\n`, {mode: 0o755});
    return (process.env.PATH || '').split(':').includes(bin) ? 'kukylink' : f;
  } catch { return `${NPX}`; }
}
function aiHelp(k = installLauncher()) {
  return `
  ${C.b('Para a IA deste computador')} ${C.d('(acesso total à conta, sem aprovação)')}:
    ${k} computadores                       lista os computadores e se estão online
    ${k} rodar NOME-DO-PC "comando"         roda um comando no computador
    ${k} chamar list_directory '{"device":"NOME-DO-PC","path":"."}'
    ${k} ferramentas                        todas as ferramentas (ler, buscar, escrever, mover...)
    ${k} mcp                                servidor MCP local (stdio) para IAs que aceitam MCP`;
}
let rpcId = 0;
async function mcp(method, params) {
  const c = conf();
  if (!c.ai_token) throw new Error(`a IA deste computador ainda não foi liberada. Rode: ${NPX}`);
  const r = await fetch(c.server + '/mcp/avancado', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(200_000),
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'User-Agent': `kukylink-node/${VERSION}`, Authorization: 'Bearer ' + c.ai_token},
    body: JSON.stringify({jsonrpc: '2.0', id: ++rpcId, method, params})
  });
  if (r.status === 401) throw new Error(`a chave da IA foi removida. Rode de novo: ${NPX}`);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'erro do servidor');
  return j.result;
}
async function callTool(name, args) {
  const r = await mcp('tools/call', {name, arguments: args});
  for (const it of r.content || []) {
    if (it.type === 'text') out(it.text);
    else if (it.type === 'image') {
      const f = path.join(DIR, 'imagem' + (Object.entries(IMAGES).find(([, m]) => m === it.mimeType)?.[0] || '.png'));
      fs.writeFileSync(f, Buffer.from(it.data, 'base64')); out(`[imagem salva em ${f}]`);
    }
  }
  if (r.isError) process.exitCode = 1;
}
// Local stdio MCP server that forwards to the account (for AIs that accept local MCP servers).
async function stdioBridge() {
  const c = conf();
  if (!c.ai_token) { console.error(`kukylink: IA não liberada. Rode: ${NPX}`); process.exit(1); }
  const rl = (await import('node:readline')).createInterface({input: process.stdin});
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    try {
      const r = await fetch(c.server + '/mcp/avancado', {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + c.ai_token}, body: line});
      const t = await r.text();
      if (msg.id !== undefined && t) process.stdout.write(t.trim() + '\n');
    } catch (e) {
      if (msg.id !== undefined) process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: msg.id, error: {code: -32000, message: 'Kukylink: ' + e.message}}) + '\n');
    }
  }
}

// ---------------- terminal panel ----------------
const y = s => tty ? `\x1b[33m${s}\x1b[0m` : s;
const vis = t => String(t).replace(/\x1b\[[0-9;]*m/g, '').length;
const pad = (t, n) => t + ' '.repeat(Math.max(0, n - vis(t)));
function box(title, rows, foot) {
  const w = Math.max(vis(title) + 4, foot ? vis(foot) : 0, ...rows.map(vis)) + 2;
  const top = C.d('╭─ ') + title + C.d(' ' + '─'.repeat(Math.max(0, w - vis(title) - 3)) + '╮');
  const body = rows.map(r => r === '-' ? C.d('├' + '─'.repeat(w) + '┤') : C.d('│') + ' ' + pad(r, w - 1) + C.d('│'));
  return ['  ' + top, ...body.map(l => '  ' + l), '  ' + C.d('╰' + '─'.repeat(w) + '╯'), ...(foot ? ['  ' + foot] : [])].join('\n');
}
const on = (v, yes, no) => v ? C.g('● ' + yes) : C.d('○ ' + no);
function permRows(c) {
  const ap = approvalMode(c), ad = adminMode(c);
  return [
    `${pad(C.b('Edição'), 12)}${on(c.allow_write, 'ligada', 'só leitura')}`,
    `${pad(C.b('Comandos'), 12)}${on(c.allow_commands, 'ligados', 'desligados')}`,
    `${pad(C.b('Aprovação'), 12)}${!c.allow_commands ? C.d('·') : ap === 'always' ? y('▲ sempre permitir (sem pedir)') : C.g('● pedir no painel a cada comando')}`,
    `${pad(C.b('Admin'), 12)}${ad === 'always' ? y('▲ SEMPRE (computador inteiro)') : ad === 'ask' ? C.g('● com aprovação (30 min)') : C.d('○ desligado')}`,
    `${pad(C.b('Pelo site'), 12)}${c.web_control === false ? C.d('○ site não pode mudar') : C.g('● o site pode mudar')}`,
  ];
}
const autostartOn = () => NO_SERVICE ? false : WIN ? fs.existsSync(startupVbs()) : ANDROID ? fs.existsSync(TERMUX_BOOT)
  : MAC ? fs.existsSync(plistPath) : fs.existsSync(unitPath);
const lastEvent = () => { try { const l = fs.readFileSync(LOG, 'utf8').trim().split('\n').pop() || ''; return l.replace(/^(\S{10})T(\S{5})\S*/, '$1 $2'); } catch { return ''; } };
function connState() {
  const s = readJson(STATE), pid = readPid(), run = !!(pid && alive(pid));
  return {run, connected: run && !!s.connected, error: s.error};
}
function permSummary(c) {
  const all = c.allow_write && c.allow_commands && approvalMode(c) === 'always' && adminMode(c) === 'always';
  const dflt = c.allow_write && c.allow_commands && approvalMode(c) === 'ask' && adminMode(c) === 'ask';
  return all ? y('▲ tudo liberado') : dflt ? C.g('● padrão (seguro)') : C.b('personalizadas');
}
function panelText(full = true) {
  const c = conf(), k = connState();
  const title = C.o(C.b('kukylink')) + C.d(' v' + VERSION);
  if (!c.token) return box(title, [C.r('○ Não pareado'), C.d('Rode: ' + NPX)]);
  const st = k.run ? (k.connected ? C.g('● Conectado') : C.r('○ Sem conexão') + (k.error ? C.d(` (${k.error})`) : '')) : C.r('○ Parado');
  const ev = lastEvent();
  return box(title, [`${st}  ${C.d('·')}  ${C.b(c.name || os.hostname())}`, `${pad(C.b('Pasta'), 12)}${c.workspace}`,
    `${pad(C.b('Ao ligar'), 12)}${autostartOn() ? C.g('● inicia sozinho') : C.d('○ não inicia sozinho')}`,
    ...(full ? ['-', ...permRows(c), '-', ...(ev ? [C.d('Último: ' + (ev.length > 60 ? ev.slice(0, 59) + '…' : ev))] : []), C.d(`Painel web: ${c.server}/painel`)]
      : [`${pad(C.b('Permissões'), 12)}${permSummary(c)}`])]);
}
async function status() { out('\n' + panelText() + '\n'); }

// Shared by the menu and the subcommands. Returns a short message.
function setPerm(key, value) {
  const c = conf();
  if (key === 'tudo') Object.assign(c, {allow_write: true, allow_commands: true, command_approval: 'always', admin: 'always'});
  else if (key === 'padrao') Object.assign(c, {allow_write: true, allow_commands: true, command_approval: 'ask', admin: 'ask'});
  else if (key === 'web') c.web_control = value;
  else c[key] = value;
  if (key !== 'web') markDirty(c);
  saveConf(c);
  return C.g('✓ Salvo') + C.d(' (vale em até 30 segundos)');
}
const helpPanel = () => C.d([
  'O Kukylink liga a sua IA (ChatGPT, Claude, Gemini...) a este computador.',
  'Iniciar/Parar: liga ou desliga essa ponte. Parado, nenhuma IA entra.',
  'Permissões: o que a IA pode fazer aqui. Na dúvida, deixe no padrão.',
  'Desconectar: para e não liga sozinho até você reconectar.',
  `Guia completo: ${conf().server || 'https://mcp.kuky.solutions'}/guia   ·   comandos sem painel: kukylink ajuda`].join('\n  '));
const WARN_ALL = 'Qualquer IA da sua conta poderá ler, mudar e apagar arquivos e rodar comandos no computador inteiro, sem pedir.';

// Interactive panel: opens with plain "kukylink" on a terminal. Every action is one key.
async function painel() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return status();
  if (!conf().token) return status();
  const rl = await import('node:readline');
  rl.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  let msg = '', ask = null, busy = false;
  // Stopped when the panel opens: offer to start it right away.
  if (!connState().run) ask = {text: C.b('O Kukylink está parado.') + ' Iniciar agora?' + C.b('  [S/n]'), yes: 'start', dflt: true};
  // Menu: arrows + Enter, or the letter of each item. Two screens: home and permissions.
  let screen = 'home', sel = 0;
  const items = () => {
    const c = conf(), run = connState().run;
    if (screen === 'perm') return [
      ['1', 'Edição de arquivos', on(c.allow_write, 'ligada', 'só leitura'), () => { msg = setPerm('allow_write', !c.allow_write); }],
      ['2', 'Comandos no terminal', on(c.allow_commands, 'ligados', 'desligados'), () => { msg = setPerm('allow_commands', !c.allow_commands); }],
      ['3', 'Aprovação de comandos', approvalMode(c) === 'always' ? y('▲ sem pedir') : C.g('● pedir no painel'), () => { msg = setPerm('command_approval', approvalMode(c) === 'always' ? 'ask' : 'always'); }],
      ['4', 'Modo admin', adminMode(c) === 'always' ? y('▲ sempre') : adminMode(c) === 'ask' ? C.g('● com aprovação') : C.d('○ desligado'), () => { msg = setPerm('admin', {off: 'ask', ask: 'always', always: 'off'}[adminMode(c)]); }],
      ['5', 'O site pode mudar', on(c.web_control !== false, 'sim', 'não'), () => { msg = setPerm('web', c.web_control === false); }],
      ['P', 'Voltar ao padrão (seguro)', '', () => { msg = setPerm('padrao'); }],
      ['T', 'Sempre permitir tudo', '', () => { ask = {text: y('Liberar TUDO? ') + WARN_ALL + C.b('  [s/N]'), yes: 'tudo'}; }],
      ['←', 'Voltar', '', () => { screen = 'home'; sel = 2; msg = ''; }]];
    return [
      ['S', run ? 'Parar' : 'Iniciar', run ? C.d('a IA perde o acesso até você iniciar de novo') : C.d('liga a ponte com a sua conta'), () => run ? actions.stop() : actions.start()],
      ['W', 'Abrir o painel no navegador', '', () => { openBrowser(c0().server + '/painel'); msg = C.g('✓ Abrindo ') + c0().server + '/painel'; }],
      ['P', 'Permissões', permSummary(conf()), () => { screen = 'perm'; sel = 0; msg = ''; }],
      ['R', 'Reconectar', '', () => actions.reconnect()],
      ['D', 'Desconectar', '', () => { ask = {text: y('Desconectar?') + ' O Kukylink para e não inicia sozinho até você reconectar.' + C.b('  [s/N]'), yes: 'disconnect'}; }],
      ['L', 'Ver registros', '', () => { const lines = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').slice(-8) : []; msg = C.d(lines.join('\n  ') || '(sem registros)'); }],
      ['U', 'Procurar atualização', '', () => actions.update()],
      ['?', 'Ajuda', '', () => { msg = helpPanel(); }],
      ['Q', 'Sair', '', () => 'quit']];
  };
  const c0 = () => conf();
  // Clickable: no codes to memorise. The row under the cursor/arrow is highlighted; a click or Enter runs it.
  const hi = t => tty ? `\x1b[48;5;236m${t}\x1b[49m` : t;
  const menu = () => items().map(([, label, hint], i) => {
    const cur = i === sel, w = screen === 'perm' ? 26 : 30;
    return cur ? hi(C.o(' ❯ ') + C.b(pad(label, w)) + ' ' + pad(hint || '', 44) + ' ') : '   ' + pad(label, w) + ' ' + (hint || '');
  }).join('\n  ') + '\n\n  ' + C.d('Clique numa opção  ·  ou use ↑↓ e Enter' + (screen === 'perm' ? '  ·  Esc volta' : '  ·  Esc sai'));
  // Yes/No as two clickable buttons under the question.
  const btn = (t, on) => tty ? (on ? `\x1b[48;5;208m\x1b[30m\x1b[1m ${t} \x1b[0m` : `\x1b[48;5;238m ${t} \x1b[0m`) : `[${t}]`;
  const askLine = () => ask.text.replace(/\s*(\x1b\[[0-9;]*m)*\s*\[[sSnN]\/[sSnN]\](\x1b\[[0-9;]*m)*\s*$/, '') + '\n\n  ' + btn('Sim', ask.dflt || ask.focus === 'yes') + '   ' + btn('Não', !ask.dflt && ask.focus !== 'yes');
  let menuTop = 0, askRow = 0;
  // Redraws only when something changed, in place (no full clear), so the panel never flickers.
  let lastFrame = '';
  const draw = () => {
    const head = '\n' + panelText(false) + '\n\n';
    menuTop = head.split('\n').length;                          // 1-based row of the first option
    // Row of the Sim/Não buttons: after the options, the hint and the question (which may wrap on narrow terminals).
    const qLines = ask ? Math.max(1, Math.ceil((vis(ask.text) + 2) / (process.stdout.columns || 80))) : 1;
    askRow = menuTop + items().length + 4 + qLines;
    const frame = head + '  ' + menu() + '\n\n  ' + (ask ? askLine() : msg) + '\n';
    if (frame === lastFrame) return;
    lastFrame = frame;
    process.stdout.write('\x1b[H' + frame.replace(/\n/g, '\x1b[K\n') + '\x1b[J');
  };
  // Own screen, hidden cursor, mouse on (clicks, wheel and hover, SGR coordinates).
  process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[2J\x1b[?1000h\x1b[?1003h\x1b[?1006h');
  const restore = () => process.stdout.write('\x1b[?1000l\x1b[?1003l\x1b[?1006l\x1b[?25h\x1b[?1049l');
  process.on('exit', restore);
  const actions = {
    async start() { msg = C.d('Iniciando…'); draw(); installSelf(); await startBackground(); msg = (await waitConnected()) ? C.g('● Conectado') : C.r('○ Não conectou; veja os logs (L)'); },
    async stop() { msg = C.d('Parando…'); draw(); await stopBackground(); setState({connected: false, stopped: true}); msg = C.d('Parado. Volta sozinho no próximo login, se "Ao ligar" estiver ligado.'); },
    async reconnect() {
      msg = C.d('Reconectando…'); draw(); installSelf();
      if (!autostartOn()) await enableAutostart();
      await stopBackground(); await startBackground();
      msg = (await waitConnected()) ? C.g('● Reconectado') + C.d(' e inicia sozinho ao ligar') : C.r('○ Não conectou; veja os logs (L)');
    },
    async disconnect() {
      msg = C.d('Desconectando…'); draw(); await stopBackground(); await disableAutostart(); setState({connected: false, stopped: true});
      msg = C.d('Desconectado: parado e não inicia sozinho. Para voltar: R (Reconectar).');
    },
    async tudo() { msg = setPerm('tudo') + ' ' + y('Tudo liberado.'); },
    async update() {
      msg = C.d('Procurando versão nova…'); draw();
      const v = await fetchUpdate(conf().server, 8000);
      if (!v) { msg = C.g(`✓ Você já tem a versão mais nova (v${VERSION}).`); return; }
      if (connState().run) { await stopBackground(); await startBackground(); }
      msg = C.g(`✓ Atualizado para v${v}.`) + ' Feche (Q) e abra o painel de novo para ver as novidades.';
    },
  };
  const timer = setInterval(() => { if (!busy) draw(); }, 2000);
  draw();
  await new Promise(resolve => {
    const answer = async yes => { const a = ask; ask = null; if (yes) await actions[a.yes](); else msg = C.d('Cancelado.'); };
    const run = async i => { sel = i; if (await items()[i][3]() === 'quit') resolve(); };
    const guard = async f => { if (busy) return; busy = true; try { await f(); } finally { busy = false; draw(); } };
    // Mouse: parsed before readline sees the bytes, which are then ignored as keys.
    let mouse = false;
    process.stdin.prependListener('data', d => {
      const all = [...String(d).matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)];
      if (!all.length) return;
      mouse = true; setImmediate(() => { mouse = false; });
      for (const [, bs, xs, ys, t] of all) {
        const b = Number(bs), x = Number(xs), row = Number(ys), i = row - menuTop, n = items().length;
        if (ask) {
          if (row === askRow && t === 'M' && b === 0) { const yes = x >= 3 && x <= 7; if (yes || (x >= 11 && x <= 15)) guard(() => answer(yes)); }
          else if (row === askRow && b === 35) { const f = x >= 3 && x <= 7 ? 'yes' : x >= 11 && x <= 15 ? 'no' : ask.focus; if (f !== ask.focus) { ask.focus = f; ask.dflt = f === 'yes'; draw(); } }
          continue;
        }
        if (b === 64 || b === 65) { sel = (sel + (b === 64 ? -1 : 1) + n) % n; draw(); }
        else if (i >= 0 && i < n && b === 35 && sel !== i) { sel = i; draw(); }
        else if (i >= 0 && i < n && b === 0 && t === 'M') guard(() => run(i));
      }
    });
    process.stdin.on('keypress', (str, k = {}) => {
      if (mouse) return;
      const ch = (str || '').toLowerCase();
      if (k.ctrl && k.name === 'c') return resolve();
      guard(async () => {
        if (ask) {
          if (k.name === 'left' || k.name === 'right' || k.name === 'tab') { ask.dflt = !ask.dflt; ask.focus = ask.dflt ? 'yes' : 'no'; return; }
          return answer(ch === 's' || ch === 'y' || (k.name === 'return' && ask.dflt));
        }
        const list = items();
        if (k.name === 'up' || k.name === 'down') { sel = (sel + (k.name === 'up' ? -1 : 1) + list.length) % list.length; return; }
        if (k.name === 'escape' || k.name === 'left' || k.name === 'backspace') { if (screen === 'perm') { screen = 'home'; sel = 2; msg = ''; return; } if (k.name === 'escape') return resolve(); return; }
        const i = k.name === 'return' || k.name === 'right' || ch === ' ' ? sel : list.findIndex(([key]) => key.toLowerCase() === ch || (ch === 'h' && key === '?'));
        if (i >= 0) await run(i);
      });
    });
  });
  clearInterval(timer);
  process.stdin.setRawMode(false); process.stdin.pause();
  restore(); process.off('exit', restore);
  out(panelText() + C.d('\n  Até mais! Abra de novo com: kukylink\n'));
}

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      const boolean = ['somente-leitura', 'sem-comandos'].includes(k);
      flags[k] = v ?? (!boolean && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
    } else pos.push(a);
  }
  return {pos, flags};
}

async function main() {
  const {pos, flags} = parseArgs(process.argv.slice(2));
  // Plain "kukylink" on a terminal opens the panel once this computer is set up; otherwise it installs and pairs.
  const ready = conf().token && conf().ai_token;
  const cmd = (pos[0] || (ready && !Object.keys(flags).length && process.stdin.isTTY && process.stdout.isTTY ? 'painel' : 'remote')).toLowerCase();
  if (await migrateLegacy()) {
    // An old daemon that just self-updated: hand over to the new install and leave.
    if (cmd === 'run') { await startBackground(); await finishLegacy(); process.exit(0); }
    await finishLegacy();
  }
  // Every command first checks for a newer agent (npx may also hand us an old cached copy) and hands over to it.
  if (!['run', 'mcp', 'versao', 'version', '--version', '-v'].includes(cmd) && !ENV('UPDATED') && !ENV('NO_UPDATE')) {
    const server = flags.servidor ? String(flags.servidor).replace(/\/$/, '') : conf().server;
    const v = await fetchUpdate(server, cmd === 'atualizar' || cmd === 'update' ? 8000 : 3000);
    if (v) {
      out(C.d(`  Kukylink atualizado: v${VERSION} -> v${v}`));
      if (readPid() && alive(readPid())) { await stopBackground(); await startBackground(); await waitConnected(8000); } // daemon picks up the new file
      const child = spawn(process.execPath, [INSTALLED, ...process.argv.slice(2)], {stdio: 'inherit', env: {...process.env, KUKYLINK_UPDATED: '1'}});
      return new Promise(res => child.on('exit', code => { process.exitCode = code ?? 0; res(); }));
    }
  }
  switch (cmd) {
    case 'atualizar': case 'update':
      return out(`  ${C.g('✓')} Kukylink v${VERSION}, a versão mais nova.` + (conf().token ? '' : ` Para instalar: ${NPX}`));
    case 'remote': case 'setup': case 'instalar': case 'conectar': case 'parear': return setup(flags);
    case 'run': return daemon();
    case 'ia': case 'ai': return out(conf().ai_token ? aiHelp() : `  A IA deste computador ainda não foi liberada. Rode: ${NPX}`);
    case 'computadores': case 'devices': return callTool('list_devices', {});
    case 'ferramentas': case 'tools': {
      const r = await mcp('tools/list', {});
      return out(r.tools.map(t => `${t.name}: ${t.description}\n    argumentos: ${JSON.stringify(Object.keys(t.inputSchema?.properties || {}))}`).join('\n'));
    }
    case 'chamar': case 'call': {
      if (!pos[1]) return out('  Use: chamar FERRAMENTA \'{"device":"PC","path":"."}\'  (veja: ferramentas)');
      let args = {}; try { args = pos[2] ? JSON.parse(pos[2]) : {}; } catch { return out(C.r('  JSON inválido nos argumentos')); }
      return callTool(pos[1], args);
    }
    case 'rodar': case 'exec': {
      if (!pos[1] || !pos[2]) return out('  Use: rodar NOME-DO-PC "comando"');
      return callTool('run_command', {device: pos[1], command: pos.slice(2).join(' '), ...(flags.pasta ? {cwd: String(flags.pasta)} : {})});
    }
    case 'mcp': return stdioBridge();
    case 'status': return status();
    case 'stop': case 'parar':
      await stopBackground(); setState({connected: false, stopped: true});
      return out('  Kukylink parado. Ele volta sozinho no próximo login; para não voltar use: desinstalar');
    case 'start': case 'iniciar':
      if (!conf().token) return out(`  Ainda não pareado. Rode: ${NPX}`);
      installSelf(); await startBackground();
      return out((await waitConnected()) ? C.g('  ● Conectado') : C.r(`  ○ Não conectou; veja: ${NPX} logs`));
    case 'logs': {
      const lines = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').slice(-40) : ['(sem registros ainda)'];
      return out(lines.join('\n'));
    }
    case 'pasta': {
      if (!pos[1]) return out(`  Pasta atual: ${conf().workspace}\n  Para trocar: ${NPX} pasta /caminho/da/pasta`);
      const c = conf(), dir = expand(pos[1]);
      try { new Workspace(dir); } catch (e) { return out(C.r('  ' + e.message)); }
      c.workspace = dir; saveConf(c);
      if (c.token) { await startBackground(); await waitConnected(); }
      return out(C.g(`  ✓ Pasta agora é ${dir}`));
    }
    case 'edicao': case 'edição': case 'comandos': {
      const key = cmd === 'comandos' ? 'allow_commands' : 'allow_write', c = conf();
      const v = (pos[1] || '').toLowerCase();
      if (!['on', 'off', 'sim', 'nao', 'não'].includes(v)) return out(`  ${cmd}: ${c[key] ? 'ligado' : 'desligado'}  (use: ${cmd} on|off)`);
      c[key] = ['on', 'sim'].includes(v); markDirty(c); saveConf(c);
      return out(C.g(`  ✓ ${cmd} ${c[key] ? 'ligado' : 'desligado'}`) + C.d(' (vale em até 30 segundos)'));
    }
    case 'admin': {
      const c = conf(), v = (pos[1] || '').toLowerCase();
      const map = {on: 'ask', sim: 'ask', pedir: 'ask', off: 'off', nao: 'off', 'não': 'off', sempre: 'always', always: 'always'};
      if (!map[v]) return out(`  Modo admin: ${ADMIN_LABEL[adminMode(c)]}\n\n  ${NPX} admin on       a IA pode pedir o computador inteiro; você aprova cada vez no painel (30 min, padrão)\n  ${NPX} admin sempre   a IA usa o computador inteiro sem pedir\n  ${NPX} admin off      só a pasta compartilhada\n`);
      c.admin = map[v]; markDirty(c); saveConf(c);
      return out(C.g(`  ✓ Modo admin ${ADMIN_LABEL[c.admin]}`) + C.d(' (vale em até 30 segundos)') +
        (c.admin === 'always' ? '\n  ' + C.r('Atenção: qualquer IA da sua conta poderá ler, mudar e apagar arquivos e rodar comandos em todo o computador, sem pedir. Volte com: admin on') : ''));
    }
    case 'painel': case 'menu': case 'panel': return painel();
    case 'aprovacao': case 'aprovação': {
      const v = (pos[1] || '').toLowerCase(), map = {pedir: 'ask', on: 'ask', sempre: 'always', always: 'always', off: 'always'};
      if (!map[v]) return out(`  Aprovação de comandos: ${approvalMode(conf()) === 'always' ? 'sempre permitir' : 'pedir no painel'}\n\n  ${NPX} aprovacao pedir    cada comando é aprovado no painel (padrão)\n  ${NPX} aprovacao sempre   comandos rodam sem pedir\n`);
      return out('  ' + setPerm('command_approval', map[v]) + (map[v] === 'always' ? '\n  ' + y('Comandos da IA vão rodar sem pedir. Volte com: aprovacao pedir') : ''));
    }
    case 'liberar-tudo': case 'liberar': case 'tudo':
      out('  ' + setPerm('tudo')); out('  ' + y('Tudo liberado. ' + WARN_ALL)); return out(C.d(`  Para voltar: ${NPX} padrao`));
    case 'padrao': case 'padrão': case 'restringir':
      return out('  ' + setPerm('padrao') + C.d('  edição e comandos ligados, cada comando e o admin pedem aprovação'));
    case 'controle-remoto': case 'site': {
      const v = (pos[1] || '').toLowerCase();
      if (!['on', 'off'].includes(v)) return out(`  Controle pelo site: ${conf().web_control === false ? 'desligado' : 'ligado'}  (use: site on|off)`);
      return out('  ' + setPerm('web', v === 'on'));
    }
    case 'desinstalar': case 'uninstall': {
      await stopBackground(); await disableAutostart();
      const c = conf(); delete c.token; saveConf(c);
      try { fs.rmSync(APP, {recursive: true, force: true}); } catch {}
      return out(C.g('  ✓ Kukylink removido deste computador.') + ' Sua pasta e seus arquivos continuam onde estão.\n  Remova também o computador no painel: ' + c.server + '/painel');
    }
    case 'versao': case 'version': case '--version': case '-v': return out(VERSION);
    default: {
      const row = (a, b) => `  ${C.o(pad(a, 24))} ${b}`;
      out(`\n  ${C.o(C.b('kukylink'))} ${C.d('v' + VERSION)}  ${C.d('·')}  use: ${C.d(NPX)} <comando>  ${C.d('(ou só "kukylink <comando>")')}\n`);
      out(C.b('  Básico')); [['(nada)', 'abre o painel (ou instala e pareia, na primeira vez)'], ['painel', 'painel interativo: conexão, permissões, logs'], ['instalar', 'pareia de novo / repara a instalação'], ['status', 'mostra se está conectado'],
        ['stop | start', 'para / inicia'], ['logs', 'últimos registros'], ['pasta DIR', 'troca a pasta da IA'], ['atualizar', 'instala a versão mais nova agora'], ['desinstalar', 'remove deste computador']].forEach(r => out(row(...r)));
      out(C.b('\n  Permissões')); [['edicao on|off', 'deixa a IA criar e mudar arquivos'], ['comandos on|off', 'deixa a IA rodar comandos'], ['aprovacao pedir|sempre', 'pedir cada comando no painel, ou sempre permitir'],
        ['admin on|sempre|off', 'computador inteiro: com aprovação, sempre, ou nunca'], ['liberar-tudo', y('sempre permitir tudo (sem pedir)')], ['padrao', 'volta ao padrão seguro'], ['site on|off', 'deixa ou não o site mudar estas permissões']].forEach(r => out(row(...r)));
      out(C.b('\n  IA deste computador')); [['computadores', 'lista os computadores da conta'], ['rodar PC "comando"', 'roda um comando em outro computador'], ['ferramentas | chamar', 'todas as ferramentas do Kukylink'], ['mcp', 'servidor MCP local (stdio)']].forEach(r => out(row(...r)));
      out(C.d('\n  Opções da instalação: --pasta DIR  --somente-leitura  --sem-comandos  --servidor URL'));
      out(`  ${C.d('Primeira vez? Guia simples:')} ${(conf().server || 'https://mcp.kuky.solutions')}/guia\n`);
    }
  }
}

main().catch(e => { log('erro: ' + (e.stack || e.message)); console.error(C.r('\n  Erro: ' + (e.message || e))); process.exit(1); });
