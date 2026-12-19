import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod/v4';
import {db} from './db.mjs';
import {dispatch, presence, requestAdmin, endAdmin, adminStatus, trustStatus} from './hub.mjs';
import {notify, getUserSec} from './security.mjs';
import {BASE} from './session.mjs';

import {VERSION} from './version.mjs';
import {gateCall} from './plans.mjs';
const text = (t, isError = false) => ({content: [{type: 'text', text: t}], ...(isError ? {isError: true} : {})});

function devicesOf(user) {
  return db.prepare('SELECT id, name, os, last_seen, agent, legacy FROM devices WHERE user_id=? ORDER BY created_at').all(user.id)
    .map(d => ({...d, ...presence(d.id)}));
}

// Picks the target device: explicit id/name, else the only online one.
function pick(user, ref) {
  const all = devicesOf(user);
  if (!all.length) return {error: `Nenhum computador conectado a esta conta. Instale o Kukylink no computador (${BASE}/baixar) e aprove o código.`};
  if (ref) {
    const r = String(ref).toLowerCase();
    const d = all.find(d => d.id === ref) || all.find(d => d.name.toLowerCase() === r);
    if (!d) return {error: `Computador "${ref}" não encontrado. Use list_devices para ver os nomes.`};
    // refused here, before the plan counts the call
    return d.paused ? {error: `O computador "${d.name}" está pausado no painel. O dono pode religar em mcp.kuky.solutions/painel.`} : {d};
  }
  const on = all.filter(d => d.online && !d.paused);
  if (on.length === 1) return {d: on[0]};
  if (!on.length) return {error: all.some(d => d.online && d.paused) ? 'Os computadores online estão pausados no painel. O dono pode religar em mcp.kuky.solutions/painel.' : 'Nenhum computador online agora. Verifique se o Kukylink está rodando no computador.'};
  return {error: 'Há mais de um computador online. Informe "device" com o nome: ' + on.map(d => d.name).join(', ')};
}

// Credentials and keys are never readable, writable or searchable through Kukylink, whatever the folder.
const SECRET = [
  /(^|\/)\.env(\.[^/]*)?$/i, /(^|\/)\.(ssh|gnupg|aws|azure|kube|docker)(\/|$)/i, /(^|\/)\.config\/(gcloud|gh)(\/|$)/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/i, /\.(pem|key|p12|pfx|jks|keystore|kdbx|ovpn|asc|gpg)$/i,
  /(^|\/)\.(npmrc|pypirc|netrc|git-credentials|pgpass)$/i, /(^|\/)credentials(\.[a-z]+)?$/i,
  /(^|\/)(secrets?|tokens?)\.(json|ya?ml|toml|txt)$/i, /(^|\/)(Login Data|Cookies|Web Data|key[34]\.db|logins\.json)$/i,
  /(^|\/)\.kukylink(\/|$)/i, /(^|\/)\.drippy(\/|$)/i
];
export const isSecretPath = p => typeof p === 'string' && SECRET.some(rx => rx.test(p.replaceAll('\\', '/').replace(/\/+$/, '')));

const device = z.string().max(100).optional().describe('Computer name or id (see list_devices). Optional when only one computer is online.');
const path = z.string().max(1024);
const rel = 'Path relative to the shared folder ("." is the shared folder itself).';

