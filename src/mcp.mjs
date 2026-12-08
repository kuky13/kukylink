import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod/v4';
import {db} from './db.mjs';
import {dispatch, presence} from './hub.mjs';

const VERSION = '2.0.0';
const text = (t, isError = false) => ({content: [{type: 'text', text: t}], ...(isError ? {isError: true} : {})});

function devicesOf(user) {
  return db.prepare('SELECT id, name, os, last_seen, agent, legacy FROM devices WHERE user_id=? ORDER BY created_at').all(user.id)
    .map(d => ({...d, ...presence(d.id)}));
}

// Picks the target device: explicit id/name, else the only online one.
function pick(user, ref) {
  const all = devicesOf(user);
  if (!all.length) return {error: 'Nenhum computador conectado a esta conta. Instale o app Drippy em https://mcp.kuky.solutions/baixar e pareie o computador.'};
  if (ref) {
    const r = String(ref).toLowerCase();
    const d = all.find(d => d.id === ref) || all.find(d => d.name.toLowerCase() === r);
    return d ? {d} : {error: `Computador "${ref}" não encontrado. Use list_devices para ver os nomes.`};
  }
  const on = all.filter(d => d.online);
  if (on.length === 1) return {d: on[0]};
  if (!on.length) return {error: 'Nenhum computador online agora. Abra o app Drippy no computador e clique em Conectar.'};
  return {error: 'Há mais de um computador online. Informe "device" com o nome: ' + on.map(d => d.name).join(', ')};
}

const device = z.string().max(100).optional().describe('Nome ou ID do computador. Opcional quando só um está online.');
const path = z.string().max(1024);

const TOOLS = [
  ['list_directory', 'Lista arquivos e pastas (com tamanho e data) dentro da pasta compartilhada do computador.',
    {path: path.default('.').describe('Caminho relativo à pasta compartilhada. "." é a raiz.')}, {ro: true}],
  ['read_file', 'Lê um arquivo de texto (até 256 KB por chamada; use offset/limit em linhas para arquivos grandes) ou uma imagem (png, jpg, gif, webp até 4 MB).',
    {path, offset: z.number().int().min(0).optional().describe('Primeira linha (0 = início).'), limit: z.number().int().min(1).max(20000).optional().describe('Quantidade de linhas.')}, {ro: true}],
  ['file_info', 'Mostra tipo, tamanho e datas de um arquivo ou pasta.', {path}, {ro: true}],
  ['search_files', 'Procura arquivos pelo nome usando padrão glob (ex.: "*.pdf", "**/relatorio*").',
    {pattern: z.string().max(200), path: path.default('.')}, {ro: true}],
  ['grep', 'Procura um texto dentro dos arquivos de texto da pasta compartilhada. Retorna arquivo, linha e trecho.',
    {query: z.string().min(1).max(500), path: path.default('.'), regex: z.boolean().default(false), case_sensitive: z.boolean().default(false)}, {ro: true}],
  ['write_file', 'Cria ou substitui um arquivo de texto. Requer que o computador permita edição.',
    {path, content: z.string().max(2_000_000)}, {need: 'write'}],
  ['edit_file', 'Substitui um trecho exato de texto em um arquivo. old_text precisa aparecer uma única vez (ou use replace_all). Requer permissão de edição.',
    {path, old_text: z.string().min(1).max(500_000), new_text: z.string().max(500_000), replace_all: z.boolean().default(false)}, {need: 'write'}],
  ['create_directory', 'Cria uma pasta (e as intermediárias). Requer permissão de edição.', {path}, {need: 'write'}],
  ['move_path', 'Move ou renomeia um arquivo ou pasta dentro da pasta compartilhada. Requer permissão de edição.',
    {from: path, to: path}, {need: 'write'}],
  ['delete_path', 'Envia um arquivo ou pasta para a lixeira do Drippy (.drippy-lixeira), recuperável. Requer permissão de edição.',
    {path}, {need: 'write', destructive: true}],
  ['run_command', 'Executa um comando de terminal na pasta compartilhada. O dono do computador precisa aprovar cada comando na tela. Timeout de 2 minutos.',
    {command: z.string().min(1).max(4000), cwd: path.default('.').describe('Subpasta onde executar.')}, {need: 'commands', destructive: true, timeout: 180_000}],
];

export function buildServer(user) {
  const s = new McpServer({name: 'drippy', version: VERSION}, {
    instructions: 'Drippy dá acesso a pastas que o usuário compartilhou nos próprios computadores. Use list_devices para ver quais estão online. ' +
      'Caminhos são sempre relativos à pasta compartilhada. Edição e comandos só funcionam se o usuário tiver ativado essas opções no app.'
  });

  s.registerTool('list_devices', {
    title: 'Listar computadores',
    description: 'Lista os computadores da sua conta, se estão online, a pasta compartilhada e as permissões (edição, comandos).',
    inputSchema: {}, annotations: {readOnlyHint: true, openWorldHint: false}
  }, async () => {
    const list = devicesOf(user).map(d => ({
      nome: d.name, id: d.id, sistema: d.os || null, online: d.online, pasta: d.workspace,
      pode_editar: !!d.caps.write, pode_executar_comandos: !!d.caps.commands,
      visto_por_ultimo: d.last_seen ? new Date(d.last_seen).toISOString() : null
    }));
    return text(list.length ? JSON.stringify(list, null, 2) : 'Nenhum computador conectado. Instale o app em https://mcp.kuky.solutions/baixar');
  });

  for (const [name, description, schema, o] of TOOLS) {
    s.registerTool(name, {
      description, inputSchema: {device, ...schema},
      annotations: {readOnlyHint: !!o.ro, destructiveHint: !!o.destructive, idempotentHint: !!o.ro, openWorldHint: false}
    }, async ({device: ref, ...args}) => {
      const p = pick(user, ref);
      if (p.error) return text(p.error, true);
      if (p.d.legacy && !['list_directory', 'read_file'].includes(name))
        return text(`"${p.d.name}" usa o agente antigo, que só lista e lê arquivos. Atualize o app Drippy nesse computador.`, true);
      const r = await dispatch(user, p.d.id, name, args, {timeout: o.timeout || 45_000, need: o.need});
      if (r.ok && r.kind === 'image' && r.mime?.startsWith('image/'))
        return {content: [{type: 'image', data: r.output, mimeType: r.mime}]};
      return text(r.output || (r.ok ? 'OK' : 'Falhou'), !r.ok);
    });
  }
  return s;
}
