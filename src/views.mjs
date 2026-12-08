import {existsSync, statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const BASE = (process.env.DRIPPY_BASE_URL || 'https://mcp.kuky.solutions').replace(/\/$/, '');
const MCP_URL = BASE + '/mcp';
const DL = fileURLToPath(new URL('../public/downloads/', import.meta.url));

const ago = t => {
  if (!t) return 'nunca';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'agora'; if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`; return `há ${Math.round(s / 86400)} d`;
};
const date = t => t ? new Date(t).toLocaleString('pt-BR', {timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short'}) : '—';
const csrfField = csrf => `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
const copy = (value, label = 'copiar') => `<span class="copyrow"><code>${esc(value)}</code><button type="button" class="copy" data-copy="${esc(value)}">${label}</button></span>`;

export function layout({title, user, body, wide = false}) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Drippy</title><meta name="description" content="Conecte Claude e ChatGPT às pastas do seu computador com segurança.">
<link rel="stylesheet" href="/static/style.css"><link rel="icon" href="/static/icon.svg"><script src="/static/app.js" defer></script></head>
<body><header class="top"><div class="shell${wide ? ' wide' : ''}"><a class="brand" href="/"><img src="/static/icon.svg" alt="" width="26" height="26">drippy<em>.mcp</em></a>
<nav>${user ? `<a href="/painel">Painel</a><a href="/baixar">Baixar app</a>${user.admin ? '<a href="/admin">Admin</a>' : ''}
<form method="post" action="/sair" class="inline">${csrfField(user.csrf)}<button class="link">Sair</button></form>`
    : `<a href="/baixar">Baixar app</a><a href="/entrar">Entrar</a><a class="btn sm" href="/criar-conta">Criar conta</a>`}</nav></div></header>
<main class="shell${wide ? ' wide' : ''}">${user ? `<div id="aprovacoes" class="approvals" data-csrf="${esc(user.csrf)}" hidden></div>` : ''}${body}</main>
<footer class="shell foot${wide ? ' wide' : ''}">Drippy por <a href="https://kuky.solutions">Kuky Solutions</a> · <a href="/status">Status</a> · <a href="/seguranca">Segurança e privacidade</a></footer></body></html>`;
}

export const errorPage = (title, msg) => layout({title, body: `<section class="card narrow"><h1>${esc(title)}</h1><p>${esc(msg)}</p><a class="btn" href="/">Voltar ao início</a></section>`});

export function landing(user) {
  return layout({title: 'Sua IA no seu computador', user, body: `
<section class="hero">
  <div><p class="eyebrow">MCP · Claude · ChatGPT · Claude Code</p>
  <h1>Sua IA trabalhando <em>nos arquivos do seu computador.</em></h1>
  <p class="lead">Instale o app, escolha uma pasta e conecte o Claude ou o ChatGPT. A IA lê, procura, organiza e edita os seus arquivos, só na pasta que você liberou e só com as permissões que você ativou.</p>
  <div class="actions">${user ? '<a class="btn" href="/painel">Abrir painel</a>' : '<a class="btn" href="/criar-conta">Criar conta</a><a class="btn ghost" href="/entrar">Já tenho conta</a>'}<a class="btn ghost" href="/baixar">Baixar app</a></div></div>
  <div class="window"><div class="titlebar"><span>drippy · fluxo</span><span class="ok">● online</span></div><div class="diagram">
    <div class="node"><b>✦</b><div><strong>Claude / ChatGPT</strong><small>"organize meus PDFs por cliente"</small></div></div><div class="wire"></div>
    <div class="node hub"><b>◆</b><div><strong>mcp.kuky.solutions</strong><small>login, permissões e registro</small></div></div><div class="wire"></div>
    <div class="node"><b>▣</b><div><strong>Seu computador</strong><small>só a pasta que você escolheu</small></div></div></div></div>
</section>
<section class="steps">
  <div class="step"><span class="num">01</span><h3>Crie a conta e rode um comando</h3><p>No terminal: <code>npx -y --allow-remote=all https://mcp.kuky.solutions/drippy.tgz</code>. Ele mostra um código, você aprova no site e pronto: fica rodando em segundo plano.</p></div>
  <div class="step"><span class="num">02</span><h3>Escolha a pasta</h3><p>Só ela fica acessível. Edição e comandos começam desligados, e você liga se quiser.</p></div>
  <div class="step"><span class="num">03</span><h3>Conecte sua IA</h3><p>Cole <code>${esc(MCP_URL)}</code> como conector no Claude ou no ChatGPT e faça login.</p></div>
</section>
<section class="grid3">
  <div class="card"><h3>O que a IA consegue fazer</h3><ul class="ticks"><li>Listar, procurar e ler arquivos e imagens</li><li>Buscar texto dentro de documentos</li><li>Criar, editar, mover e renomear arquivos*</li><li>Rodar comandos com sua aprovação*</li></ul><p class="muted">* só se você ativar no app</p></div>
  <div class="card"><h3>Você no controle</h3><ul class="ticks"><li>Acesso preso a uma única pasta</li><li>Apagar manda para uma lixeira recuperável</li><li>Cada comando pede "Permitir?" na sua tela</li><li>Registro de tudo que a IA fez</li></ul></div>
  <div class="card"><h3>Funciona com</h3><ul class="ticks"><li>Claude (web, desktop e celular)</li><li>ChatGPT (modo desenvolvedor)</li><li>Claude Code, Codex, Cursor</li><li>Qualquer cliente MCP com OAuth</li></ul></div>
</section>`});
}

export function loginPage({next = '/painel', error, note, email = ''} = {}) {
  return layout({title: 'Entrar', body: `<section class="card narrow"><h1>Entrar</h1>${note ? `<p>${note}</p>` : ''}${error ? `<p class="alert">${esc(error)}</p>` : ''}
<form method="post" action="/entrar" class="form"><input type="hidden" name="voltar" value="${esc(next)}">
<label>E-mail<input name="email" type="email" autocomplete="username" required value="${esc(email)}" autofocus></label>
<label>Senha<input name="senha" type="password" autocomplete="current-password" required></label>
<button class="btn">Entrar</button></form><p class="muted">Não tem conta? <a href="/criar-conta?voltar=${encodeURIComponent(next)}">Criar conta</a></p></section>`});
}

export function signupPage({error, invite = '', name = '', email = '', next = '/painel', mode = 'invite'} = {}) {
  return layout({title: 'Criar conta', body: `<section class="card narrow"><h1>Criar conta</h1>${error ? `<p class="alert">${esc(error)}</p>` : ''}
<form method="post" action="/criar-conta" class="form"><input type="hidden" name="voltar" value="${esc(next)}">
${mode === 'invite' ? `<label>Código de convite<input name="convite" required value="${esc(invite)}" autocomplete="off"><small>O acesso é por convite. Peça o seu para quem te indicou.</small></label>` : ''}
<label>Nome<input name="nome" required maxlength="60" value="${esc(name)}" autocomplete="name"></label>
<label>E-mail<input name="email" type="email" required value="${esc(email)}" autocomplete="email"></label>
<label>Senha<input name="senha" type="password" required minlength="10" autocomplete="new-password"><small>Mínimo de 10 caracteres.</small></label>
<button class="btn">Criar conta</button></form><p class="muted">Já tem conta? <a href="/entrar">Entrar</a></p></section>`});
}

export function consentPage({user, csrf, client, params, redirectHost}) {
  const hidden = Object.entries(params).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
  return layout({title: 'Autorizar conexão', user: {...user, csrf}, body: `<section class="card narrow"><p class="eyebrow">Autorizar conexão</p>
<h1>${esc(client.name)} quer acessar seus computadores</h1>
<p>Conectado como <b>${esc(user.email)}</b>. Ao permitir, esse aplicativo poderá usar as ferramentas do Drippy nos computadores da sua conta, dentro das pastas e permissões definidas em cada app.</p>
<ul class="ticks"><li>Ver quais computadores estão online</li><li>Ler e procurar arquivos nas pastas compartilhadas</li><li>Editar arquivos e pedir comandos, só onde você ativou</li></ul>
<p class="muted">Retorno para: <code>${esc(redirectHost)}</code>. Você pode revogar quando quiser no painel.</p>
<form method="post" action="/oauth/authorize" class="actions">${csrfField(csrf)}${hidden}
<button class="btn" name="decision" value="allow">Permitir</button><button class="btn ghost" name="decision" value="deny">Cancelar</button></form></section>`});
}

function connectBlock() {
  return `<div class="tabs" data-tabs>
  <div class="tablist"><button type="button" data-tab="claude" class="on">Claude</button><button type="button" data-tab="chatgpt">ChatGPT</button><button type="button" data-tab="code">Claude Code</button><button type="button" data-tab="other">Codex / outros</button></div>
  <div class="tab on" data-panel="claude"><ol><li>No claude.ai, abra <b>Configurações → Conectores</b>.</li><li>Clique em <b>Adicionar conector personalizado</b>, dê o nome <b>Drippy</b> e cole a URL:<br>${copy(MCP_URL)}</li><li>Clique em <b>Conectar</b>, entre com esta conta e aperte <b>Permitir</b>.</li><li>Na conversa, ative o Drippy no menu de ferramentas e peça, por exemplo: "liste os arquivos do meu computador".</li></ol><p class="muted">Vale também para o Claude Desktop e o app de celular, que usam a mesma conta.</p></div>
  <div class="tab" data-panel="chatgpt"><ol><li>No ChatGPT, abra <b>Configurações → Apps e Conectores → Configurações avançadas</b> e ative o <b>Modo desenvolvedor</b>.</li><li>Volte e clique em <b>Criar</b>. Nome: <b>Drippy</b>. URL do servidor MCP:<br>${copy(MCP_URL)}</li><li>Autenticação: <b>OAuth</b>. Confirme, entre com esta conta e aperte <b>Permitir</b>.</li></ol></div>
  <div class="tab" data-panel="code"><p>No terminal:</p>${copy(`claude mcp add --transport http drippy ${MCP_URL}`)}<p>Depois rode <code>/mcp</code> dentro do Claude Code, escolha <b>drippy</b> e faça login.</p></div>
  <div class="tab" data-panel="other"><p>Para clientes sem OAuth, crie um <b>token de API</b> abaixo e configure:</p>${copy(MCP_URL)}<p>Cabeçalho: <code>Authorization: Bearer SEU_TOKEN</code>. No Codex (<code>~/.codex/config.toml</code>):</p>
  <pre>[mcp_servers.drippy]\nurl = "${esc(MCP_URL)}"\nbearer_token_env_var = "DRIPPY_TOKEN"</pre></div>
</div>`;
}

export function dashboard({user, csrf, devices, conns, tokens, activity, newToken, flash}) {
  const u = {...user, csrf};
  const dev = devices.map(d => `<li class="dev"><div class="devhead"><span class="dot ${d.online ? 'on' : ''}" title="${d.online ? 'online' : 'offline'}"></span>
    <b>${esc(d.name)}</b><span class="muted">${esc(d.os || '')}${d.agent ? ' · app ' + esc(d.agent) : ''}${d.legacy ? ' · agente antigo' : ''}</span></div>
    <div class="badges"><span class="badge">${d.online ? 'online' : 'visto ' + ago(d.last_seen)}</span>${d.workspace ? `<span class="badge">pasta: ${esc(d.workspace)}</span>` : ''}
    <span class="badge ${d.caps.write ? 'yes' : ''}">${d.caps.write ? 'edição ligada' : 'só leitura'}</span><span class="badge ${d.caps.commands ? 'yes' : ''}">${d.caps.commands ? 'comandos com aprovação' : 'sem comandos'}</span></div>
    <details><summary>Gerenciar</summary><form method="post" action="/painel/dispositivos/${d.id}/renomear" class="row">${csrfField(csrf)}<input name="nome" value="${esc(d.name)}" maxlength="60" required><button class="btn sm ghost">Renomear</button></form>
    <form method="post" action="/painel/dispositivos/${d.id}/remover" data-confirm="Remover ${esc(d.name)}? O app desse computador vai precisar ser pareado de novo.">${csrfField(csrf)}<button class="btn sm danger">Remover computador</button></form></details></li>`).join('');
  return layout({title: 'Painel', user: u, wide: true, body: `
${flash ? `<p class="flash">${esc(flash)}</p>` : ''}
<h1 class="pagetitle">Olá, ${esc(user.name.split(' ')[0])}</h1>
<div class="cols">
<section class="card"><div class="cardhead"><h2>Computadores</h2><a class="btn sm" href="/parear">+ Adicionar</a></div>
${devices.length ? `<ul class="devs" data-autorefresh>${dev}</ul>` : `<div class="empty"><p><b>Nenhum computador ainda.</b></p><p>No computador que você quer conectar, abra o terminal e rode:</p>${copy('npx -y --allow-remote=all ' + BASE + '/drippy.tgz')}<p class="muted">O navegador abre com um código: é só aprovar. Sem Node.js? <a href="/baixar">Veja outras opções</a>.</p></div>`}</section>
<section class="card"><h2>Conectar sua IA</h2>${connectBlock()}</section>
</div>
<div class="cols">
<section class="card"><h2>Conexões de IA autorizadas</h2>${conns.length ? `<table><tr><th>Aplicativo</th><th>Autorizado</th><th></th></tr>${conns.map(c => `<tr><td>${esc(c.name)}</td><td>${date(c.since)}</td><td><form method="post" action="/painel/conexoes/${esc(c.client_id)}/revogar">${csrfField(csrf)}<button class="btn sm ghost">Revogar</button></form></td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma ainda. Siga "Conectar sua IA".</p>'}
<h2 class="mt">Tokens de API</h2>
${newToken ? `<div class="secret"><p><b>Copie agora.</b> Este token não será mostrado de novo:</p>${copy(newToken)}</div>` : ''}
${tokens.length ? `<table><tr><th>Nome</th><th>Último uso</th><th></th></tr>${tokens.map(t => `<tr><td>${esc(t.name)}</td><td>${ago(t.last_used)}</td><td><form method="post" action="/painel/tokens/${t.id}/remover">${csrfField(csrf)}<button class="btn sm ghost">Apagar</button></form></td></tr>`).join('')}</table>` : ''}
<form method="post" action="/painel/tokens" class="row">${csrfField(csrf)}<input name="nome" placeholder="Nome (ex.: Codex no notebook)" maxlength="60" required><button class="btn sm">Criar token</button></form></section>
<section class="card"><h2>Atividade recente</h2>${activity.length ? `<table class="log"><tr><th>Quando</th><th>Ação</th><th>Detalhe</th></tr>${activity.map(a => `<tr><td>${date(a.ts)}</td><td><span class="badge ${a.outcome === 'ok' ? '' : 'err'}">${esc(a.action)}</span></td><td class="trunc">${esc(a.device_name ? a.device_name + ': ' : '')}${esc(a.detail || '')}</td></tr>`).join('')}</table>` : '<p class="muted">Nada ainda.</p>'}</section>
</div>
<section class="card"><details><summary><b>Conta e senha</b></summary><p class="muted">${esc(user.email)}</p>
<form method="post" action="/painel/senha" class="form inline-form">${csrfField(csrf)}<label>Senha atual<input type="password" name="atual" required autocomplete="current-password"></label><label>Nova senha<input type="password" name="nova" minlength="10" required autocomplete="new-password"></label><button class="btn sm">Trocar senha</button></form></details></section>`});
}

export function pairPage({user, csrf, code = '', pending, error, done}) {
  return layout({title: 'Adicionar computador', user: {...user, csrf}, body: `<section class="card narrow"><h1>Adicionar computador</h1>
${done ? `<p class="flash">Pronto! <b>${esc(done)}</b> foi conectado. Volte ao app: ele conecta sozinho em alguns segundos.</p><a class="btn" href="/painel">Ir para o painel</a>` : `
${error ? `<p class="alert">${esc(error)}</p>` : ''}
${pending ? `<p>Confirme se este é o seu computador:</p><div class="pairbox"><b>${esc(pending.name)}</b><span class="muted">${esc(pending.os || '')}</span><span class="code">${esc(pending.user_code)}</span></div>
<p class="muted">Só aprove se o mesmo código aparece agora no app Drippy na sua frente.</p>
<form method="post" action="/parear" class="actions">${csrfField(csrf)}<input type="hidden" name="codigo" value="${esc(pending.user_code)}"><button class="btn" name="acao" value="aprovar">Aprovar</button><button class="btn ghost" name="acao" value="recusar">Recusar</button></form>`
  : `<ol><li><a href="/baixar">Baixe e abra o app Drippy</a> no computador.</li><li>Clique em <b>Parear</b>. O app mostra um código como <code>ABCD-2345</code>.</li><li>Digite o código aqui:</li></ol>
<form method="get" action="/parear" class="row"><input name="codigo" value="${esc(code)}" placeholder="ABCD-2345" maxlength="9" required autocomplete="off" class="codeinput" autofocus><button class="btn">Continuar</button></form>`}`}</section>`});
}

function dlItem(file, label, hint) {
  const p = DL + file;
  if (!existsSync(p)) return '';
  const mb = (statSync(p).size / 1048576).toFixed(1);
  return `<a class="dl" href="/downloads/${file}"><b>${label}</b><span class="muted">${hint} · ${mb} MB</span></a>`;
}
export function downloadPage(user) {
  const cmd = 'npx -y --allow-remote=all ' + BASE + '/drippy.tgz';
  const exe = dlItem('Drippy-Windows.exe', 'Windows (.exe)', 'Windows 10 e 11, não precisa instalar nada');
  const mac = dlItem('Drippy-macOS.zip', 'macOS (app)', 'Apple Silicon e Intel');
  return layout({title: 'Baixar app', user, body: `<section class="card narrow wide-ish"><h1>Conectar um computador</h1>
<p>Abra o terminal no computador (no Windows: <b>PowerShell</b>; no Mac: <b>Terminal</b>) e rode:</p>
<div class="bigcmd">${copy(cmd)}</div>
<ol><li>Ele mostra um código e abre o navegador. Entre na sua conta e clique em <b>Aprovar</b>.</li>
<li>Pronto: o Drippy fica rodando em segundo plano e liga sozinho quando o computador inicia.</li>
<li>A IA usa a pasta <code>Drippy</code> dentro da sua pasta pessoal. Coloque lá os arquivos que ela pode acessar.</li></ol>
<p class="muted">Precisa do <a href="https://nodejs.org" rel="noopener">Node.js</a> 18 ou mais novo (o mesmo exigido pelo Claude Code). Comandos que a IA quiser rodar aparecem no painel para você aprovar.</p>
<p class="muted">No Android (Termux): instale com <code>pkg install nodejs</code> e rode <code>termux-wake-lock</code> antes, para o Drippy não parar quando a tela apaga.</p>
<details><summary><b>Comandos úteis</b></summary><table>
<tr><td><code>${esc(cmd)} status</code></td><td>está conectado?</td></tr>
<tr><td><code>${esc(cmd)} pasta C:\\Projetos</code></td><td>trocar a pasta da IA</td></tr>
<tr><td><code>${esc(cmd)} edicao off</code></td><td>só leitura</td></tr>
<tr><td><code>${esc(cmd)} comandos off</code></td><td>sem comandos</td></tr>
<tr><td><code>${esc(cmd)} logs</code></td><td>ver registros</td></tr>
<tr><td><code>${esc(cmd)} stop</code> / <code>start</code></td><td>parar / iniciar</td></tr>
<tr><td><code>${esc(cmd)} desinstalar</code></td><td>remover deste computador</td></tr></table>
<p class="muted">Na instalação também dá para usar <code>--pasta CAMINHO</code>, <code>--somente-leitura</code> e <code>--sem-comandos</code>.</p></details>
<h2 class="mt">Sem Node.js? App com janela</h2>
<div class="dls">${exe}${mac}${dlItem('drippy-app.zip', 'Windows, Mac e Linux (.zip)', 'app com janela; no Windows o INICIAR.bat instala o Python sozinho')}</div>
<p class="muted">Abra o app, clique em <b>Parear</b>, aprove no navegador, escolha a pasta e clique em <b>Conectar</b>.</p></section>`});
}

export function adminPage({user, csrf, users, invites, stats, newInvite, mode}) {
  return layout({title: 'Admin', user: {...user, csrf}, wide: true, body: `<h1 class="pagetitle">Administração</h1>
<div class="tiles"><div class="tile"><span>Usuários</span><b>${stats.users}</b></div><div class="tile"><span>Computadores</span><b>${stats.devices}</b></div><div class="tile"><span>Online agora</span><b>${stats.online}</b></div><div class="tile"><span>Ações (24h)</span><b>${stats.actions24}</b></div></div>
<div class="cols"><section class="card"><h2>Convites</h2><p class="muted">Cadastro: <b>${mode === 'open' ? 'aberto' : 'só com convite'}</b>.</p>
${newInvite ? `<div class="secret"><p>Link de convite:</p>${copy(BASE + '/criar-conta?convite=' + newInvite)}</div>` : ''}
<form method="post" action="/admin/convites" class="row">${csrfField(csrf)}<input name="nota" placeholder="Para quem? (opcional)" maxlength="60"><input name="usos" type="number" min="1" max="100" value="1" title="Usos" class="num"><button class="btn sm">Gerar convite</button></form>
${invites.length ? `<table><tr><th>Código</th><th>Nota</th><th>Usos</th><th></th></tr>${invites.map(i => `<tr><td><code>${esc(i.code)}</code></td><td>${esc(i.note || '')}</td><td>${i.uses_left}</td><td><form method="post" action="/admin/convites/${esc(i.code)}/apagar">${csrfField(csrf)}<button class="btn sm ghost">Apagar</button></form></td></tr>`).join('')}</table>` : ''}</section>
<section class="card"><h2>Usuários</h2><table><tr><th>Nome</th><th>E-mail</th><th>PCs</th><th>Desde</th><th></th></tr>${users.map(x => `<tr class="${x.disabled ? 'off' : ''}"><td>${esc(x.name)}${x.is_admin ? ' <span class="badge yes">admin</span>' : ''}</td><td>${esc(x.email)}</td><td>${x.devices}</td><td>${date(x.created_at)}</td><td>${x.id === user.id ? '' : `<form method="post" action="/admin/usuarios/${x.id}/${x.disabled ? 'ativar' : 'desativar'}">${csrfField(csrf)}<button class="btn sm ${x.disabled ? '' : 'ghost'}">${x.disabled ? 'Reativar' : 'Desativar'}</button></form>`}</td></tr>`).join('')}</table></section></div>`});
}

export function statusPage({user, s}) {
  return layout({title: 'Status', user, body: `<section class="card narrow"><h1>Status</h1><p><span class="dot on"></span> <b>Operacional</b></p>
<div class="tiles"><div class="tile"><span>Computadores online</span><b>${s.online}</b></div><div class="tile"><span>Ações nas últimas 24h</span><b>${s.actions24}</b></div><div class="tile"><span>No ar há</span><b>${s.uptime}</b></div></div>
<p class="muted">Versão ${esc(s.version)}. Endpoint MCP: <code>${esc(MCP_URL)}</code></p></section>`});
}

export function securityPage(user) {
  return layout({title: 'Segurança e privacidade', user, body: `<section class="card narrow"><h1>Segurança e privacidade</h1>
<ul class="ticks"><li><b>Uma pasta só.</b> O app recusa caminhos fora da pasta escolhida, inclusive atalhos e links simbólicos que apontem para fora.</li>
<li><b>Permissões começam desligadas.</b> Edição e comandos só funcionam se você ligar no próprio computador.</li>
<li><b>Comandos pedem aprovação.</b> Cada comando aparece na sua tela, e nada roda sem você clicar em Permitir.</li>
<li><b>Apagar é recuperável.</b> Itens apagados vão para <code>.drippy-lixeira</code> dentro da pasta.</li>
<li><b>Login padrão OAuth 2.1 com PKCE.</b> Claude e ChatGPT nunca veem sua senha, e você pode revogar o acesso no painel.</li>
<li><b>Sem armazenamento de arquivos.</b> O conteúdo passa pelo servidor só durante o pedido e não é guardado. O registro de atividade guarda só o nome da ação e o caminho, por 90 dias.</li>
<li><b>Credenciais protegidas.</b> Senhas com scrypt e tokens guardados só como hash.</li></ul></section>`});
}