// [name, title, description, input schema, options]. Each operation is its own tool so its effect is explicit.
const TOOLS = [
  ['list_directory', 'List folder',
    'List the files and subfolders (with size and modification date) of a folder inside the shared folder of the user\'s computer. Read-only.',
    {path: path.default('.').describe(rel)}, {ro: true}],
  ['read_file', 'Read file',
    'Read a text file (up to 256 KB per call; use offset/limit, in lines, for larger files) or an image (png, jpg, gif, webp up to 4 MB) from the shared folder. Read-only. Credential files such as .env or private keys are always refused.',
    {path: path.describe(rel), offset: z.number().int().min(0).optional().describe('First line to return (0 = start).'),
      limit: z.number().int().min(1).max(20000).optional().describe('Number of lines to return.')}, {ro: true}],
  ['file_info', 'File details', 'Show the type, size and dates of one file or folder in the shared folder. Read-only.', {path: path.describe(rel)}, {ro: true}],
  ['search_files', 'Find files by name',
    'Find files in the shared folder whose name matches a glob pattern (e.g. "*.pdf", "**/report*"). Returns up to 500 relative paths. Read-only.',
    {pattern: z.string().min(1).max(200), path: path.default('.').describe('Folder to search in. ' + rel)}, {ro: true}],
  ['grep', 'Search text in files',
    'Search for a text (or regular expression) inside the text files of the shared folder. Returns file, line number and the matching line, up to 300 matches. Read-only.',
    {query: z.string().min(1).max(500), path: path.default('.').describe('Folder or file to search in. ' + rel), regex: z.boolean().default(false),
      case_sensitive: z.boolean().default(false)}, {ro: true}],
  ['write_file', 'Write file',
    'Create a text file, or replace the whole content of an existing one, in the shared folder. Overwrites without keeping the old content. Only works if the owner enabled editing on that computer.',
    {path: path.describe(rel), content: z.string().max(2_000_000)}, {need: 'write', destructive: true}],
  ['edit_file', 'Edit file',
    'Replace an exact piece of text in a file of the shared folder. old_text must appear exactly once unless replace_all is true. Changes the file in place. Only works if the owner enabled editing.',
    {path: path.describe(rel), old_text: z.string().min(1).max(500_000), new_text: z.string().max(500_000), replace_all: z.boolean().default(false)},
    {need: 'write', destructive: true}],
  ['create_directory', 'Create folder', 'Create a folder (and any missing parent folders) in the shared folder. Never changes existing files. Only works if the owner enabled editing.',
    {path: path.describe(rel)}, {need: 'write'}],
  ['move_path', 'Move or rename',
    'Move or rename a file or folder inside the shared folder. Fails if the destination already exists. Only works if the owner enabled editing.',
    {from: path.describe(rel), to: path.describe(rel)}, {need: 'write', destructive: true}],
  ['delete_path', 'Move to trash',
    'Remove a file or folder from its place by moving it to the Kukylink trash (.kukylink-lixeira) inside the shared folder, where the user can restore it. Only works if the owner enabled editing.',
    {path: path.describe(rel)}, {need: 'write', destructive: true}],
];
const RUN_COMMAND = ['run_command', 'Run terminal command',
  'Run one terminal command in the shared folder of the user\'s computer. Unless this connection has full access (the AI key of a paired computer), nothing runs until the owner approves this exact command in the Kukylink dashboard. Times out after 2 minutes.',
  {command: z.string().min(1).max(4000), cwd: path.default('.').describe('Subfolder to run in. ' + rel)},
  {need: 'commands', destructive: true, open: true, timeout: 180_000}];

const PATH_ARGS = ['path', 'from', 'to', 'cwd'];
// Schemas with .describe() must be created once: zod keeps every described schema in a global registry that never shrinks,
// so creating one inside buildServer (once per MCP request) leaked about 14 KB per request.
const ADMIN_REASON = z.string().min(3).max(500).describe('What you need admin mode for, shown to the owner.');
const ADMIN_ARG = z.boolean().default(false).describe('Admin mode: act on the whole computer instead of the shared folder (absolute paths allowed; terminal commands run without per-command approval). Needs start_admin_mode first unless the owner set admin mode to always.');

