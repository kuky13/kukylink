import {existsSync, statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {fmtBytes, fmtBps, pct} from './traffic.mjs';
import {VERSION, agentVersion, newer} from './version.mjs';
import {googleReady, discordLoginReady, waReady, dcReady} from './security.mjs';

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const BASE = (process.env.KUKYLINK_BASE_URL || process.env.DRIPPY_BASE_URL || 'https://mcp.kuky.solutions').replace(/\/$/, '');
const MCP_URL = BASE + '/mcp';
const MCP_ADV = BASE + '/mcp/avancado';
const CMD = 'npx -y --allow-remote=all ' + BASE + '/kukylink.tgz';
const DL = fileURLToPath(new URL('../public/downloads/', import.meta.url));

const ago = t => {
  if (!t) return 'nunca';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'agora'; if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`; return `há ${Math.round(s / 86400)} d`;
};
export const date = t => t ? new Date(t).toLocaleString('pt-BR', {timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short'}) : '-';
export const csrfField = csrf => `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
export const copy = (value, label = 'copiar') => `<span class="copyrow"><code>${esc(value)}</code><button type="button" class="copy" data-copy="${esc(value)}">${label}</button></span>`;

export function layout({title, user, body, wide = false}) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Kukylink</title><meta name="description" content="Kukylink conecta ChatGPT, Claude e outras IAs às pastas que você escolher no seu computador.">
<link rel="stylesheet" href="/static/style.css"><link rel="icon" href="/static/icon.svg"><script src="/static/app.js" defer></script></head>
<body><header class="top"><div class="shell${wide ? ' wide' : ''}"><a class="brand" href="/"><img src="/static/icon.svg" alt="" width="26" height="26">kuky<em>link</em></a>
<nav>${user ? `<a href="/painel">Painel</a><a href="/painel/seguranca">Segurança</a><a href="/baixar">Baixar app</a>${user.admin ? '<a href="/admin">Admin</a>' : ''}
<form method="post" action="/sair" class="inline">${csrfField(user.csrf)}<button class="link">Sair</button></form>`
    : `<a href="/baixar">Baixar app</a><a href="/entrar">Entrar</a><a class="btn sm" href="/criar-conta">Criar conta</a>`}</nav></div></header>
<main class="shell${wide ? ' wide' : ''}">${user ? `<div id="aprovacoes" class="approvals" data-csrf="${esc(user.csrf)}" hidden></div>` : ''}${body}</main>
<footer class="shell foot${wide ? ' wide' : ''}">Kukylink <span title="versão do site · versão do app dos computadores">v${VERSION}</span> por <a href="https://kuky.solutions">Kuky Solutions</a> · <a href="/seguranca">Segurança</a> · <a href="/privacidade">Privacidade</a> · <a href="/termos">Termos</a> · <a href="/suporte">Suporte</a> · <a href="/status">Status</a> · <a href="https://github.com/kuky13/kukylink">Código aberto</a> · <a href="/cafe">☕ Pague um café</a></footer></body></html>`;
}

export const errorPage = (title, msg) => layout({title, body: `<section class="card narrow"><h1>${esc(title)}</h1><p>${esc(msg)}</p><a class="btn" href="/">Voltar ao início</a></section>`});

// "Pay the team a coffee": Pix donation ask, shown where it fits.
export const cafeCard = (compact = false) => `<section class="card cafe"><div class="cafe-txt"><h3>Que tal agradecer a equipe com um cafezinho?</h3>
<p>${compact ? 'O Kukylink é grátis. Se ele te ajudou, um Pix de qualquer valor ajuda a manter o servidor ligado.' : 'O Kukylink é grátis e feito por uma equipe pequena. Se ele te ajudou, manda um Pix de qualquer valor: um cafezinho, ou 1 real pro pão de amanhã. Já ajuda a manter o servidor ligado. 🥖'}</p>
<a class="btn sm" href="/cafe">Pagar um cafezinho via Pix</a></div></section>`;

export function cafePage(user, {qr, code, pix}) {
  return layout({title: 'Pague um cafezinho', user, body: `<section class="card narrow cafe-page"><h1>☕ Pague um cafezinho pra equipe</h1>
<p>O Kukylink é gratuito. Se ele te poupou tempo, que tal retribuir com um cafezinho? Qualquer valor vale, até 1 real pro pãozinho. 🥖</p>
<div class="qr"><img src="${qr}" alt="QR code Pix para doação" width="220" height="220"></div>
<p class="muted">Abra o app do seu banco → Pix → <b>Ler QR code</b>, ou use o <b>Pix copia e cola</b>:</p>
${copy(code, 'copiar')}
<dl class="pixinfo"><dt>Chave Pix (e-mail)</dt><dd>${copy(pix.key)}</dd><dt>Nome</dt><dd>${esc(pix.name)}</dd><dt>CNPJ</dt><dd>${esc(pix.cnpj)}</dd></dl>
<p class="muted small">Doação voluntária: não dá acesso a nenhum recurso extra e não tem reembolso. Valeu demais! 🧡</p></section>`});
}

// Install steps per system, shared by the home page, the download page and the empty dashboard.
// app.js opens the tab of the visitor's own system.
// pkg upgrade first: installing nodejs over old libraries breaks it ("libicui18n.so.NN not found").
const TERMUX_CMD = 'pkg update -y && yes | pkg upgrade -y && pkg install -y nodejs && { [ -d ~/storage ] || termux-setup-storage; }; ' + CMD;
// Prompt for AIs that have their own terminal (Muse and other agents in a VM): install in the background, send back the approval link.
const AI_PROMPT = `Instale o Kukylink neste computador para que ele fique ligado à minha conta. Faça assim:

1. Rode no seu terminal, em segundo plano, guardando a saída num arquivo (não rode como root):
nohup ${CMD} > ~/kukylink-instalacao.log 2>&1 &

2. Espere uns 15 segundos e leia o arquivo ~/kukylink-instalacao.log. Me mande o link de verificação, que começa com ${BASE}/parear, e o código de 8 letras que aparece junto. O código vale 10 minutos.

3. Eu vou abrir o link e clicar em Aprovar. Depois disso, leia o arquivo de novo a cada 10 segundos até aparecer "Conectado!" e me confirme.

4. Para conferir, rode: kukylink computadores (se o comando não for encontrado, use o caminho completo que aparece no final do arquivo de log).`;
const aiPromptBox = () => `<div class="promptbox"><pre>${esc(AI_PROMPT)}</pre><button type="button" class="btn sm" data-copy="${esc(AI_PROMPT)}">Copiar prompt</button></div>`;

export function installTabs() {
  const step = (prep, cmd, where) => `<ol class="howto">
<li>${prep}</li>
<li>${where} e cole este comando:${copy(cmd)}</li>
<li>Aparece um código. Clique em <b>Aprovar</b> na página que abre. Pronto, conectado.</li></ol>`;
  return `<div class="tabs ostabs" data-tabs data-os-tabs>
<div class="tablist"><button type="button" data-tab="win" class="on">Windows</button><button type="button" data-tab="mac">Mac</button><button type="button" data-tab="linux">Linux</button><button type="button" data-tab="android">Android</button><button type="button" data-tab="muse">Muse</button></div>
<div class="tab on" data-panel="win">${step('Instale o <a href="https://nodejs.org" rel="noopener">Node.js</a> (botão <b>LTS</b>, avançar até o fim). Só na primeira vez.', CMD, 'Abra o <b>PowerShell</b> (procure no menu Iniciar)')}</div>
<div class="tab" data-panel="mac">${step('Instale o <a href="https://nodejs.org" rel="noopener">Node.js</a> (botão <b>LTS</b>). Só na primeira vez.', CMD, 'Abra o <b>Terminal</b> (Cmd + Espaço, digite Terminal)')}</div>
<div class="tab" data-panel="linux">${step('Instale o Node.js 18 ou mais novo pelo gerenciador de pacotes (ex.: <code>sudo apt install nodejs npm</code>).', CMD, 'Abra o terminal')}</div>
<div class="tab" data-panel="android">${step('Instale o <a href="https://f-droid.org/packages/com.termux/" rel="noopener">Termux</a> (pelo F-Droid). Quando o comando pedir, permita o acesso aos arquivos.', TERMUX_CMD, 'Abra o <b>Termux</b>')}
<p class="muted small">A pasta da IA fica em <b>Kukylink</b>, no armazenamento do celular. Para ligar sozinho quando o celular reinicia, instale também o app <a href="https://f-droid.org/packages/com.termux.boot/" rel="noopener">Termux:Boot</a>.</p></div>
<div class="tab" data-panel="muse"><ol class="howto">
<li>Copie o prompt abaixo e mande no chat do <b>Muse</b> (vale para qualquer IA que tenha o próprio terminal, como Codex ou um agente numa VM).${aiPromptBox()}</li>
<li>O Muse roda o comando no terminal dele e te devolve um <b>link de verificação</b>.</li>
<li>Abra o link, entre na sua conta e clique em <b>Aprovar</b>. Pronto: o computador do Muse aparece no seu painel e ele ganha o comando <code>kukylink</code>.</li></ol></div>
</div>
<p class="muted small">iPhone e iPad não são suportados: a Apple não deixa apps rodarem em segundo plano. Mas dá para usar o ChatGPT ou o Claude no iPhone para mexer no seu computador ou Android conectado.</p>`;
}

export function landing(user) {
  const start = user ? '<a class="btn" href="/painel">Abrir painel</a>' : '<a class="btn" href="/criar-conta">Começar grátis</a><a class="btn ghost" href="/entrar">Já tenho conta</a>';
  return layout({title: 'Conecte qualquer IA ao seu computador', user, body: `
<section class="hero">
  <div><p class="eyebrow">Grátis · Windows · Mac · Linux · Android</p>
  <h1>Conecte qualquer IA <em>ao seu computador.</em></h1>
  <p class="lead">O ChatGPT, o Claude ou qualquer IA que aceite conectores passa a achar, ler e organizar os arquivos do seu computador ou celular. Um comando, um código, pronto.</p>
  <div class="actions">${start}</div></div>
  <div class="chat" aria-label="Exemplo de conversa">
    <p class="msg me">Acha o contrato do João que baixei mês passado e me diz o valor.</p>
    <p class="msg ai"><span class="tool">kukylink · procurou em 3 pastas</span>Achei <b>Downloads/contrato-joao.pdf</b>. O valor é <b>R$ 2.400</b>, com pagamento até dia 10.</p>
    <p class="msg me">Põe ele numa pasta Contratos junto com os outros.</p>
    <p class="msg ai"><span class="tool">kukylink · moveu 4 arquivos</span>Pronto: criei <b>Contratos</b> e movi os 4 contratos para lá.</p>
  </div>
</section>

<section class="card">
  <h2>1. Conecte seu computador ou celular</h2>
  ${installTabs()}
</section>

<section class="card">
  <h2>2. Conecte sua IA</h2>
  <p>Funciona com qualquer IA que aceite <b>conectores</b>, <b>plugins</b> ou <b>MCP</b>: ChatGPT, Claude e outras. Nas configurações da IA, adicione um conector com este link e entre com a sua conta Kukylink:</p>
  ${copy(MCP_URL)}
  <p class="muted small">Passo a passo de cada IA no seu <a href="/painel">painel</a>. Se a IA roda no próprio computador (Codex, Muse, agentes), use a aba <b>Muse</b> no passo 1: ela mesma instala e te manda o link para aprovar.</p>
</section>

<section class="card">
  <h2>3. Peça o que quiser</h2>
  <div class="prompts">
    <p>"Organiza minha pasta Downloads por tipo de arquivo."</p>
    <p>"Lê esse PDF e me faz um resumo de 5 linhas."</p>
    <p>"Acha todas as fotos de 2024 e junta numa pasta."</p>
    <p>"Cria uma planilha com os gastos dessas notas fiscais."</p>
    <p>"Qual arquivo está ocupando mais espaço?"</p>
    <p>"Renomeia essas fotos com a data de cada uma."</p>
  </div>
</section>

<section class="grid3">
  <div class="card"><h3>Você no controle</h3><ul class="ticks"><li>A IA só vê a pasta que você escolher</li><li>Apagar vai para uma lixeira recuperável</li><li>Senhas e chaves nunca são lidas</li></ul></div>
  <div class="card"><h3>Tudo registrado</h3><ul class="ticks"><li>Veja no painel tudo que a IA fez</li><li>Corte o acesso com um clique</li><li>Você decide quem pode rodar comandos</li></ul></div>
  <div class="card"><h3>Simples de manter</h3><ul class="ticks"><li>Liga sozinho com o computador</li><li>Atualiza sozinho</li><li>Grátis e <a href="https://github.com/kuky13/kukylink">código aberto</a></li></ul></div>
</section>
${cafeCard()}`});
}

// Brand logos (inline SVG, so they work with the strict CSP). Discord and WhatsApp marks from Simple Icons (CC0).
export const LOGO = {
  google: '<svg class="logo" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
  discord: '<svg class="logo" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#5865F2" d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z"/></svg>',
  whatsapp: '<svg class="logo" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#25D366" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>',
  app: '<svg class="logo" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5" fill="none" stroke="#ff8a33" stroke-width="2"/><path d="M10 6.5h4M12 11v4M10 13h4" stroke="#ff8a33" stroke-width="2" stroke-linecap="round"/></svg>',
  email: '<svg class="logo" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="#ff8a33" stroke-width="2" d="M3 5h18v14H3zM3 6l9 7 9-7"/></svg>'
};
// "Entrar com..." buttons; only the methods the server has configured are shown.
export function easyLogin(next = '/painel', verb = 'Entrar', codes = true) {
  const q = next && next !== '/painel' ? '?voltar=' + encodeURIComponent(next) : '';
  const b = [];
  if (googleReady()) b.push(`<a class="btn social" href="/entrar/google${q}">${LOGO.google}${verb} com Google</a>`);
  if (discordLoginReady()) b.push(`<a class="btn social" href="/entrar/discord${q}">${LOGO.discord}${verb} com Discord</a>`);
  // Code login always works: e-mail code and the authenticator app need nothing else.
  if (codes) b.push(`<a class="btn social" href="/entrar/codigo${q}">${waReady() ? LOGO.whatsapp : ''}${dcReady() ? LOGO.discord : ''}${LOGO.email}${LOGO.app}Entrar só com código</a>`);
  return b.length ? `<div class="socials">${b.join('')}</div><p class="or"><span>ou com e-mail e senha</span></p>` : '';
}

export function loginPage({next = '/painel', error, note, email = ''} = {}) {
  return layout({title: 'Entrar', body: `<section class="card narrow"><h1>Entrar</h1>${note ? `<p>${note}</p>` : ''}${error ? `<p class="alert">${esc(error)}</p>` : ''}
${easyLogin(next)}<form method="post" action="/entrar" class="form"><input type="hidden" name="voltar" value="${esc(next)}">
<label>E-mail<input name="email" type="email" autocomplete="username" required value="${esc(email)}" autofocus></label>
<label>Senha<input name="senha" type="password" autocomplete="current-password" required></label>
<button class="btn">Entrar</button></form><p class="muted"><a href="/esqueci-senha">Esqueci minha senha</a></p><p class="muted">Não tem conta? <a href="/criar-conta?voltar=${encodeURIComponent(next)}">Criar conta</a></p></section>`});
}

export function signupPage({error, invite = '', name = '', email = '', next = '/painel', mode = 'invite'} = {}) {
  return layout({title: 'Criar conta', body: `<section class="card narrow"><h1>Criar conta</h1>${error ? `<p class="alert">${esc(error)}</p>` : ''}
${mode === 'open' ? easyLogin(next, 'Criar com', false) : ''}<form method="post" action="/criar-conta" class="form"><input type="hidden" name="voltar" value="${esc(next)}">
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
<p>Conectado como <b>${esc(user.email)}</b>. Ao permitir, esse aplicativo poderá usar as ferramentas do Kukylink nos computadores da sua conta, dentro da pasta e das permissões definidas em cada computador.</p>
<ul class="ticks"><li>Ver quais computadores estão online</li><li>Ler e procurar arquivos nas pastas compartilhadas</li><li>Criar, editar, mover e mandar arquivos para a lixeira, onde a edição estiver ligada</li></ul>
<p class="muted">Retorno para: <code>${esc(redirectHost)}</code>. Você pode revogar quando quiser no painel.</p>
<form method="post" action="/oauth/authorize" class="actions">${csrfField(csrf)}${hidden}
<button class="btn" name="decision" value="allow">Permitir</button><button class="btn ghost" name="decision" value="deny">Cancelar</button></form></section>`});
}

function connectBlock() {
  return `<div class="tabs" data-tabs>
  <div class="tablist"><button type="button" data-tab="claude" class="on">Claude</button><button type="button" data-tab="chatgpt">ChatGPT</button><button type="button" data-tab="code">Claude Code</button><button type="button" data-tab="other">Outras IAs</button><button type="button" data-tab="local">IA no computador</button></div>
  <div class="tab on" data-panel="claude"><ol><li>No claude.ai, abra <b>Configurações → Conectores</b>.</li><li>Clique em <b>Adicionar conector personalizado</b>, dê o nome <b>Kukylink</b> e cole a URL:<br>${copy(MCP_URL)}</li><li>Clique em <b>Conectar</b>, entre com esta conta e aperte <b>Permitir</b>.</li><li>Na conversa, ative o Kukylink no menu de ferramentas e peça, por exemplo: "liste os arquivos do meu computador".</li></ol><p class="muted">Vale também para o Claude Desktop e o app de celular, que usam a mesma conta.</p></div>
  <div class="tab" data-panel="chatgpt"><ol><li>No ChatGPT, abra <b>Configurações → Apps e Conectores → Configurações avançadas</b> e ative o <b>Modo desenvolvedor</b>.</li><li>Volte e clique em <b>Criar</b>. Nome: <b>Kukylink</b>. URL do servidor MCP:<br>${copy(MCP_URL)}</li><li>Autenticação: <b>OAuth</b>. Confirme, entre com esta conta e aperte <b>Permitir</b>.</li></ol></div>
  <div class="tab" data-panel="code"><p>Instale o plugin (gratuito) dentro do Claude Code:</p>${copy(`/plugin marketplace add ${BASE}/claude.git`)}${copy('/plugin install kukylink@kukylink')}<p>Ou só o servidor MCP, no terminal:</p>${copy(`claude mcp add --transport http kukylink ${MCP_ADV}`)}<p>Depois rode <code>/mcp</code> dentro do Claude Code, escolha <b>kukylink</b> e faça login.</p><p class="muted">Este endereço (<code>/mcp/avancado</code>) inclui a ferramenta de comandos de terminal, que você aprova no painel. O endereço normal <code>/mcp</code> tem só as ferramentas de arquivos.</p></div>
  <div class="tab" data-panel="local"><p>Se a IA roda no próprio computador (Codex, Muse, agentes numa VM), conecte esse computador com o comando de instalação. Ao aprovar o código, a IA dali ganha acesso total à conta e usa:</p>${copy('kukylink computadores')}${copy('kukylink rodar NOME-DO-PC "comando"')}<p class="muted">Também tem <code>kukylink ferramentas</code>, <code>kukylink chamar</code> e <code>kukylink mcp</code> (MCP local). Não precisa de token.</p></div>
  <div class="tab" data-panel="other"><p>Qualquer IA que aceite <b>conectores</b>, <b>plugins</b> ou <b>servidores MCP</b>: adicione um com este link e, quando ela pedir login, entre com esta conta.</p>${copy(MCP_URL)}<p>Se a IA pedir uma <b>chave</b> em vez de login, crie um <b>token de API</b> abaixo e configure:</p>${copy(MCP_URL)}<p class="muted">Com comandos de terminal (aprovados no painel): <code>${esc(MCP_ADV)}</code></p><p>Cabeçalho: <code>Authorization: Bearer SEU_TOKEN</code>. No Codex (<code>~/.codex/config.toml</code>):</p>
  <pre>[mcp_servers.kukylink]\nurl = "${esc(MCP_ADV)}"\nbearer_token_env_var = "KUKYLINK_TOKEN"</pre></div>
</div>`;
}

const adminBadge = d => d.caps.admin === 'always' ? '<span class="badge warn">admin sempre ligado</span>'
  : d.adminUntil ? '<span class="badge warn">modo admin ativo</span>' : d.caps.admin === 'ask' ? '<span class="badge">admin com aprovação</span>' : '';

export function dashboard({user, csrf, devices, conns, tokens, activity, newToken, flash, sec = {}}) {
  const u = {...user, csrf};
  const dev = devices.map(d => `<li class="dev"><div class="devhead"><span class="dot ${d.online ? 'on' : ''}" title="${d.online ? 'online' : 'offline'}"></span>
    <b>${esc(d.name)}</b><span class="muted">${esc(d.os || '')}${d.agent ? ' · app v' + esc(d.agent.replace(/-node$/, '')) + (newer(agentVersion(), d.agent.replace(/-node$/, '')) ? ' <span class="badge">atualizando</span>' : '') : ''}${d.legacy ? ' · agente antigo' : ''}</span></div>
    <div class="badges"><span class="badge">${d.online ? 'online' : 'visto ' + ago(d.last_seen)}</span>${d.workspace ? `<span class="badge">pasta: ${esc(d.workspace)}</span>` : ''}
    <span class="badge ${d.caps.write ? 'yes' : ''}">${d.caps.write ? 'edição ligada' : 'só leitura'}</span><span class="badge ${d.caps.commands ? 'yes' : ''}">${d.caps.commands ? 'comandos com aprovação' : 'sem comandos'}</span>${adminBadge(d)}</div>
    ${d.adminUntil && d.caps.admin !== 'always' ? `<form method="post" action="/painel/dispositivos/${d.id}/admin/encerrar" class="row">${csrfField(csrf)}<span class="muted small">Modo admin ativo até ${new Date(d.adminUntil).toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo'})}</span><button class="btn sm danger">Encerrar modo admin</button></form>` : ''}
    <details><summary>Gerenciar</summary><form method="post" action="/painel/dispositivos/${d.id}/renomear" class="row">${csrfField(csrf)}<input name="nome" value="${esc(d.name)}" maxlength="60" required><button class="btn sm ghost">Renomear</button></form>
    <form method="post" action="/painel/dispositivos/${d.id}/remover" data-confirm="Remover ${esc(d.name)}? O app desse computador vai precisar ser pareado de novo.">${csrfField(csrf)}<button class="btn sm danger">Remover computador</button></form></details></li>`).join('');
  return layout({title: 'Painel', user: u, wide: true, body: `
${flash ? `<p class="flash">${esc(flash)}</p>` : ''}
${!sec.mfa || !sec.recovery ? `<p class="nudge">🔒 <b>Proteja sua conta:</b> ${!sec.mfa ? 'ative a verificação em 2 etapas' : ''}${!sec.mfa && !sec.recovery ? ' e ' : ''}${!sec.recovery ? 'cadastre um e-mail de recuperação ou telefone' : ''}. <a href="/painel/seguranca">Fazer agora</a></p>` : ''}
<h1 class="pagetitle">Olá, ${esc(user.name.split(' ')[0])}</h1>
<div class="cols">
<section class="card"><div class="cardhead"><h2>Computadores</h2><a class="btn sm" href="/parear">+ Adicionar</a></div>
${devices.length ? `<ul class="devs" data-autorefresh>${dev}</ul>` : `<div class="empty"><p><b>Nenhum computador ainda.</b> Conecte o primeiro:</p>${installTabs()}</div>`}</section>
<section class="card"><h2>Conectar sua IA</h2>${connectBlock()}</section>
</div>
<div class="cols">
<section class="card"><h2>Conexões de IA autorizadas</h2>${conns.length ? `<table><tr><th>Aplicativo</th><th>Autorizado</th><th></th></tr>${conns.map(c => `<tr><td>${esc(c.name)}</td><td>${date(c.since)}</td><td><form method="post" action="/painel/conexoes/${esc(c.client_id)}/revogar">${csrfField(csrf)}<button class="btn sm ghost">Revogar</button></form></td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma ainda. Siga "Conectar sua IA".</p>'}
<h2 class="mt">Tokens de API</h2>
${newToken ? `<div class="secret"><p><b>Copie agora.</b> Este token não será mostrado de novo:</p>${copy(newToken)}</div>` : ''}
${tokens.length ? `<table><tr><th>Nome</th><th>Último uso</th><th></th></tr>${tokens.map(t => `<tr><td>${esc(t.name)}${t.full ? ' <span class="badge yes">acesso total</span>' : ''}</td><td>${ago(t.last_used)}</td><td><form method="post" action="/painel/tokens/${t.id}/remover">${csrfField(csrf)}<button class="btn sm ghost">Apagar</button></form></td></tr>`).join('')}</table>` : ''}
<form method="post" action="/painel/tokens" class="row">${csrfField(csrf)}<input name="nome" placeholder="Nome (ex.: Codex no notebook)" maxlength="60" required><button class="btn sm">Criar token</button></form></section>
<section class="card"><h2>Atividade recente</h2>${activity.length ? `<table class="log"><tr><th>Quando</th><th>Ação</th><th>Detalhe</th></tr>${activity.map(a => `<tr><td>${date(a.ts)}</td><td><span class="badge ${a.outcome === 'ok' ? '' : 'err'}">${esc(a.action)}</span></td><td class="trunc">${esc(a.device_name ? a.device_name + ': ' : '')}${esc(a.detail || '')}</td></tr>`).join('')}</table>` : '<p class="muted">Nada ainda.</p>'}</section>
</div>
${cafeCard(true)}
<section class="card" id="conta"><details><summary><b>Conta e senha</b></summary><p class="muted">${esc(user.email)}</p>
<form method="post" action="/painel/senha" class="form inline-form">${csrfField(csrf)}${sec.hasPassword === false ? '<p class="muted">Você entra com Google, Discord ou código. Se quiser, crie uma senha para entrar também com e-mail.</p>' : '<label>Senha atual<input type="password" name="atual" required autocomplete="current-password"></label>'}<label>Nova senha<input type="password" name="nova" minlength="10" required autocomplete="new-password"></label><button class="btn sm">${sec.hasPassword === false ? 'Criar senha' : 'Trocar senha'}</button></form>
<h3 class="mt">Apagar conta</h3><p class="muted">Apaga na hora sua conta, computadores, conexões, tokens e registros. Não dá para desfazer. Seus arquivos continuam nos computadores.</p>
<form method="post" action="/painel/conta/apagar" class="form inline-form" data-confirm="Apagar sua conta Kukylink para sempre?">${csrfField(csrf)}${sec.hasPassword === false ? '<label>Digite APAGAR para confirmar<input name="confirmar" required autocomplete="off"></label>' : '<label>Senha atual<input type="password" name="senha" required autocomplete="current-password"></label>'}<button class="btn sm danger">Apagar conta</button></form></details></section>`});
}

export function pairPage({user, csrf, code = '', pending, error, done}) {
  return layout({title: 'Adicionar computador', user: {...user, csrf}, body: `<section class="card narrow"><h1>Adicionar computador</h1>
${done ? `<p class="flash">Pronto! <b>${esc(done)}</b> foi conectado com acesso total. Volte ao terminal: ele conecta sozinho em alguns segundos.</p><a class="btn" href="/painel">Ir para o painel</a>` : `
${error ? `<p class="alert">${esc(error)}</p>` : ''}
${pending ? `<p>Confirme se este é o seu computador:</p><div class="pairbox"><b>${esc(pending.name)}</b><span class="muted">${esc(pending.os || '')}</span><span class="code">${esc(pending.user_code)}</span></div>
<p class="muted">Só aprove se o mesmo código aparece agora no computador na sua frente.</p>
<p class="nudge small">Ao aprovar, este computador entra na conta e a IA que roda nele (Muse, Codex, um agente na VM) ganha <b>acesso total</b> à conta: todos os computadores, arquivos e comandos, sem pedir aprovação. Dá para cortar a qualquer momento removendo o computador no painel.</p>
<form method="post" action="/parear" class="actions">${csrfField(csrf)}<input type="hidden" name="codigo" value="${esc(pending.user_code)}"><button class="btn" name="acao" value="aprovar">Aprovar</button><button class="btn ghost" name="acao" value="recusar">Recusar</button></form>`
  : `<ol><li>No computador, rode o comando de instalação (veja <a href="/baixar">Conectar computador</a>).</li><li>Ele mostra um código como <code>ABCD-2345</code>.</li><li>Digite o código aqui:</li></ol>
<form method="get" action="/parear" class="row"><input name="codigo" value="${esc(code)}" placeholder="ABCD-2345" maxlength="9" required autocomplete="off" class="codeinput" autofocus><button class="btn">Continuar</button></form>`}`}</section>`});
}

function dlItem(file, label, hint) {
  const p = DL + file;
  if (!existsSync(p)) return '';
  const mb = (statSync(p).size / 1048576).toFixed(1);
  return `<a class="dl" href="/downloads/${file}"><b>${label}</b><span class="muted">${hint} · ${mb} MB</span></a>`;
}
export function downloadPage(user) {
  const cmd = CMD;
  return layout({title: 'Conectar computador', user, body: `<section class="card narrow wide-ish"><h1>Conectar computador ou celular</h1>
${installTabs()}
<details class="mt"><summary><b>Comandos úteis</b></summary><p class="muted small">Rode no mesmo terminal. Depois da instalação também funciona só <code>kukylink</code> no lugar do comando longo.</p><table>
<tr><td><code>${esc(cmd)} status</code></td><td>está conectado?</td></tr>
<tr><td><code>${esc(cmd)} pasta CAMINHO</code></td><td>trocar a pasta da IA</td></tr>
<tr><td><code>${esc(cmd)} edicao off</code></td><td>só leitura</td></tr>
<tr><td><code>${esc(cmd)} comandos off</code></td><td>bloqueia comandos de terminal</td></tr>
<tr><td><code>${esc(cmd)} atualizar</code></td><td>atualiza agora (ele já se atualiza sozinho)</td></tr>
<tr><td><code>${esc(cmd)} stop</code> / <code>start</code></td><td>parar / iniciar</td></tr>
<tr><td><code>${esc(cmd)} desinstalar</code></td><td>remover deste computador</td></tr></table>
<p class="muted small">Na instalação também dá para usar <code>--pasta CAMINHO</code>, <code>--somente-leitura</code> e <code>--sem-comandos</code>.</p></details>
<details><summary><b>Sem Node.js? App antigo com janela</b></summary>
<div class="dls">${dlItem('drippy-app.zip', 'Windows, Mac e Linux (.zip)', 'no Windows o INICIAR.bat instala o Python sozinho')}</div>
<p class="muted small">Esse app ainda usa o nome Drippy e só lista e lê arquivos. Abra, clique em <b>Parear</b>, aprove no navegador e escolha a pasta.</p></details>
</section>
${cafeCard(true)}`});
}

export function adminPage({user, csrf, users, invites, stats, newInvite, mode, support = []}) {
  return layout({title: 'Admin', user: {...user, csrf}, wide: true, body: `${adminTabs('admin')}<h1 class="pagetitle">Administração</h1>
<p class="muted small">Site v${VERSION} · app dos computadores v${agentVersion()} · atualização automática pelo GitHub</p>
<div class="tiles"><div class="tile"><span>Usuários</span><b>${stats.users}</b></div><div class="tile"><span>Computadores</span><b>${stats.devices}</b></div><div class="tile"><span>Online agora</span><b>${stats.online}</b></div><div class="tile"><span>Ações (24h)</span><b>${stats.actions24}</b></div></div>
<div class="cols"><section class="card"><h2>Convites</h2><p class="muted">Cadastro: <b>${mode === 'open' ? 'aberto' : 'só com convite'}</b>.</p>
${newInvite ? `<div class="secret"><p>Link de convite:</p>${copy(BASE + '/criar-conta?convite=' + newInvite)}</div>` : ''}
<form method="post" action="/admin/convites" class="row">${csrfField(csrf)}<input name="nota" placeholder="Para quem? (opcional)" maxlength="60"><input name="usos" type="number" min="1" max="100" value="1" title="Usos" class="num"><button class="btn sm">Gerar convite</button></form>
${invites.length ? `<table><tr><th>Código</th><th>Nota</th><th>Usos</th><th></th></tr>${invites.map(i => `<tr><td><code>${esc(i.code)}</code></td><td>${esc(i.note || '')}</td><td>${i.uses_left}</td><td><form method="post" action="/admin/convites/${esc(i.code)}/apagar">${csrfField(csrf)}<button class="btn sm ghost">Apagar</button></form></td></tr>`).join('')}</table>` : ''}</section>
<section class="card"><h2>Usuários</h2><table><tr><th>Nome</th><th>E-mail</th><th>PCs</th><th>2 etapas</th><th>Desde</th><th></th></tr>${users.map(x => `<tr class="${x.disabled ? 'off' : ''}"><td>${esc(x.name)}${x.is_admin ? ' <span class="badge yes">admin</span>' : ''}</td><td>${esc(x.email)}</td><td>${x.devices}</td><td>${x.totp_enabled ? `<span class="badge yes">sim</span><form method="post" action="/admin/usuarios/${x.id}/remover-2fa" data-confirm="Remover a verificação em 2 etapas de ${esc(x.email)}? Faça isso só depois de confirmar a identidade da pessoa.">${csrfField(csrf)}<button class="link">remover</button></form>` : '<span class="muted">não</span>'}</td><td>${date(x.created_at)}</td><td>${x.id === user.id ? '' : `<form method="post" action="/admin/usuarios/${x.id}/${x.disabled ? 'ativar' : 'desativar'}">${csrfField(csrf)}<button class="btn sm ${x.disabled ? '' : 'ghost'}">${x.disabled ? 'Reativar' : 'Desativar'}</button></form>`}</td></tr>`).join('')}</table></section></div>
<section class="card"><h2>Suporte</h2>${support.length ? `<table><tr><th>Quando</th><th>De</th><th>Mensagem</th><th></th></tr>${support.map(m => `<tr class="${m.done ? 'off' : ''}"><td>${date(m.ts)}</td><td>${esc(m.name || '')}<br><a href="mailto:${esc(m.email)}">${esc(m.email)}</a></td><td class="pre">${esc(m.message)}</td><td>${m.done ? '' : `<form method="post" action="/admin/suporte/${m.id}/resolver">${csrfField(csrf)}<button class="btn sm ghost">Resolvido</button></form>`}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma mensagem.</p>'}</section>`});
}

export function statusPage({user, s}) {
  return layout({title: 'Status', user, body: `<section class="card narrow"><h1>Status</h1><p><span class="dot on"></span> <b>Operacional</b></p>
<div class="tiles"><div class="tile"><span>Computadores online</span><b>${s.online}</b></div><div class="tile"><span>Ações nas últimas 24h</span><b>${s.actions24}</b></div><div class="tile"><span>No ar há</span><b>${s.uptime}</b></div></div>
<p class="muted">Versão ${esc(s.version)}. Servidor MCP: <code>${esc(MCP_URL)}</code></p></section>`});
}

export function securityPage(user) {
  return layout({title: 'Segurança', user, body: `<section class="card narrow"><h1>Segurança</h1>
<ul class="ticks"><li><b>Uma pasta só.</b> O Kukylink recusa caminhos fora da pasta escolhida, inclusive atalhos e links simbólicos que apontem para fora.</li>
<li><b>Senhas e chaves ficam de fora.</b> Arquivos como <code>.env</code>, chaves SSH, certificados, cofres de senha e dados de login de navegadores são recusados, mesmo dentro da pasta.</li>
<li><b>Você decide o que vale.</b> Edição pode ser desligada (<code>edicao off</code>). Comandos de terminal só existem no endereço avançado e cada um precisa da sua aprovação no painel.</li>
<li><b>Apagar é recuperável.</b> Itens apagados vão para <code>.kukylink-lixeira</code> dentro da pasta.</li>
<li><b>Login padrão OAuth 2.1 com PKCE.</b> ChatGPT e Claude nunca veem sua senha, e você pode revogar o acesso no painel a qualquer momento.</li>
<li><b>Seus arquivos não ficam guardados.</b> O conteúdo passa pelo servidor só durante o pedido. O registro de atividade guarda o nome da ação e o caminho, por 90 dias.</li>
<li><b>Credenciais protegidas.</b> Senhas com scrypt e tokens guardados só como hash.</li></ul>
<p class="muted">Veja também a <a href="/privacidade">Política de privacidade</a>.</p></section>`});
}

const UPDATED = '8 de dezembro de 2026';

export function privacyPage(user) {
  return layout({title: 'Política de privacidade', user, body: `<section class="card narrow prose"><h1>Política de privacidade</h1>
<p class="muted">Kukylink, operado por Kuky Solutions · atualizada em ${UPDATED} · <a href="#en">English below</a></p>
<h2>O que é o Kukylink</h2><p>O Kukylink liga assistentes de IA (como ChatGPT e Claude) a uma pasta que você escolhe no seu próprio computador. Um programa instalado por você no computador ("agente") executa os pedidos da IA só dentro dessa pasta.</p>
<h2>Dados que coletamos</h2><ul>
<li><b>Conta:</b> nome, e-mail e senha (guardada só como hash scrypt).</li>
<li><b>Computadores:</b> nome do computador, sistema operacional, versão do agente, nome da pasta compartilhada, permissões e último horário online.</li>
<li><b>Registro de atividade:</b> data, computador, nome da ação (ex.: "read_file"), o caminho ou texto buscado e se deu certo.</li>
<li><b>Conexões:</b> nome do aplicativo de IA que você autorizou e tokens de acesso (guardados só como hash).</li>
<li><b>Entrar com Google ou Discord (opcional):</b> se você usar, recebemos deles só o identificador da conta, o nome, o e-mail e, no Discord, o nome de usuário. Não recebemos sua senha nem acesso a mensagens ou arquivos. Ao ligar o Discord, você entra no servidor do Kukylink no Discord, para o nosso bot poder mandar códigos e avisos por mensagem direta. Dá para desligar quando quiser na página Segurança.</li>
<li><b>Segurança da conta (opcional):</b> e-mail de recuperação e telefone que você cadastrar, a chave da verificação em 2 etapas (guardada criptografada) e os códigos de recuperação (só o hash). Usamos esses dados apenas para confirmar que é você, recuperar o acesso e enviar avisos de segurança, nunca para marketing. Os e-mails saem por um serviço de envio (SMTP) e os códigos por celular saem pelo WhatsApp, por um número do próprio Kukylink; esses serviços recebem só o destino e a mensagem.</li>
<li><b>Uso de rede:</b> quantidade de dados e de pedidos por dia, por conta, computador e endereço IP, para medir consumo, aplicar franquias e evitar abuso. Nunca o conteúdo.</li>
<li><b>Suporte:</b> nome, e-mail e mensagem que você enviar pelo formulário.</li></ul>
<h2>O que não guardamos</h2><p>O conteúdo dos seus arquivos e as respostas dos comandos passam pelo servidor só para chegar à IA que pediu e não são gravados. Não guardamos suas conversas com a IA. Não usamos cookies de rastreamento nem ferramentas de análise; o único cookie é o de login.</p>
<h2>Para que usamos</h2><p>Só para fazer o serviço funcionar: entrar na conta, entregar pedidos ao computador certo, mostrar sua atividade no painel, proteger contra abuso e responder ao suporte. Não vendemos dados e não usamos seus dados para anúncios nem para treinar modelos de IA.</p>
<h2>Com quem compartilhamos</h2><ul><li><b>O aplicativo de IA que você conectou</b> (por exemplo, OpenAI/ChatGPT ou Anthropic/Claude) recebe o resultado de cada ferramenta que ele chamar, inclusive conteúdo de arquivos que ele pediu para ler. O uso desses dados por eles segue a política de privacidade de cada um.</li>
<li><b>Provedor de hospedagem</b> do servidor (Hostinger), que armazena o banco de dados.</li>
<li>Autoridades, só quando a lei exigir.</li></ul>
<h2>Por quanto tempo</h2><ul><li>Registro de atividade: 90 dias.</li><li>Endereços IP no medidor de uso: 30 dias (depois fica só o total por conta, até 400 dias).</li><li>Mensagens de suporte: até 1 ano.</li><li>Códigos enviados por e-mail/WhatsApp: expiram em 10 minutos e são apagados em 1 dia; o registro de envios (sem o código) fica 30 dias.</li><li>Sessões e tokens: até expirarem (sessão 30 dias, token de acesso 1 hora, renovação 60 dias) ou serem revogados.</li><li>Conta e computadores: até você apagar a conta.</li></ul>
<h2>Seus controles</h2><ul><li>Ver toda a atividade e remover computadores no <a href="/painel">painel</a>.</li><li>Revogar o acesso de qualquer IA conectada no painel.</li><li>Desligar a edição ou desinstalar o agente com um comando.</li><li>Apagar sua conta no painel (<b>Conta e senha → Apagar conta</b>): conta, computadores, tokens e registros são apagados na hora.</li><li>Pedir acesso, correção ou exclusão pelo <a href="/suporte">suporte</a>, conforme a LGPD.</li></ul>
<h2>Segurança</h2><p>Conexões só por HTTPS, senhas com scrypt, tokens guardados como hash, acesso limitado à pasta escolhida e bloqueio de arquivos de credenciais. Detalhes em <a href="/seguranca">Segurança</a>.</p>
<h2>Contato</h2><p>Pelo <a href="/suporte">formulário de suporte</a>.</p>
<hr><h1 id="en">Privacy policy (English)</h1>
<p class="muted">Kukylink, operated by Kuky Solutions · last updated December 8, 2026</p>
<p><b>What Kukylink is.</b> Kukylink connects AI assistants (such as ChatGPT and Claude) to one folder you choose on your own computer. An agent program you install on that computer carries out the assistant's requests inside that folder only.</p>
<p><b>Data we collect.</b> Account: name, email, password (stored only as a scrypt hash). Computers: computer name, operating system, agent version, shared folder name, permissions, last time online. Activity log: time, computer, action name (e.g. "read_file"), the path or search text, and whether it succeeded. Connections: name of each AI app you authorized and access tokens (stored only as hashes). Account security (optional): the recovery email and phone number you add, the two-step verification key (stored encrypted) and recovery codes (hashes only), used only to confirm it is you, recover access and send security notices, never for marketing; emails go through an SMTP delivery service and phone codes go out over WhatsApp from a Kukylink-owned number; these services receive only the recipient and the message. Network usage: amount of data and number of requests per day, per account, computer and IP address, to measure usage, apply quotas and prevent abuse; never the content. Support: the name, email and message you send through the form.</p>
<p><b>What we don't store.</b> File contents and command output pass through the server only to reach the AI app that requested them and are not saved. We don't store your AI conversations. No tracking cookies or analytics; the only cookie is the login session.</p>
<p><b>Purposes.</b> Only to run the service: sign-in, routing requests to the right computer, showing your activity, abuse prevention and support. We don't sell data or use it for ads or AI training.</p>
<p><b>Recipients.</b> The AI app you connected (e.g. OpenAI/ChatGPT, Anthropic/Claude) receives the result of each tool it calls, including file contents it asked to read; their use is governed by their own privacy policies. Our hosting provider (Hostinger) stores the database. Authorities, only when legally required.</p>
<p><b>Retention.</b> Activity log: 90 days. IP addresses in the usage meter: 30 days (afterwards only per-account totals remain, up to 400 days). Support messages: up to 1 year. Codes sent by email/WhatsApp: expire in 10 minutes and are deleted after 1 day; the delivery log (without the code) is kept 30 days. Sessions and tokens: until they expire (session 30 days, access token 1 hour, refresh token 60 days) or are revoked. Account and computers: until you delete the account.</p>
<p><b>Your controls.</b> See all activity and remove computers in the dashboard; revoke any connected AI app; turn editing off or uninstall the agent with one command; delete your account in the dashboard (Account → Delete account), which immediately erases the account, computers, tokens and logs; request access, correction or deletion through <a href="/suporte">support</a>.</p>
<p><b>Contact.</b> Through the <a href="/suporte">support form</a>.</p></section>`});
}

export function termsPage(user) {
  return layout({title: 'Termos de uso', user, body: `<section class="card narrow prose"><h1>Termos de uso</h1>
<p class="muted">Kukylink, operado por Kuky Solutions · atualizados em ${UPDATED} · <a href="#en">English below</a></p>
<ol><li><b>O serviço.</b> O Kukylink permite que assistentes de IA que você conectar acessem uma pasta escolhida por você nos seus próprios computadores. O serviço é gratuito e oferecido "no estado em que se encontra".</li>
<li><b>Sua conta.</b> Você é responsável pela sua senha e pelo que conectar à sua conta. Só instale o agente em computadores que são seus ou que você tem autorização para usar.</li>
<li><b>Uso permitido.</b> É proibido usar o Kukylink para acessar computadores de outras pessoas sem consentimento, para vigiar alguém, para distribuir malware ou para qualquer atividade ilegal.</li>
<li><b>O que a IA faz.</b> Ações feitas pela IA na pasta compartilhada são pedidas por você ou pelo assistente que você conectou. Revise o que permite: edição pode ser desligada e apagados vão para uma lixeira recuperável. Faça backup do que for importante.</li>
<li><b>Disponibilidade.</b> Podemos mudar, suspender ou encerrar o serviço ou contas que violem estes termos.</li>
<li><b>Responsabilidade.</b> Na extensão permitida pela lei, a Kuky Solutions não responde por perda de dados ou danos indiretos decorrentes do uso.</li>
<li><b>Privacidade.</b> Veja a <a href="/privacidade">Política de privacidade</a>.</li>
<li><b>Lei aplicável.</b> Leis da República Federativa do Brasil.</li></ol>
<hr><h1 id="en">Terms of use (English)</h1>
<ol><li><b>Service.</b> Kukylink lets AI assistants you connect access one folder you choose on your own computers. It is free and provided "as is".</li>
<li><b>Your account.</b> You are responsible for your password and for what you connect. Only install the agent on computers you own or are authorized to use.</li>
<li><b>Acceptable use.</b> Don't use Kukylink to access other people's computers without consent, to monitor anyone, to distribute malware, or for anything illegal.</li>
<li><b>AI actions.</b> Actions in the shared folder are requested by you or the assistant you connected. Editing can be turned off and deletions go to a recoverable trash. Keep backups of important files.</li>
<li><b>Availability.</b> We may change, suspend or end the service, or accounts that break these terms.</li>
<li><b>Liability.</b> To the extent permitted by law, Kuky Solutions is not liable for data loss or indirect damages.</li>
<li><b>Law.</b> Laws of Brazil.</li></ol></section>`});
}

export function supportPage(user, {sent, error, csrf} = {}) {
  return layout({title: 'Suporte', user: user && csrf ? {...user, csrf} : user, body: `<section class="card narrow"><h1>Suporte</h1>
${sent ? '<p class="flash">Mensagem enviada. Respondemos pelo e-mail informado.</p>' : ''}${error ? `<p class="alert">${esc(error)}</p>` : ''}
<details><summary><b>Perguntas frequentes</b></summary><ul class="ticks">
<li><b>O computador aparece offline.</b> Rode <code>${esc(CMD)} status</code> nele. Se estiver parado, use <code>start</code>.</li>
<li><b>A IA diz que não pode editar.</b> A edição está desligada nesse computador; ligue com <code>${esc(CMD)} edicao on</code>.</li>
<li><b>Como remover tudo?</b> Rode <code>${esc(CMD)} desinstalar</code> no computador e apague a conta no painel.</li>
<li><b>Recuperar um arquivo apagado:</b> ele está em <code>.kukylink-lixeira</code> dentro da pasta.</li></ul></details>
<form method="post" action="/suporte" class="form">${user && csrf ? `<input type="hidden" name="_csrf" value="${esc(csrf)}">` : ''}
<label>Nome<input name="nome" maxlength="60" value="${esc(user?.name || '')}"></label>
<label>E-mail para resposta<input name="email" type="email" required maxlength="120" value="${esc(user?.email || '')}"></label>
<label>Mensagem<textarea name="mensagem" required minlength="10" maxlength="4000" rows="6"></textarea></label>
<label class="hp" aria-hidden="true">Não preencha<input name="site" tabindex="-1" autocomplete="off"></label>
<button class="btn">Enviar</button></form>
<p class="muted">English is fine. Status do serviço: <a href="/status">/status</a>.</p></section>
${cafeCard(true)}`});
}

// ---------- admin: traffic monitor ----------
const meterBar = (frac, label) => `<div class="meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(Math.min(frac, 1) * 100)}" aria-label="${esc(label)}"><span data-w="${(Math.min(frac, 1) * 100).toFixed(1)}" class="${frac >= 0.9 ? 'hot' : frac >= 0.75 ? 'warm' : ''}"></span></div>`;
const ICON = {critical: '⛔', serious: '▲', warning: '⚠'};
const LEVEL = {critical: 'Crítico', serious: 'Sério', warning: 'Atenção'};

export function adminTabs(active) {
  return `<nav class="subnav"><a href="/admin" class="${active === 'admin' ? 'on' : ''}">Usuários e convites</a><a href="/admin/trafego" class="${active === 'trafego' ? 'on' : ''}">Monitor de tráfego</a><a href="/admin/canais" class="${active === 'canais' ? 'on' : ''}">Canais e login</a></nav>`;
}

export function trafficPage({user, csrf, r, online, saved}) {
  const L = r.live, s = r.settings, franchise = Number(s.franchise_tb) * 1e12, limitedMode = s.mode === 'limited';
  const max = Math.max(1, ...r.days.map(d => d.rx + d.tx));
  const dayLabel = d => new Date(d + 'T12:00:00Z').toLocaleDateString('pt-BR', {day: '2-digit', month: '2-digit', timeZone: 'UTC'});
  const bars = r.days.map(d => {
    const tot = d.rx + d.tx;
    return `<div class="bar" tabindex="0"><div class="stack" data-h="${(tot / max * 100).toFixed(1)}">
      ${d.tx ? `<i class="s-out" data-f="${d.tx}"></i>` : ''}${d.rx ? `<i class="s-in" data-f="${d.rx}"></i>` : ''}</div>
      <span class="tip"><b>${dayLabel(d.day)}</b><br>Enviado: ${fmtBytes(d.tx)}<br>Recebido: ${fmtBytes(d.rx)}<br>Kukylink: ${fmtBytes(d.in + d.out)}</span>
      <small>${r.period <= 7 ? dayLabel(d.day) : (d.day.endsWith('-01') || d === r.days[0] ? dayLabel(d.day) : '')}</small></div>`;
  }).join('');
  const userRows = r.users.map(u => {
    const q = u.quota_gb, frac = q ? u.bytes / (q * 1e9) : 0;
    return `<tr class="${u.disabled ? 'off' : ''}"><td>${esc(u.name)}<br><span class="muted">${esc(u.email)}</span></td><td class="nr">${fmtBytes(u.bytes)}</td><td class="nr">${u.reqs.toLocaleString('pt-BR')}</td>
      <td>${q ? `${meterBar(frac, 'franquia de ' + u.email)}<small class="muted">${pct(frac)} de ${q} GB</small>` : '<small class="muted">sem limite</small>'}${u.limited_today ? `<br><small class="st-warning">⚠ ${u.limited_today} barrados hoje</small>` : ''}</td>
      <td><form method="post" action="/admin/usuarios/${esc(u.id)}/franquia" class="row tight">${csrfField(csrf)}<input name="gb" value="${esc(u.custom)}" placeholder="padrão" title="GB por mês (0 = sem limite, vazio = padrão)" class="nr" inputmode="decimal"><button class="btn sm ghost">Salvar</button></form></td></tr>`;
  }).join('');
  return layout({title: 'Monitor de tráfego', user: {...user, csrf}, wide: true, body: `
${adminTabs('trafego')}
<div class="cardhead"><h1 class="pagetitle">Monitor de tráfego</h1><span class="muted"><span class="dot on"></span> ao vivo · interface ${esc(L.iface || '?')}</span></div>
${saved ? '<p class="flash">Configuração salva.</p>' : ''}
${r.alerts.length ? `<ul class="alerts">${r.alerts.map(a => `<li class="st-${a.level}"><b>${ICON[a.level]} ${LEVEL[a.level]}:</b> ${esc(a.text)}</li>`).join('')}</ul>` : '<p class="muted">✓ Nenhum alerta.</p>'}
<div class="tiles live" data-live-src="/admin/trafego.json">
  <div class="tile"><span>Computadores online</span><b>${online.on} <small>/ ${online.total}</small></b></div>
  <div class="tile"><span>Download agora</span><b data-live="rx_bps">${fmtBps(L.rx_bps)}</b></div>
  <div class="tile"><span>Upload agora</span><b data-live="tx_bps">${fmtBps(L.tx_bps)}</b></div>
  <div class="tile"><span>Tráfego da VPS no mês</span><b data-live="vps_month">${fmtBytes(L.vps_month)}</b><small class="muted">desde ${L.vps_since ? esc(dayLabel(L.vps_since)) : 'hoje'}</small></div>
  <div class="tile"><span>Só o Kukylink no mês</span><b data-live="app_month">${fmtBytes(L.app_month)}</b></div>
</div>
<div class="cols">
<section class="card"><h2>Franquia da VPS</h2>
${limitedMode ? `<p class="big"><b data-live="vps_month">${fmtBytes(L.vps_month)}</b> <span class="muted">de ${esc(s.franchise_tb)} TB</span></p>${meterBar(L.vps_month / franchise, 'franquia mensal da VPS')}
<p class="muted">${pct(L.vps_month / franchise)} usados${r.forecast ? ` · previsão para o fim do mês: <b>${fmtBytes(r.forecast)}</b> (${pct(r.forecast / franchise)})` : ' · previsão disponível após algumas horas de medição'}.</p>`
  : `<p class="big"><b>Tráfego ilimitado</b></p><p class="muted">${r.forecast ? `Previsão para o fim do mês: <b>${fmtBytes(r.forecast)}</b>.` : 'Previsão disponível após algumas horas de medição.'}</p>`}
</section>
<section class="card"><h2>Recursos da VPS</h2><dl class="res">
  <dt>CPU</dt><dd><span data-live="cpu">${pct(L.cpu)}</span> <small class="muted">· carga ${L.load.toFixed(2)} em ${L.cores} núcleos</small>${meterBar(L.cpu, 'CPU')}</dd>
  <dt>RAM</dt><dd>${fmtBytes(L.mem_used)} / ${fmtBytes(L.mem_total)}${meterBar(L.mem_used / L.mem_total, 'RAM')}</dd>
  <dt>Disco</dt><dd>${fmtBytes(L.disk_used)} / ${fmtBytes(L.disk_total)}${meterBar(L.disk_used / L.disk_total, 'disco')}</dd>
</dl></section></div>
<section class="card"><div class="cardhead"><h2>Tráfego da VPS por dia</h2><nav class="seg">${[7, 30, 90].map(p => `<a href="?periodo=${p}" class="${p === r.period ? 'on' : ''}">${p} dias</a>`).join('')}</nav></div>
<ul class="legend"><li><i class="s-out"></i>Enviado</li><li><i class="s-in"></i>Recebido</li></ul>
<div class="chart" role="img" aria-label="Tráfego da VPS por dia, últimos ${r.period} dias. Veja a tabela abaixo.">${bars}</div>
<details><summary>Ver em tabela</summary><table><tr><th>Dia</th><th class="nr">Enviado</th><th class="nr">Recebido</th><th class="nr">Kukylink</th></tr>${r.days.slice().reverse().map(d => `<tr><td>${dayLabel(d.day)}</td><td class="nr">${fmtBytes(d.tx)}</td><td class="nr">${fmtBytes(d.rx)}</td><td class="nr">${fmtBytes(d.in + d.out)}</td></tr>`).join('')}</table></details>
<p class="muted">A VPS é medida na placa de rede (inclui tudo: Kukylink, DNS e outros serviços). "Kukylink" é o que passou pelo servidor do Kukylink. <a href="/admin/trafego.csv?periodo=${r.period}">Exportar CSV (${r.period} dias)</a></p></section>
<section class="card"><h2>Consumo por usuário <small class="muted">· este mês</small></h2>
<table><tr><th>Usuário</th><th class="nr">Tráfego</th><th class="nr">Pedidos</th><th>Franquia</th><th>Franquia própria (GB)</th></tr>${userRows}</table></section>
<div class="cols">
<section class="card"><h2>Por computador <small class="muted">· este mês</small></h2>${r.devices.length ? `<table><tr><th>Computador</th><th class="nr">Tráfego</th><th class="nr">Pedidos</th></tr>${r.devices.map(d => `<tr><td>${esc(d.name)}<br><span class="muted">${esc(d.email)}</span></td><td class="nr">${fmtBytes(d.bytes)}</td><td class="nr">${d.reqs.toLocaleString('pt-BR')}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhum computador.</p>'}</section>
<section class="card"><h2>Por IP <small class="muted">· este mês, top 25</small></h2>${r.ips.length ? `<table><tr><th>IP</th><th>Contas</th><th class="nr">Tráfego</th></tr>${r.ips.map(i => `<tr><td><code>${esc(i.ip || '-')}</code></td><td class="trunc">${esc(i.emails || 'anônimo')}</td><td class="nr">${fmtBytes(i.bytes)}</td></tr>`).join('')}</table>` : '<p class="muted">Nada ainda.</p>'}
<p class="muted">IPs ficam guardados 30 dias, só para identificar abuso.</p></section></div>
<div class="cols">
<section class="card"><h2>Histórico mensal</h2>${r.months.length ? `<table><tr><th>Mês</th><th class="nr">VPS</th><th class="nr">Kukylink</th></tr>${r.months.map(m => `<tr><td>${esc(m.month)}</td><td class="nr">${fmtBytes(m.vps)}</td><td class="nr">${fmtBytes(m.app)}</td></tr>`).join('')}</table>` : '<p class="muted">Sem dados ainda.</p>'}</section>
<section class="card"><h2>Configuração de rede</h2>
<form method="post" action="/admin/trafego/config" class="form">${csrfField(csrf)}
<fieldset class="choice"><legend>Plano da VPS</legend>
<label><input type="radio" name="mode" value="limited" ${limitedMode ? 'checked' : ''}> Franquia limitada <small class="muted">(ex.: Hostinger)</small></label>
<label><input type="radio" name="mode" value="unlimited" ${limitedMode ? '' : 'checked'}> Tráfego ilimitado</label></fieldset>
<label>Franquia mensal da VPS (TB)<input name="franchise_tb" value="${esc(s.franchise_tb)}" inputmode="decimal" required></label>
<label>Franquia padrão por usuário (GB/mês, 0 = sem limite)<input name="user_quota_gb" value="${esc(s.user_quota_gb)}" inputmode="decimal" required></label>
<label>Limite de velocidade (pedidos por minuto por usuário)<input name="rate_per_min" value="${esc(s.rate_per_min)}" inputmode="numeric" required></label>
<label>Avisar a partir de (% da franquia)<input name="alert_pct" value="${esc(s.alert_pct)}" inputmode="numeric" required></label>
<label class="check"><input type="checkbox" name="auto_block" value="1" ${s.auto_block === '1' ? 'checked' : ''}> Bloquear automaticamente quem passar da franquia (até o fim do mês)</label>
<button class="btn">Salvar</button></form></section></div>`});
}
