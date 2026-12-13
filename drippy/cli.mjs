#!/usr/bin/env node
// drippybot: control Drippy from the VPS terminal. Talks to the local brain (127.0.0.1:18792) and the Discord bot
// (127.0.0.1:18791) with their token files, so only someone with access to this machine can use it.
//   drippybot                 panel (refreshes; q to quit)
//   drippybot conectar        choose the AI (codex, claude or api) and test it
//   drippybot modelo [nome]   list or choose the model
//   drippybot canal [nome]    channel where she answers everything
//   drippybot limites         see and change limits
//   drippybot personalidade   edit the bible in your editor
//   drippybot testar "oi"     ask her something
//   drippybot logs            last answers and errors
//   drippybot pausar | ligar
//   drippybot montar-servidor build or update the Discord server
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawnSync} from 'node:child_process';

const BRAIN = process.env.DRIPPY_URL || 'http://127.0.0.1:18792';
const DC = process.env.KUKYLINK_DC_URL || 'http://127.0.0.1:18791';
const BT = process.env.DRIPPY_TOKEN_FILE || '/var/lib/drippybot/token';
const DT = process.env.KUKYLINK_DC_TOKEN_FILE || '/var/lib/kukylink-dc/token';
const SITE = process.env.DRIPPY_SITE || 'https://mcp.kuky.solutions';
const tty = process.stdout.isTTY;
const C = {o: s => tty ? `\x1b[38;5;208m${s}\x1b[0m` : s, g: s => tty ? `\x1b[32m${s}\x1b[0m` : s, r: s => tty ? `\x1b[31m${s}\x1b[0m` : s,
  y: s => tty ? `\x1b[33m${s}\x1b[0m` : s, b: s => tty ? `\x1b[1m${s}\x1b[0m` : s, d: s => tty ? `\x1b[2m${s}\x1b[0m` : s};