// advanced=true adds run_command (personal clients at /mcp/avancado); the public /mcp exposes only file tools.
export function buildServer(user, {advanced = false} = {}) {
  const s = new McpServer({name: 'kukylink', title: 'Kukylink', version: VERSION}, {
    instructions: 'Kukylink gives access to folders the user chose to share on their own computers. Call list_devices to see which computers are online. ' +
      'Paths are relative to the shared folder. Editing works only where the owner enabled it' + (advanced ? '; terminal commands need the owner\'s approval in the dashboard.' : '.') +
      ' To work outside the shared folder (the whole computer), call start_admin_mode: the owner approves it, then pass admin=true to the tools for 30 minutes. Call end_admin_mode when done.'
  });

  s.registerTool('list_devices', {
    title: 'List computers',
    description: 'List the computers paired with this Kukylink account: whether each is online, the name of its shared folder, and whether editing is allowed. Read-only.',
    inputSchema: {}, annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true}
  }, async () => {
    const g = gateCall(user.id);
    if (g.block) return text(g.block, true);
    const list = devicesOf(user).map(d => ({
      nome: d.name, id: d.id, sistema: d.os || null, online: d.online, pausado: d.paused, pasta: d.workspace,
      pode_editar: !!d.caps.write, ...(advanced ? {pode_executar_comandos: !!d.caps.commands} : {}),
      modo_admin: {off: 'desligado', ask: 'com aprovação', always: 'sempre ligado'}[d.caps.admin || 'off'],
      admin_ativo_ate: adminStatus(d.id) ? new Date(adminStatus(d.id)).toISOString() : null,
      comandos_liberados_ate: trustStatus(d.id) ? new Date(trustStatus(d.id)).toISOString() : null,
      visto_por_ultimo: d.last_seen ? new Date(d.last_seen).toISOString() : null
    }));
    return text((list.length ? JSON.stringify(list, null, 2) : `Nenhum computador conectado. Instale o Kukylink: ${BASE}/baixar`) + (g.note || ''));
  });

  for (const [name, title, description, schema, o] of advanced ? [...TOOLS, RUN_COMMAND] : TOOLS) {
    s.registerTool(name, {
      title, description, inputSchema: {device, ...schema, admin: ADMIN_ARG},
      annotations: {readOnlyHint: !!o.ro, destructiveHint: !!o.destructive, openWorldHint: !!o.open, idempotentHint: !!o.ro}
    }, async ({device: ref, admin = false, ...args}) => {
      if (name !== 'run_command' && PATH_ARGS.some(k => isSecretPath(args[k])))
        return text('Por segurança, o Kukylink não acessa arquivos de senhas, chaves ou credenciais (.env, chaves SSH, certificados etc.).', true);
      const p = pick(user, ref);
      if (p.error) return text(p.error, true);
      const g = gateCall(user.id);
      if (g.block) return text(g.block, true);
      if (p.d.legacy && !['list_directory', 'read_file'].includes(name))
        return text(`"${p.d.name}" usa o agente antigo, que só lista e lê arquivos. Atualize o Kukylink nesse computador.`, true);
      if (admin && p.d.legacy) return text(`"${p.d.name}" usa o agente antigo, sem modo admin. Atualize o Kukylink nesse computador.`, true);
      const r = await dispatch(user, p.d.id, name, args, {timeout: o.timeout || 45_000, need: o.need, admin});
      if (r.ok && r.kind === 'image' && r.mime?.startsWith('image/'))
        return {content: [{type: 'image', data: r.output, mimeType: r.mime}, ...(g.note ? [{type: 'text', text: g.note.trim()}] : [])]};
      return text((r.output || (r.ok ? 'OK' : 'Falhou')) + (g.note || ''), !r.ok);
    });
  }
  {
    s.registerTool('start_admin_mode', {
      title: 'Ask for admin mode',
      description: 'Ask the owner to let this AI work on the whole computer (outside the shared folder, commands without per-command approval) for 30 minutes. ' +
        'The owner is notified and approves in the Kukylink dashboard; this call waits up to 3 minutes for the answer. Explain in reason what you need to do.',
      inputSchema: {device, reason: ADMIN_REASON},
      annotations: {readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true}
    }, async ({device: ref, reason}) => {
      const p = pick(user, ref);
      if (p.error) return text(p.error, true);
      if (p.d.legacy) return text(`"${p.d.name}" usa o agente antigo, sem modo admin.`, true);
      const r = await requestAdmin(user, p.d.id, reason, {onAsk: d => notify(getUserSec(user.id), `Kukylink: a IA pediu modo admin em "${d.name}"`,
        `Uma IA conectada à sua conta pediu acesso ao computador inteiro "${d.name}" por 30 minutos.\nMotivo: ${reason}\nAprove ou recuse em ${BASE}/painel (o pedido expira em 3 minutos). Se não foi você, recuse e apague as chaves de acesso.`)});
      return text(r.output, !r.ok);
    });
    s.registerTool('end_admin_mode', {
      title: 'End admin mode',
      description: 'End the admin session on a computer: the AI goes back to the shared folder only.',
      inputSchema: {device}, annotations: {readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true}
    }, async ({device: ref}) => {
      const p = pick(user, ref);
      if (p.error) return text(p.error, true);
      return text(endAdmin(user.id, p.d.id) ? `Modo admin encerrado em "${p.d.name}".` : `Não havia sessão admin ativa em "${p.d.name}".`);
    });
  }
  return s;
}