const out = (...a) => console.log(...a);
const vis = s => s.replace(/\x1b\[[\d;]*m/g, '').length;
const pad = (t, n) => t + ' '.repeat(Math.max(0, n - vis(t)));
const die = m => { out(C.r('✖ ' + m)); process.exit(1); };

function token(f) {
  try { return fs.readFileSync(f, 'utf8').trim(); }
  catch (e) { throw new Error(e.code === 'EACCES' ? `sem permissão para ler ${f} (rode como o usuário kuky ou com sudo)` : `serviço não instalado (${f} não existe)`); }
}
async function call(base, tf, method, p, body, timeout = 10000) {
  let r;
  try { r = await fetch(base + p, {method, headers: {Authorization: 'Bearer ' + token(tf), 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout)}); }
  catch (e) { throw new Error(/abort|timeout/i.test(e.name + e.message) ? 'demorou demais' : 'serviço fora do ar'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
const brain = (m, p, b, t) => call(BRAIN, BT, m, p, b, t);
const dc = (m, p, b, t) => call(DC, DT, m, p, b, t);
const ask = q => new Promise(ok => { const rl = readline.createInterface({input: process.stdin, output: process.stdout}); rl.question(q, a => { rl.close(); ok(a.trim()); }); });
function askHidden(q) {
  return new Promise(ok => {
    process.stdout.write(q); let s = '';
    const stdin = process.stdin; stdin.setRawMode?.(true); stdin.resume(); stdin.setEncoding('utf8');
    const on = c => {
      if (c === '\r' || c === '\n' || c === '\u0004') { stdin.setRawMode?.(false); stdin.pause(); stdin.off('data', on); process.stdout.write('\n'); ok(s); }
      else if (c === '\u0003') process.exit(1);
      else if (c === '\u007f') s = s.slice(0, -1); else s += c;
    };
    stdin.on('data', on);
  });
}
const ago = t => { const m = Math.round((Date.now() - t) / 60e3); return m < 1 ? 'agora' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };
const LIM = {perUserHour: 'por pessoa / hora', perUserDay: 'por pessoa / dia', totalDay: 'total por dia', maxChars: 'tamanho da pergunta'};

async function panelText() {
  let b, d, bErr, dErr;
  try { b = await brain('GET', '/status'); } catch (e) { bErr = e.message; }
  try { d = await dc('GET', '/status'); } catch (e) { dErr = e.message; }
  const L = [];
  L.push('', `  ${C.o('●')} ${C.b('Drippy')} ${C.d('· drippybot · ' + SITE + '/drippy')}`, '');
  const row = (k, v) => L.push(`  ${pad(C.b(k), 16)}${v}`);
  row('Discord', dErr ? C.r('✖ ' + dErr) : d.state === 'open' ? C.g('● online') + C.d(`  ${d.tag || ''}${d.guildName ? ' · ' + d.guildName : ''}`) : C.y('● ' + d.state + (d.error ? ' · ' + d.error : '')));
  if (d?.limitedIntents) row('', C.y('⚠ ligue Message Content e Server Members no Developer Portal'));
  if (d?.community) row('Servidor', d.community.ready ? C.g('montado') + C.d(` · ${d.community.openTickets} ticket(s) aberto(s)${d.community.invite ? ' · ' + d.community.invite : ''}`) : C.y('não montado') + C.d('  (drippybot montar-servidor)'));
  if (bErr) { row('Cérebro', C.r('✖ ' + bErr)); return L.join('\n'); }
  const c = b.conf;
  row('Cérebro', c.paused ? C.y('⏸ pausada') : C.g('● respondendo'));
  row('IA', `${C.o(c.backend)} ${C.d('·')} ${c.model || C.d('modelo padrão')} ${C.d('· pensa: ' + c.effort)}${c.backend === 'codex' ? (b.codexLogged ? C.g('  ✓ logado') : C.r('  ✖ rode: codex login')) : ''}${c.backend === 'api' ? (b.apiKeySet ? C.g('  ✓ chave') : C.r('  ✖ sem chave')) : ''}`);
  row('Canal', '#' + c.channel + C.d('  (nos outros, só quando mencionada)'));
  row('Limites', Object.entries(LIM).map(([k, n]) => `${n}: ${c.limits[k] ? C.b(c.limits[k]) : C.d('sem limite')}`).join(C.d(' · ')));
  row('Hoje', `${C.b(b.today.total)} mensagens${b.today.avgMs ? C.d(` · média ${(b.today.avgMs / 1000).toFixed(1)} s`) : ''}${C.d(` · fila ${b.queue.running}/${c.concurrency}${b.queue.waiting ? ' +' + b.queue.waiting : ''} · total ${b.allTime}`)}`);
  row('Bíblia', b.bibleCustom ? C.g('personalizada') : C.y('rascunho padrão') + C.d('  (drippybot personalidade)'));
  if (b.today.top.length) row('Quem mais fala', b.today.top.slice(0, 4).map(u => `${u.name || u.id} ${C.d(u.n)}`).join(C.d(' · ')));
  if (b.errors[0]) row('Último erro', C.r(b.errors[0].msg.slice(0, 80)) + C.d(' · ' + ago(b.errors[0].t)));
  if (b.recent[0]) row('Última resposta', C.d(`${ago(b.recent[0].t)} · ${b.recent[0].user}: `) + b.recent[0].a.replace(/\s+/g, ' ').slice(0, 70));
  L.push('', C.d('  conectar · modelo · canal · limites · personalidade · testar · logs · pausar · ligar · visual · montar-servidor'), '');
  return L.join('\n');
}

const cmds = {
  async painel() {
    if (!tty) return out(await panelText());
    const draw = async () => { const t = await panelText(); process.stdout.write('\x1b[2J\x1b[H' + t + C.d('\n  atualiza a cada 5 s · q para sair\n')); };
    await draw(); const iv = setInterval(draw, 5000);
    process.stdin.setRawMode?.(true); process.stdin.resume();
    process.stdin.on('data', k => { if (['q', 'Q', '\u0003', '\u001b'].includes(String(k))) { clearInterval(iv); process.stdin.setRawMode?.(false); out(''); process.exit(0); } });
  },
  async conectar() {
    const b = await brain('GET', '/status');
    out(`\n  Qual IA a Drippy vai usar? ${C.d('(agora: ' + b.conf.backend + ')')}\n  ${C.o('1')} Codex  ${C.d('usa a conta do ChatGPT logada nesta VPS (codex login)')}\n  ${C.o('2')} Claude ${C.d('usa o Claude Code logado nesta VPS (claude)')}\n  ${C.o('3')} API    ${C.d('qualquer API compatível com OpenAI (URL + chave)')}`);
    const n = await ask('\n  Escolha [1]: ') || '1';
    const backend = {1: 'codex', 2: 'claude', 3: 'api'}[n]; if (!backend) die('Opção inválida.');
    const patch = {backend};
    if (backend === 'codex' && !b.codexLogged) out(C.y('\n  O Codex não está logado. Rode ') + C.b('codex login') + C.y(' e depois teste com ') + C.b('drippybot testar "oi"'));
    if (backend === 'api') {
      patch.api = {url: await ask(`  Endereço ${C.d('(ex.: https://api.openai.com/v1)')}: `) || b.conf.api.url, model: await ask('  Modelo: ') || b.conf.api.model};
      const k = await askHidden(`  Chave ${C.d(b.apiKeySet ? '(Enter mantém a atual)' : '(não aparece na tela)')}: `);
      if (k) await brain('POST', '/api-key', {key: k});
    }
    await brain('POST', '/config', patch);
    out(C.g(`\n  ✓ Drippy agora usa ${backend}.`) + ' Testando...');
    await cmds.testar('Oi Drippy! Se apresenta em uma frase.');
  },
  async modelo(name) {
    const b = await brain('GET', '/status');
    if (name) { await brain('POST', '/config', {model: name === 'padrao' || name === 'padrão' ? '' : name}); return out(C.g(`✓ Modelo: ${name}`)); }
    out(`\n  Modelo atual: ${C.b(b.conf.model || 'padrão da IA')}\n`);
    b.models.forEach((m, i) => out(`  ${C.o(String(i + 1).padStart(2))} ${pad(m.name, 22)} ${C.d(m.slug)}`));
    const a = await ask(`\n  Número, nome do modelo ou Enter para manter ${C.d('(padrao = padrão da IA)')}: `);
    if (!a) return;
    const m = /^\d+$/.test(a) ? b.models[Number(a) - 1]?.slug : a;
    if (!m) die('Número inválido.');
    await brain('POST', '/config', {model: m === 'padrao' ? '' : m}); out(C.g(`✓ Modelo: ${m}`));
  },
  async canal(name) {
    const n = name || await ask('  Nome do canal onde ela responde tudo (sem #): ');
    if (n) { await brain('POST', '/config', {channel: n}); out(C.g('✓ Canal: #' + n.replace(/^#/, ''))); }
  },
  async limites() {
    const b = await brain('GET', '/status'), lim = {};
    out(C.d('\n  Enter mantém · 0 = sem limite · entre parênteses o sugerido\n'));
    for (const [k, n] of Object.entries(LIM)) { const a = await ask(`  ${pad(n, 22)} [${b.conf.limits[k] || 'sem limite'}] (${b.suggested[k]}): `); if (a !== '') lim[k] = Number(a) || 0; }
    const conc = await ask(`  ${pad('conversas ao mesmo tempo', 22)} [${b.conf.concurrency}] (1 a 4): `);
    await brain('POST', '/config', {limits: lim, ...(conc ? {concurrency: Number(conc)} : {})}); out(C.g('✓ Limites salvos.'));
  },
  async personalidade() {
    const cur = await brain('GET', '/biblia');
    const f = path.join(os.tmpdir(), `drippy-biblia-${process.pid}.md`);
    fs.writeFileSync(f, cur.text, {mode: 0o600});
    const ed = process.env.VISUAL || process.env.EDITOR || (spawnSync('which', ['nano']).status === 0 ? 'nano' : 'vi');
    spawnSync(ed, [f], {stdio: 'inherit'});
    const t = fs.readFileSync(f, 'utf8'); fs.rmSync(f, {force: true});
    if (t === cur.text) return out(C.d('Nada mudou.'));
    await brain('POST', '/biblia', {text: t}); out(C.g('✓ Bíblia salva. Ela já fala assim na próxima mensagem.'));
  },
  async testar(...words) {
    const text = words.join(' ') || await ask('  Mensagem: ');
    if (tty) process.stdout.write(C.d('  pensando...'));
    const r = await brain('POST', '/chat', {kind: 'test', user: {id: 'terminal', name: os.userInfo().username}, text}, 160e3);
    if (tty) process.stdout.write('\r\x1b[K');
    out(`\n  ${C.o('Drippy')} ${C.d(`(${(r.ms / 1000).toFixed(1)} s${r.usage?.input_tokens ? ` · ${r.usage.input_tokens} tokens de entrada` : ''})`)}\n`);
    out(r.reply.split('\n').map(l => '  ' + l).join('\n') + '\n');
  },
  async logs() {
    const b = await brain('GET', '/status');
    out(C.b('\n  Últimas respostas\n'));
    for (const r of b.recent.slice(0, 15)) out(`  ${C.d(pad(ago(r.t), 7))} ${C.o(pad((r.user || r.kind).slice(0, 14), 15))} ${r.q.replace(/\s+/g, ' ').slice(0, 50)}\n  ${' '.repeat(23)}${C.d('→ ' + r.a.replace(/\s+/g, ' ').slice(0, 90))}`);
    if (!b.recent.length) out(C.d('  nada ainda'));
    out(C.b('\n  Erros\n'));
    for (const e of b.errors.slice(0, 10)) out(`  ${C.d(pad(ago(e.t), 7))} ${C.r(e.msg.slice(0, 110))}`);
    if (!b.errors.length) out(C.d('  nenhum'));
    out('');
  },
  async pausar() { await brain('POST', '/config', {paused: true}); out(C.y('⏸ Drippy pausada: não responde conversas nem tickets (códigos e avisos continuam).')); },
  async ligar() { await brain('POST', '/config', {paused: false}); out(C.g('● Drippy respondendo de novo.')); },
  async 'montar-servidor'() {
    if (tty) process.stdout.write(C.d('  montando (pode levar 1 minuto)...'));
    const r = await dc('POST', '/setup', {base: SITE}, 180e3);
    if (tty) process.stdout.write('\r\x1b[K');
    out(r.log.length ? C.g('✓ Feito: ') + r.log.join(', ') : C.g('✓ O servidor já estava completo.'));
    if (r.invite) out('  Convite: ' + C.b(r.invite));
  },
  async visual() {
    const r = await dc('POST', '/look', {}, 30e3);
    out(C.g('✓ Visual novo: ') + r.avatar.replace(/\.\w+$/, '').replace('--', ' no fundo ') + C.d(`  (próxima troca sozinha: ${new Date(r.next).toLocaleString('pt-BR', {timeZone: 'America/Sao_Paulo'})})`));
  },
  ajuda() {
    out(`\n  ${C.b('drippybot')} ${C.d('controla a Drippy (Discord + IA) pelo terminal')}\n`);
    for (const [c, d] of [['', 'painel ao vivo'], ['conectar', 'escolher a IA: codex, claude ou api'], ['modelo [nome]', 'listar ou escolher o modelo'], ['canal [nome]', 'canal onde ela responde tudo'],
      ['limites', 'mensagens por pessoa, por dia, tamanho'], ['personalidade', 'editar a bíblia dela'], ['testar "texto"', 'perguntar algo'], ['logs', 'últimas respostas e erros'],
      ['pausar · ligar', 'parar ou voltar a responder'], ['visual', 'trocar agora a foto e o banner do bot'], ['montar-servidor', 'criar canais, cargos, regras e tickets no Discord']]) out(`  ${pad(C.o('drippybot ' + c), 34)}${C.d(d)}`);
    out(`\n  Também pelo site: ${SITE}/drippy\n`);
  }
};
const alias = {status: 'painel', help: 'ajuda', '-h': 'ajuda', '--help': 'ajuda', personalidade: 'personalidade', biblia: 'personalidade', bíblia: 'personalidade', montar: 'montar-servidor', log: 'logs', conectar: 'conectar', connect: 'conectar'};
const [, , c = 'painel', ...rest] = process.argv;
const fn = cmds[alias[c] || c];
if (!fn) { out(C.r(`Comando desconhecido: ${c}`)); cmds.ajuda(); process.exit(1); }
try { await fn(...rest); } catch (e) { die(e.message); }
