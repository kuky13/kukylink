import {AI_ACTIONS} from './db.mjs';
import {existsSync, statSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {fmtBytes, fmtBps, pct, getSetting} from './traffic.mjs';
import {VERSION, agentVersion, newer} from './version.mjs';
import {googleReady, discordLoginReady, waReady, dcReady} from './security.mjs';

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const BASE = (process.env.KUKYLINK_BASE_URL || process.env.DRIPPY_BASE_URL || 'https://mcp.kuky.solutions').replace(/\/$/, '');
const MCP_URL = BASE + '/mcp';
const MCP_ADV = BASE + '/mcp/avancado';
const CMD = 'npx -y --allow-remote=all ' + BASE + '/kukylink.tgz';
const DL = fileURLToPath(new URL('../public/downloads/', import.meta.url));
const APPS = fileURLToPath(new URL('../public/static/apps/', import.meta.url));
let appsCache = {key: '', list: []};
// Native apps published by deploy/publicar-apps.sh: the signed channel.json names the current version.
function nativeApps() {
  try {
    const st = statSync(APPS + 'channel.json'), key = st.mtimeMs + ':' + st.size;
    if (appsCache.key === key) return appsCache.list;
    const {version} = JSON.parse(JSON.parse(readFileSync(APPS + 'channel.json', 'utf8')).payload);
    if (!/^\d+\.\d+\.\d+$/.test(version)) return [];
    const list = [
      [`kukylink-android-${version}.apk`, `Android (APK) · v${version}`, 'Android 8 ou mais novo'],
      [`kukylink-setup-${version}.exe`, `Windows (instalador) · v${version}`, 'Windows 64 bits'],
      [`kukylink-windows-portatil-${version}.zip`, `Windows portátil (.zip) · v${version}`, 'sem instalar: extraia e abra o app'],
    ].filter(([f]) => existsSync(APPS + f)).map(([f, label, hint]) => ({f, label, hint, mb: (statSync(APPS + f).size / 1048576).toFixed(1).replace('.', ',')}));
    appsCache = {key, list};
    return list;
  } catch { return []; }
}

const ago = t => {
  if (!t) return 'nunca';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'agora'; if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`; return `há ${Math.round(s / 86400)} d`;
};
export const date = t => t ? new Date(t).toLocaleString('pt-BR', {timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short'}) : '-';
export const csrfField = csrf => `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
// "?" next to a section: a native popover (no JS) with a short, plain-words tip and a link to that part of the guide.
let helpN = 0;
export const HELP_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M9.2 9.1a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.5-2.8 4.4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="18.3" r="1.45" fill="currentColor"/></svg>';
export const help = (title, text, doc = '') => { const id = 'ajuda-' + (++helpN % 1e6);
  return `<button type="button" class="help" popovertarget="${id}" aria-label="Ajuda: ${esc(title)}" title="O que é isto?"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M9.2 9.1a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.5-2.8 4.4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="18.3" r="1.45" fill="currentColor"/></svg></button><div id="${id}" popover class="helppop" role="dialog" aria-label="${esc(title)}"><button type="button" class="x" popovertarget="${id}" popovertargetaction="hide" aria-label="Fechar">×</button><b>${esc(title)}</b>${text}${doc ? `<a class="more" href="/guia#${doc}">Ler mais no guia</a>` : ''}</div>`; };
export const HELP = {
  computadores: () => help('Computadores', '<p>São os computadores e celulares onde você instalou o app do Kukylink. A bolinha verde mostra quem está ligado agora.</p><p>A IA só consegue mexer num computador que esteja ligado e com o app aberto.</p>', 'computadores'),
  permissoes: () => help('Permissões', '<p>Aqui você escolhe o que a IA pode fazer neste computador:</p><ul><li><b>Edição:</b> se ela pode criar e mudar arquivos ou só ler.</li><li><b>Comandos:</b> se ela pode rodar programas no terminal.</li><li><b>Aprovação:</b> se cada comando espera você dizer sim.</li><li><b>Admin:</b> se ela pode sair da pasta liberada e mexer no computador inteiro.</li></ul><p>Na dúvida, deixe no padrão: é o mais seguro.</p>', 'permissoes'),
  conectar: () => help('Conectar sua IA', '<p>É aqui que a sua IA (ChatGPT, Claude, Gemini, Muse...) ganha a chave para entrar nos seus computadores.</p><p>Escolha a sua IA, copie o prompt e cole no chat dela. Ela te guia. No fim, ela pede para você entrar com a sua conta Kukylink e apertar <b>Permitir</b>.</p>', 'conectar'),
  conexoes: () => help('Conexões de IA autorizadas', '<p>A lista das IAs que você já deixou entrar. Se não usa mais alguma, aperte <b>Revogar</b>: ela perde o acesso na hora.</p>', 'conexoes'),
  tokens: () => help('Tokens de API', '<p>Um token é uma senha comprida para programas que não têm botão de login. Só crie se uma IA ou programa pedir uma <b>chave</b>.</p><p>Guarde como uma senha e apague quando não precisar mais.</p>', 'tokens'),
  atividade: () => help('Atividade recente', '<p>Um diário do que as IAs fizeram: abriram arquivos, rodaram comandos, alguém entrou na conta...</p><p>Não guardamos o nome dos arquivos nem o que tem dentro deles. Tudo some sozinho depois de 30 dias.</p>', 'atividade'),
  apagar: () => help('Apagar minha conta', '<p>Apaga tudo o que o Kukylink guarda sobre você. Seus arquivos continuam nos seus computadores, nada é apagado neles.</p>', 'apagar'),
  parear: () => help('Adicionar computador', '<p>Você roda um comando no computador novo. Ele mostra um código de 8 letras. Aqui no site você confere se o código é igual e aperta <b>Aprovar</b>.</p><p>Assim só o computador que está na sua frente entra na sua conta.</p>', 'instalar'),
};
export const copy = (value, label = 'copiar') => `<span class="copyrow"><code>${esc(value)}</code><button type="button" class="copy" data-copy="${esc(value)}">${label}</button></span>`;

// Plan badge in the logged-in header (frente B): Free, Pro with the end date, Infinito, Admin. Links to the plan card.
const TIER_NAME = {free: 'Free', admin: 'Admin', infinito: 'Infinito'};
export function tierChip(t) {
  if (!t) return '';
  const cls = t.kind === 'admin' ? 'admin' : t.kind === 'infinito' ? 'inf' : t.pro ? 'pro' : 'free';
  const until = cls === 'pro' && t.until ? new Date(t.until).toLocaleDateString('pt-BR', {day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo'}) : '';
  const name = TIER_NAME[t.kind] || 'Pro', label = `Seu plano: ${name}${until ? ' até ' + until : ''}`;
  return `<a class="tierchip t-${cls}" href="/painel#plano" title="${esc(label)}" aria-label="${esc(label)}">${esc(name)}${until ? `<span class="tc-x">· até ${until}</span>` : ''}${cls === 'inf' ? ' ✦' : ''}</a>`;
}

// an installed extension (the closed-source Drippy) can add its own tags to every page, e.g. the site chat
let headExtra = '';
export const setHeadExtra = h => { headExtra = String(h || ''); };
// Company details in the footer (the payment operator's account check asks for them), set with `node admin.mjs empresa`.
// Shown only when configured; stored as digits, formatted and escaped here.
export function companyLine() {
  const cnpj = String(getSetting('company_cnpj') || ''), mail = String(getSetting('company_email') || ''), wa = String(getSetting('company_whatsapp') || '');
  if (!/^\d{14}$/.test(cnpj)) return '';
  const fc = cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  const local = wa.replace(/^55/, ''), fw = local.length === 11 ? local.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3') : local.replace(/^(\d{2})(\d{4})(\d{4})$/, '($1) $2-$3');
  const parts = [`CNPJ ${esc(fc)}`];
  if (/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(mail)) parts.push(`<a href="mailto:${esc(mail)}">${esc(mail)}</a>`);
  if (/^\d{12,13}$/.test(wa)) parts.push(`<a href="https://wa.me/${esc(wa)}" rel="noopener noreferrer">WhatsApp ${esc(fw)}</a>`);
  return `<p class="ver company">${parts.join(' · ')}</p>`;
}
export function layout({title, user, body, wide = false}) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Kukylink</title><meta name="description" content="Kukylink conecta ChatGPT, Claude e outras IAs às pastas que você escolher no seu computador.">
<link rel="preload" href="/static/fonts/bricolage.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/static/style.css"><link rel="icon" href="/static/icon.svg"><script src="/static/app.js" defer></script>${headExtra}</head>
<body><header class="top"><div class="shell${wide ? ' wide' : ''}"><a class="brand" href="/"><img src="/static/icon.svg" alt="" width="26" height="26">kuky<em>link</em></a>
<nav class="pillnav" aria-label="Páginas">${user ? `<a href="/painel">Painel</a><a href="/painel/seguranca">Segurança</a><a href="/baixar">Baixar app</a><a href="/planos">Planos</a><a href="/guia">Guia</a><a href="/oficina">Dicas Pro</a><a href="/discord">Discord</a>${user.admin ? '<a href="/admin">Admin</a>' : ''}`
    : '<a href="/#como">Como funciona</a><a href="/baixar">Baixar app</a><a href="/planos">Planos</a><a href="/guia">Guia</a><a href="/oficina">Dicas Pro</a><a href="/discord">Discord</a><a href="/suporte">Ajuda</a>'}</nav>
<div class="acts">${user ? `${tierChip(user.tier)}<form method="post" action="/sair" class="inline" data-confirm-title="Sair da sua conta?" data-confirm="Para entrar de novo, você vai precisar da sua senha ou de outra forma de entrar (Google, Discord ou um código no e-mail ou WhatsApp). Sem acesso a nenhuma delas, você pode ficar fora da conta." data-confirm-ok="Sair" data-confirm-link="/painel/seguranca#entrar" data-confirm-link-text="Conferir minhas formas de entrar">${csrfField(user.csrf)}<button class="link">Sair</button></form>`
    : '<a href="/entrar">Entrar</a><a class="btn sm" href="/criar-conta">Criar conta</a>'}</div></div></header>
<main class="shell${wide ? ' wide' : ''}">${user ? `<div id="aprovacoes" class="approvals" data-csrf="${esc(user.csrf)}" hidden></div>` : ''}${body}</main>
<footer class="shell foot${wide ? ' wide' : ''}"><div><a class="brand" href="/"><img src="/static/icon.svg" alt="" width="22" height="22">kuky<em>link</em></a>
<p>Sua IA nos arquivos do seu computador e do seu celular. Grátis e de código aberto, feito pela <a href="https://kuky.solutions">Kuky Solutions</a>.</p>
<p class="ver" title="versão do site e do app dos computadores">Versão ${VERSION}</p>${companyLine()}</div>
<div><h4>Produto</h4><ul><li><a href="/baixar">Baixar app</a></li><li><a href="/apps">Apps Android e Windows</a></li><li><a href="/painel">Painel</a></li><li><a href="/planos">Planos</a></li><li><a href="/status">Status</a></li><li><a href="https://github.com/kuky13/kukylink">Código aberto</a></li></ul></div>
<div><h4>Ajuda</h4><ul><li><a href="/guia">Guia para iniciantes</a></li><li><a href="/suporte">Suporte</a></li><li><a href="/seguranca">Segurança</a></li><li><a href="/discord">Discord: suporte e comunidade</a></li><li><a href="/bugs">Relatar um bug</a></li><li><a href="/comunidade">Conheça a Drippy</a></li><li><a href="/novidades">Novidades</a></li><li><a href="/cafe">Pague um café</a></li></ul></div>
<div><h4>Legal</h4><ul><li><a href="/privacidade">Privacidade</a></li><li><a href="/termos">Termos</a></li><li><a href="/cookies">Cookies</a></li><li><a href="/painel/dados">Seus dados</a></li></ul></div></footer>${cookieBar(user)}</body></html>`;
}

export const errorPage = (title, msg) => layout({title, body: `<section class="card narrow"><h1>${esc(title)}</h1><p>${esc(msg)}</p><a class="btn" href="/">Voltar ao início</a></section>`});

// "Pay the team a coffee": Pix donation ask, shown where it fits.
// Animated coffee cup (steam rises with CSS; stops for people who prefer less motion)
// Coffee cup mascot. Static it already smiles; app.js gives it the Bolha moves (eyes follow the pointer, blinks,
// winks, happy face, squash and stretch) for people who don't ask for reduced motion.
const BROW = (x, side) => `<path class="brow" data-side="${side}" d="M${x - 2.4} 37l2.4-2.4 2.4 2.4"/>`;
export const COFFEE = (size = 64) => `<svg class="coffee" viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true">
<ellipse class="shadow" cx="31" cy="57.5" rx="20" ry="2.6" fill="#ffffff14"/>
<g class="steam"><path class="s1" d="M24 23c-3-4 3-6 0-11"/><path class="s2" d="M31.5 23c-3-4 3-6 0-11"/><path class="s3" d="M39 23c-3-4 3-6 0-11"/></g>
<g class="cup"><path d="M48 31h3a6 6 0 0 1 0 12h-4" fill="none" stroke="#ff8a33" stroke-width="4"/><path d="M14 28h34v12a14 14 0 0 1-14 14h-6a14 14 0 0 1-14-14z" fill="#ff8a33"/><path d="M14 28h34v4H14z" fill="#5a3a22"/>
<g class="face" fill="none" stroke="#140f0a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${BROW(25, -1)}${BROW(37, 1)}
<ellipse class="eye" data-side="-1" cx="25" cy="41.2" rx="2.2" ry="2.2" fill="#140f0a" stroke="none"/><ellipse class="eye" data-side="1" cx="37" cy="41.2" rx="2.2" ry="2.2" fill="#140f0a" stroke="none"/>
<path class="happy" data-side="-1" d="M22.4 42.2q2.6-3.4 5.2 0" opacity="0"/><path class="happy" data-side="1" d="M34.4 42.2q2.6-3.4 5.2 0" opacity="0"/>
<path class="mouth" d="M28.4 45.6q2.6 2.4 5.2 0"/><path class="omouth" d="M28 45.4q3 5.4 6 0z" fill="#2f1026" stroke-width="1.4" opacity="0"/></g></g></svg>`;
export const cafeCard = (compact = false) => `<section class="card cafe"><div class="cafe-row">${COFFEE(compact ? 52 : 64)}<div class="cafe-txt"><h3>${compact ? 'Me paga um cafezinho? ☕' : 'Oi, é a Drippy. Me empresta 1 real? 🥺'}</h3>
<p>${compact ? 'O Kukylink tem plano Free e o café é um apoio opcional: qualquer valor ajuda a manter o servidor ligado (e a minha memória RAM feliz).' : 'O Kukylink tem plano Free, e o café é só um apoio opcional (o pão de amanhã não é grátis). Com 1 real eu compro um pãozinho; juntando vários, faço o tão sonhado <b>upgrade da minha memória RAM</b> e paro de esquecer onde deixei os óculos. Qualquer valor vale, até 50 centavos.'}</p>
<a class="btn sm" href="/cafe">Pagar um cafezinho via Pix</a></div></div></section>`;

const brlc = c => 'R$\u00a0' + (c / 100).toFixed(2).replace('.', ',');
const TIPS = [[100, '🥖 1 pãozinho'], [500, '☕ um café de verdade'], [1000, '🧠 +1 GB de RAM'], [2500, '🚀 RAM turbo'], [5000, '👑 me adota']];
export function cafePage(user, {qr, code, pix, amount, bad}) {
  return layout({title: 'Pague um cafezinho', user, body: `<section class="card narrow cafe-page">${COFFEE(96)}<h1>Me paga um cafezinho? ☕</h1>
<p class="drippy-ask">Oi, é a Drippy! O Kukylink tem plano Free e o café é opcional, mas eu não vivo de luz: com <b>1 real</b> já compro o pão de amanhã, e juntando uns faço o <b>upgrade da minha RAM</b> pra parar de esquecer onde deixei os óculos (tá na cabeça, né? sempre tá).</p>
<div class="tips">${TIPS.map(([c, t]) => `<a class="tip${amount === c ? ' on' : ''}" href="/cafe?valor=${c / 100}"><b>${brlc(c)}</b><span>${t}</span></a>`).join('')}</div>
<form class="tipform" method="get" action="/cafe"><label>Outro valor (R$)<input name="valor" inputmode="decimal" placeholder="ex.: 0,50 ou 7,77" value="${amount ? (amount / 100).toFixed(2).replace('.', ',') : ''}"></label><button class="btn sm">Gerar Pix</button></form>
${bad ? '<p class="alert">Esse valor não rolou. Use algo entre R$ 0,01 e R$ 10.000,00.</p>' : ''}
<p class="muted">${amount ? `Pix de <b>${brlc(amount)}</b> pronto. ${amount >= 1000 ? 'Minha RAM agradece de joelhos. 🧠✨' : amount >= 500 ? 'Café garantido, obrigada! ☕' : amount >= 100 ? 'Pão garantido! 🥖' : 'Cada centavo conta, de verdade. 🧡'}` : 'Sem valor escolhido: o app do banco vai pedir quanto você quer mandar.'}</p>
<div class="qr"><img src="${qr}" alt="QR code Pix para doação" width="220" height="220"></div>
<p class="muted">Abra o app do seu banco → Pix → <b>Ler QR code</b>, ou use o <b>Pix copia e cola</b>:</p>
${copy(code, 'copiar')}
<dl class="pixinfo"><dt>Chave Pix (e-mail)</dt><dd>${copy(pix.key)}</dd><dt>Nome</dt><dd>${esc(pix.name)}</dd><dt>CNPJ</dt><dd>${esc(pix.cnpj)}</dd></dl>
<p class="muted small">Doação voluntária: não dá acesso a nenhum recurso extra e não tem reembolso. A RAM é força de expressão (mas o servidor agradece de verdade). Valeu demais! 🧡</p></section>`});
}

// Install steps per system, shared by the home page, the download page and the empty dashboard.
// app.js opens the tab of the visitor's own system.
// pkg upgrade first: installing nodejs over old libraries breaks it ("libicui18n.so.NN not found").
const NATIVE_SH = 'curl -fsSL ' + BASE + '/instalar.sh | sh';
const NATIVE_PS = 'irm ' + BASE + '/instalar.ps1 | iex';
const nativeBox = (cmd, where) => `<details class="safebox"><summary>Novo: app nativo, sem Node.js</summary>
<p>Mais leve (uns 4 MB de memória) e não precisa instalar o Node.js. ${where} e cole:</p>${copy(cmd)}
<p class="muted small">Baixa o app do nosso site, confere o código SHA-256 e instala só no seu usuário. Funciona igual ao outro: mesmo painel, mesmos comandos.</p></details>`;
const TERMUX_CMD = 'pkg update -y && yes | pkg upgrade -y && pkg install -y nodejs && { [ -d ~/storage ] || termux-setup-storage; }; ' + CMD;
// Prompt for AIs that have their own terminal (Muse and other agents in a VM): install in the background, send back the approval link.
const AI_PROMPT = `Instale o Kukylink neste computador para que ele fique ligado à minha conta. Faça assim:

1. Rode no seu terminal, em segundo plano, guardando a saída num arquivo (não rode como root):
nohup ${CMD} > ~/kukylink-instalacao.log 2>&1 &

2. Espere uns 15 segundos e leia o arquivo ~/kukylink-instalacao.log. Me mande o link de verificação, que começa com ${BASE}/parear, e o código de 8 letras que aparece junto. O código vale 10 minutos.

3. Eu vou abrir o link e clicar em Aprovar. Depois disso, leia o arquivo de novo a cada 10 segundos até aparecer "Conectado!" e me confirme.

4. Para conferir, rode: kukylink computadores (se o comando não for encontrado, use o caminho completo que aparece no final do arquivo de log).`;
// Prompt the user pastes into their AI so it connects itself (terminal AIs) or walks them through it (chat apps).
const CONNECT_PROMPT = `Quero conectar o Kukylink a você, para você poder acessar os arquivos do meu computador.

Endereço do servidor MCP: ${MCP_URL}
Login: OAuth (eu entro com a minha conta Kukylink quando pedir).

Se você consegue rodar comandos no terminal (por exemplo Claude Code ou Codex), adicione esse servidor MCP você mesmo, com o nome kukylink, e me avise quando eu precisar fazer o login.
Se você é um app de chat (ChatGPT, Claude no site ou no celular, outra IA), me explique passo a passo, com os nomes exatos dos menus, como adicionar um conector personalizado com esse endereço.

Depois de conectado, liste os computadores que eu tenho no Kukylink para conferir.`;
// Written by Muse itself: makes it set up a saved OAuth connector (works in every session), verify it and keep the CLI as fallback.
const MUSE_PROMPT = `Quero conectar o Kukylink a você como conector personalizado, para você acessar os arquivos dos meus computadores em qualquer sessão, sem eu precisar repetir esse passo a passo.

Servidor MCP: ${MCP_URL}
Login: OAuth com a minha conta Kukylink. O servidor suporta registro dinâmico de cliente, então não me peça client ID, secret ou token no chat.

Procedimento:
1. Use a skill de conectores personalizados (custom_connector_setup) e crie a conexão OAuth do MCP Kukylink, com o resource ${MCP_URL}.
2. Me mande o link de autorização e espere eu concluir o login.
3. Depois de conectado, verifique de verdade: liste as ferramentas do MCP e os computadores que eu tenho no Kukylink, e me mostre o resultado.
4. Salve o documento do conector com os comandos verificados, para sessões futuras usarem sem nova configuração.
5. Se alguma ferramenta do MCP não cobrir comandos de terminal ou print de tela, mantenha a rota atual do Kukylink pela CLI como reserva e me diga o que ficou de fora.

Regras: nunca peça senha ou token no chat, não rode comandos nem altere arquivos nos meus computadores sem eu pedir, e me avise se qualquer etapa falhar, com o erro exato.`;
// One prompt per AI, written by Muse for the way each one connects. Each ends by listing the computers (quick proof it works).
const SAFE = 'Não rode comandos nem altere arquivos nos meus computadores sem eu pedir.';
const AI_PROMPTS = {
  claude: `Quero conectar o Kukylink a você como conector personalizado, para você acessar os arquivos dos meus computadores.

Servidor MCP: ${MCP_URL}
Login: OAuth com a minha conta Kukylink.

Se você não consegue adicionar o conector sozinho, me guie passo a passo com os nomes exatos dos menus: Customize, Connectors, Add custom connector, colar a URL e escolher OAuth. Depois que eu conectar e fizer login, liste os computadores que eu tenho no Kukylink para conferir se funcionou. ${SAFE}`,
  chatgpt: `Quero conectar o Kukylink a você como servidor MCP personalizado, para você acessar os arquivos dos meus computadores.

Servidor MCP: ${MCP_URL}
Login: OAuth com a minha conta Kukylink.

Me guie passo a passo com os nomes exatos dos menus: Plugins, botão +, Add custom MCP server, colar a URL, escolher OAuth e aceitar o aviso de risco. Se a opção não aparecer para mim, me diga se pode ser limitação do meu plano e quais planos permitem. Depois que eu conectar e fizer login, liste os computadores que eu tenho no Kukylink para conferir. Não altere arquivos nos meus computadores sem eu pedir.`,
  gemini: `Quero conectar o Kukylink a você como serviço conectado personalizado, para você acessar os arquivos dos meus computadores.

Servidor MCP: ${MCP_URL}
Login: OAuth com a minha conta Kukylink.

Me guie passo a passo com os nomes exatos dos menus no Gemini web: Customization, Connected Services, botão + Custom, colar a URL e concluir o login OAuth. Se a opção não aparecer para mim, me diga o que pode estar faltando, como região ou tipo de conta. Depois que eu conectar, liste os computadores que eu tenho no Kukylink para conferir. Não altere arquivos nos meus computadores sem eu pedir.`,
  code: `Quero conectar o Kukylink a você via MCP, para você acessar os arquivos dos meus computadores.

Adicione o servidor você mesmo com o nome kukylink:
claude mcp add --transport http kukylink ${MCP_URL}

Depois me avise para eu rodar /mcp e autenticar com a minha conta Kukylink no OAuth. Conectado, liste os computadores que eu tenho no Kukylink para conferir. ${SAFE}`,
  codex: `Quero conectar o Kukylink a você via MCP, para você acessar os arquivos dos meus computadores.

Adicione o servidor você mesmo com o nome kukylink:
codex mcp add kukylink --url ${MCP_URL}
codex mcp login kukylink

Me avise quando abrir o navegador para eu fazer login com a minha conta Kukylink. Conectado, liste os computadores que eu tenho no Kukylink para conferir. ${SAFE}`,
};
const promptFor = (k, name) => `<p>Copie e mande no chat do <b>${name}</b>: ele se conecta ou te guia pelos menus.</p><div class="promptbox"><pre>${esc(AI_PROMPTS[k])}</pre><button type="button" class="btn sm" data-copy="${esc(AI_PROMPTS[k])}">Copiar prompt para o ${name}</button></div>`;
const manual = body => `<details class="manual"><summary>Prefiro fazer à mão</summary>${body}</details>`;
const musePromptBox = () => `<div class="promptbox"><pre>${esc(MUSE_PROMPT)}</pre><button type="button" class="btn sm" data-copy="${esc(MUSE_PROMPT)}">Copiar prompt para o Muse</button></div>`;
const connectPromptBox = () => `<div class="askai"><p><b>O jeito mais fácil:</b> peça para a própria IA. Copie o texto abaixo e mande no chat dela. Ela se conecta sozinha ou te guia pelos menus.</p>
<div class="promptbox"><pre>${esc(CONNECT_PROMPT)}</pre><button type="button" class="btn sm" data-copy="${esc(CONNECT_PROMPT)}">Copiar prompt</button></div></div>`;
const aiPromptBox = () => `<div class="promptbox"><pre>${esc(AI_PROMPT)}</pre><button type="button" class="btn sm" data-copy="${esc(AI_PROMPT)}">Copiar prompt</button></div>`;

export function installTabs() {
  const step = (prep, cmd, where, native = false) => `<ol class="howto">
<li>${prep}</li>
<li>${where} e cole este comando:${copy(cmd)}</li>
<li>Aparece um código. Clique em <b>Aprovar</b> na página que abre. Pronto, conectado.</li></ol>
<details class="safebox"><summary>O que esse comando faz? É seguro?</summary>
<ul><li><b>O que faz:</b> baixa o app do Kukylink do nosso site, instala só no seu usuário (não pede senha de administrador) e liga ele junto com o computador. O código é aberto e você pode ler tudo no <a href="https://github.com/kuky13/kukylink">GitHub</a>.</li>
${native ? '<li><b>Como sei que é o app certo:</b> o comando baixa do nosso site e confere o código SHA-256 antes de instalar. O app só acessa a pasta que você escolher.</li>' : '<li><b>Por que pede essas permissões:</b> o <code>--allow-remote=all</code> só deixa o <code>npx</code> baixar de um endereço da internet. O app só acessa a pasta que você escolher.</li>'}
<li><b>Como desinstalar:</b> rode <code>kukylink desinstalar</code> no mesmo terminal.</li>
<li><b>Como revogar o acesso:</b> no painel, remova o computador e as conexões de IA, ou apague a conta. Na hora, nenhuma IA consegue mais usar.</li></ul></details>`;
  return `<div class="tabs ostabs" data-tabs data-os-tabs>
<div class="tablist"><button type="button" data-tab="win" class="on">${LOGO.windows}Windows</button><button type="button" data-tab="mac">${LOGO.apple}Mac</button><button type="button" data-tab="linux">${LOGO.linux}Linux</button><button type="button" data-tab="android">${LOGO.android}Android</button><button type="button" data-tab="muse">${LOGO.meta}Muse</button></div>
<div class="tab on" data-panel="win">${step('Instale o <a href="https://nodejs.org" rel="noopener">Node.js</a> (botão <b>LTS</b>, avançar até o fim). Só na primeira vez.', CMD, 'Abra o <b>PowerShell</b> (procure no menu Iniciar)')}
${nativeBox(NATIVE_PS, 'Abra o <b>PowerShell</b>')}</div>
<div class="tab" data-panel="mac">${step('Instale o <a href="https://nodejs.org" rel="noopener">Node.js</a> (botão <b>LTS</b>). Só na primeira vez.', CMD, 'Abra o <b>Terminal</b> (Cmd + Espaço, digite Terminal)')}
${nativeBox(NATIVE_SH, 'Abra o <b>Terminal</b>')}
<p class="muted small">Se escolher como pasta a Mesa, Documentos, Downloads ou um HD externo, o macOS pede permissão: em Ajustes do Sistema, Privacidade e Segurança, Acesso Total ao Disco, ligue para o <b>node</b>. A pasta padrão (Kukylink, na sua pasta pessoal) não precisa disso.</p></div>
<div class="tab" data-panel="linux">${step('Não precisa instalar mais nada: o app é nativo e leve.', NATIVE_SH, 'Abra o terminal', true)}
<details class="safebox"><summary>Prefere pelo Node.js?</summary><p>Com o Node.js 18 ou mais novo instalado, este comando faz o mesmo:</p>${copy(CMD)}</details></div>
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
  const start = user ? '<a class="btn lg" href="/painel">Abrir meu painel</a>' : '<a class="btn lg" href="/criar-conta">Começar grátis</a><a class="btn lg ghost" href="#como">Ver como funciona</a>';
  const file = (name, cls = '') => `<li class="${cls}"><span class="ficon">${name.endsWith('/') ? '▸' : '▫'}</span>${esc(name)}</li>`;
  const ask = t => `<li><button type="button" class="askchip" data-copy="${esc(t)}" title="Copiar">${esc(t)}</button></li>`;
  return layout({title: 'Conecte ChatGPT, Claude, Grok e Muse ao seu computador', user, body: `
<section class="hero2">
  <h1>Conecte qualquer IA ao seu computador.</h1>
  <p class="lead">O ChatGPT, o Claude ou a IA que você já usa passa a achar, ler e organizar os arquivos do seu computador ou celular. Você instala um app pequeno, aprova um código e pronto.</p>
  <div class="actions">${start}</div>
  <p class="works">IAs: <span>${LOGO.openai} ChatGPT,</span> <span>${LOGO.claude} Claude,</span> <span>Grok e</span> <span>${LOGO.meta} Muse</span></p>
  <p class="works">Funciona no <span>${LOGO.windows} Windows,</span> <span>${LOGO.apple} Mac,</span> <span>${LOGO.linux} Linux e</span> <span>${LOGO.android} Android.</span> <span>iPhone: ainda não.</span></p>
</section>

<section class="demo" aria-label="Exemplo: a IA organizando arquivos">
  <div class="demo-chat">
    <p class="msg me m1">Acha o contrato do João que baixei mês passado e me diz o valor.</p>
    <p class="msg ai m2"><span class="tool">Kukylink procurou em 3 pastas</span>Achei <b>contrato-joao.pdf</b> em Downloads. O valor é <b>R$ 2.400</b>, com pagamento até dia 10.</p>
    <p class="msg me m3">Põe ele numa pasta Contratos junto com os outros.</p>
    <p class="msg ai m4"><span class="tool">Kukylink moveu 4 arquivos</span>Pronto: criei <b>Contratos</b> e movi os 4 contratos para lá.</p>
  </div>
  <div class="demo-files" aria-hidden="true">
    <p class="path">Seu computador › Downloads</p>
    <ul class="files before">${file('contrato-ana.pdf', 'pick')}${file('contrato-joao.pdf', 'pick hit')}${file('ferias-praia.jpg')}${file('contrato-carro.pdf', 'pick')}${file('gastos-novembro.xlsx')}${file('contrato-loja.pdf', 'pick')}</ul>
    <ul class="files after">${file('Contratos/', 'new')}${file('ferias-praia.jpg')}${file('gastos-novembro.xlsx')}</ul>
  </div>
</section>

<section id="como" class="how">
  <h2 class="sec">Como funciona</h2>
  <ol class="timeline">
    <li><h3>Crie a sua conta grátis</h3><p class="muted">Com Google, Discord ou e-mail. Leva uns 2 minutos.</p></li>
    <li><h3>Instale o app e aprove o código</h3><p class="muted">Leva uns 5 a 10 minutos, na primeira vez: instalar o Node.js (ou o Termux no Android), colar um comando no terminal e aprovar o código de 8 letras. A IA só enxerga a pasta que você escolher.</p>${installTabs()}</li>
    <li><h3>Conecte sua IA e escolha a pasta</h3>${connectPromptBox()}<p class="or-manual">Prefere fazer à mão? Nas configurações do ChatGPT, do Claude ou de outra IA que aceite conectores, adicione este link e entre com a sua conta Kukylink:</p>${copy(MCP_URL)}
      <p class="muted small">O passo a passo de cada IA fica no seu <a href="/painel">painel</a>.</p></li>
    <li><h3>Peça do seu jeito</h3><p class="muted">Escreva como falaria com uma pessoa. Clique num exemplo para copiar.</p>
      <ul class="asks">${['Organiza minha pasta Downloads por tipo de arquivo.', 'Lê esse PDF e me faz um resumo de 5 linhas.', 'Acha todas as fotos de 2024 e junta numa pasta.', 'Cria uma planilha com os gastos dessas notas fiscais.', 'Qual arquivo está ocupando mais espaço?', 'Renomeia essas fotos com a data de cada uma.'].map(ask).join('')}</ul></li>
  </ol>
</section>

<section class="trust">
  <h2 class="sec">Você continua no comando</h2>
  <div class="trust-grid">
    <div><h3>Só o que você liberar</h3><p>Por padrão a IA vê uma pasta só, a que você escolheu. Comandos no terminal e o modo Admin (computador inteiro) são opcionais, mais amplos e só funcionam com a sua aprovação. O que ela apagar vai para uma lixeira que dá para recuperar. <a href="/seguranca">Como protegemos você</a>.</p></div>
    <div><h3>Tudo fica registrado</h3><p>O painel mostra cada coisa que a IA fez. Comandos e o acesso ao computador inteiro só acontecem depois que você aprova.</p></div>
    <div><h3>Liga e atualiza sozinho</h3><p>Depois de instalado, o app liga junto com o computador e se atualiza sem você fazer nada. É grátis e o <a href="https://github.com/kuky13/kukylink">código é aberto</a>.</p></div>
  </div>
</section>
<section class="drippyband"><img src="${drippyArt()}" alt="Drippy, a gatinha do Kukylink, de óculos redondos e moletom verde-água" width="1200" height="675" loading="lazy">
<div><p class="eyebrow">Comunidade</p><h2>Ficou com dúvida? A Drippy responde</h2><p>Nosso Discord é o canal oficial de atendimento: relate bugs, tire dúvidas e converse com a comunidade. A Drippy responde na hora, até em call de voz, e avisa cada novidade.</p>
<div class="actions"><a class="btn" href="/discord">Entrar no Discord</a><a class="btn ghost" href="/comunidade">Conheça a Drippy</a></div></div></section>`});
}

// Brand logos (inline SVG, so they work with the strict CSP). Discord and WhatsApp marks from Simple Icons (CC0).
export const LOGO = {
  claude: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#D97757" d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/></svg>',
  gemini: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#8E75B2" d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81"/></svg>',
  openai: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" fill="#f5f5f7" aria-hidden="true"><path fill="#f5f5f7" d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"></path></svg>',
  codex: '<svg class="logo color" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M19.503 0H4.496A4.496 4.496 0 000 4.496v15.007A4.496 4.496 0 004.496 24h15.007A4.496 4.496 0 0024 19.503V4.496A4.496 4.496 0 0019.503 0z" fill="#fff"></path><path d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z" fill="url(#lobe-icons-codex-_R_0_)"></path><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-codex-_R_0_" x1="12" x2="12" y1="3" y2="21"><stop stop-color="#B1A7FF"></stop><stop offset=".5" stop-color="#7A9DFF"></stop><stop offset="1" stop-color="#3941FF"></stop></linearGradient></defs></svg>',
  chat: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="#10A37F" stroke-width="2" stroke-linejoin="round" d="M4 5h16v11H9l-5 4z"/></svg>',
  terminal: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="2.5" y="4" width="19" height="16" rx="3" fill="none" stroke="#ff8a3d" stroke-width="2"/><path fill="none" stroke="#ff8a3d" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m7 10 3 2.5L7 15m5 0h5"/></svg>',
  plug: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="#b7b0c0" stroke-width="2" stroke-linecap="round" d="M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0zm6 9v4"/></svg>',
  // Brand marks from Simple Icons (CC0); Windows drawn as its four squares.
  windows: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#0078D4" d="M0 0h11.377v11.372H0zM12.623 0H24v11.372H12.623zM0 12.628h11.377V24H0zM12.623 12.628H24V24H12.623z"/></svg>',
  apple: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#f5f5f7" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg>',
  linux: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#FCC624" d="M12.504 0c-.155 0-.315.008-.48.021-4.226.333-3.105 4.807-3.17 6.298-.076 1.092-.3 1.953-1.05 3.02-.885 1.051-2.127 2.75-2.716 4.521-.278.832-.41 1.684-.287 2.489a.424.424 0 00-.11.135c-.26.268-.45.6-.663.839-.199.199-.485.267-.797.4-.313.136-.658.269-.864.68-.09.189-.136.394-.132.602 0 .199.027.4.055.536.058.399.116.728.04.97-.249.68-.28 1.145-.106 1.484.174.334.535.47.94.601.81.2 1.91.135 2.774.6.926.466 1.866.67 2.616.47.526-.116.97-.464 1.208-.946.587-.003 1.23-.269 2.26-.334.699-.058 1.574.267 2.577.2.025.134.063.198.114.333l.003.003c.391.778 1.113 1.132 1.884 1.071.771-.06 1.592-.536 2.257-1.306.631-.765 1.683-1.084 2.378-1.503.348-.199.629-.469.649-.853.023-.4-.2-.811-.714-1.376v-.097l-.003-.003c-.17-.2-.25-.535-.338-.926-.085-.401-.182-.786-.492-1.046h-.003c-.059-.054-.123-.067-.188-.135a.357.357 0 00-.19-.064c.431-1.278.264-2.55-.173-3.694-.533-1.41-1.465-2.638-2.175-3.483-.796-1.005-1.576-1.957-1.56-3.368.026-2.152.236-6.133-3.544-6.139zm.529 3.405h.013c.213 0 .396.062.584.198.19.135.33.332.438.533.105.259.158.459.166.724 0-.02.006-.04.006-.06v.105a.086.086 0 01-.004-.021l-.004-.024a1.807 1.807 0 01-.15.706.953.953 0 01-.213.335.71.71 0 00-.088-.042c-.104-.045-.198-.064-.284-.133a1.312 1.312 0 00-.22-.066c.05-.06.146-.133.183-.198.053-.128.082-.264.088-.402v-.02a1.21 1.21 0 00-.061-.4c-.045-.134-.101-.2-.183-.333-.084-.066-.167-.132-.267-.132h-.016c-.093 0-.176.03-.262.132a.8.8 0 00-.205.334 1.18 1.18 0 00-.09.4v.019c.002.089.008.179.02.267-.193-.067-.438-.135-.607-.202a1.635 1.635 0 01-.018-.2v-.02a1.772 1.772 0 01.15-.768c.082-.22.232-.406.43-.533a.985.985 0 01.594-.2zm-2.962.059h.036c.142 0 .27.048.399.135.146.129.264.288.344.465.09.199.14.4.153.667v.004c.007.134.006.2-.002.266v.08c-.03.007-.056.018-.083.024-.152.055-.274.135-.393.2.012-.09.013-.18.003-.267v-.015c-.012-.133-.04-.2-.082-.333a.613.613 0 00-.166-.267.248.248 0 00-.183-.064h-.021c-.071.006-.13.04-.186.132a.552.552 0 00-.12.27.944.944 0 00-.023.33v.015c.012.135.037.2.08.334.046.134.098.2.166.268.01.009.02.018.034.024-.07.057-.117.07-.176.136a.304.304 0 01-.131.068 2.62 2.62 0 01-.275-.402 1.772 1.772 0 01-.155-.667 1.759 1.759 0 01.08-.668 1.43 1.43 0 01.283-.535c.128-.133.26-.2.418-.2zm1.37 1.706c.332 0 .733.065 1.216.399.293.2.523.269 1.052.468h.003c.255.136.405.266.478.399v-.131a.571.571 0 01.016.47c-.123.31-.516.643-1.063.842v.002c-.268.135-.501.333-.775.465-.276.135-.588.292-1.012.267a1.139 1.139 0 01-.448-.067 3.566 3.566 0 01-.322-.198c-.195-.135-.363-.332-.612-.465v-.005h-.005c-.4-.246-.616-.512-.686-.71-.07-.268-.005-.47.193-.6.224-.135.38-.271.483-.336.104-.074.143-.102.176-.131h.002v-.003c.169-.202.436-.47.839-.601.139-.036.294-.065.466-.065zm2.8 2.142c.358 1.417 1.196 3.475 1.735 4.473.286.534.855 1.659 1.102 3.024.156-.005.33.018.513.064.646-1.671-.546-3.467-1.089-3.966-.22-.2-.232-.335-.123-.335.59.534 1.365 1.572 1.646 2.757.13.535.16 1.104.021 1.67.067.028.135.06.205.067 1.032.534 1.413.938 1.23 1.537v-.043c-.06-.003-.12 0-.18 0h-.016c.151-.467-.182-.825-1.065-1.224-.915-.4-1.646-.336-1.77.465-.008.043-.013.066-.018.135-.068.023-.139.053-.209.064-.43.268-.662.669-.793 1.187-.13.533-.17 1.156-.205 1.869v.003c-.02.334-.17.838-.319 1.35-1.5 1.072-3.58 1.538-5.348.334a2.645 2.645 0 00-.402-.533 1.45 1.45 0 00-.275-.333c.182 0 .338-.03.465-.067a.615.615 0 00.314-.334c.108-.267 0-.697-.345-1.163-.345-.467-.931-.995-1.788-1.521-.63-.4-.986-.87-1.15-1.396-.165-.534-.143-1.085-.015-1.645.245-1.07.873-2.11 1.274-2.763.107-.065.037.135-.408.974-.396.751-1.14 2.497-.122 3.854a8.123 8.123 0 01.647-2.876c.564-1.278 1.743-3.504 1.836-5.268.048.036.217.135.289.202.218.133.38.333.59.465.21.201.477.335.876.335.039.003.075.006.11.006.412 0 .73-.134.997-.268.29-.134.52-.334.74-.4h.005c.467-.135.835-.402 1.044-.7zm2.185 8.958c.037.6.343 1.245.882 1.377.588.134 1.434-.333 1.791-.765l.211-.01c.315-.007.577.01.847.268l.003.003c.208.199.305.53.391.876.085.4.154.78.409 1.066.486.527.645.906.636 1.14l.003-.007v.018l-.003-.012c-.015.262-.185.396-.498.595-.63.401-1.746.712-2.457 1.57-.618.737-1.37 1.14-2.036 1.191-.664.053-1.237-.2-1.574-.898l-.005-.003c-.21-.4-.12-1.025.056-1.69.176-.668.428-1.344.463-1.897.037-.714.076-1.335.195-1.814.12-.465.308-.797.641-.984l.045-.022zm-10.814.049h.01c.053 0 .105.005.157.014.376.055.706.333 1.023.752l.91 1.664.003.003c.243.533.754 1.064 1.189 1.637.434.598.77 1.131.729 1.57v.006c-.057.744-.48 1.148-1.125 1.294-.645.135-1.52.002-2.395-.464-.968-.536-2.118-.469-2.857-.602-.369-.066-.61-.2-.723-.4-.11-.2-.113-.602.123-1.23v-.004l.002-.003c.117-.334.03-.752-.027-1.118-.055-.401-.083-.71.043-.94.16-.334.396-.4.69-.533.294-.135.64-.202.915-.47h.002v-.002c.256-.268.445-.601.668-.838.19-.201.38-.336.663-.336zm7.159-9.074c-.435.201-.945.535-1.488.535-.542 0-.97-.267-1.28-.466-.154-.134-.28-.268-.373-.335-.164-.134-.144-.333-.074-.333.109.016.129.134.199.2.096.066.215.2.36.333.292.2.68.467 1.167.467.485 0 1.053-.267 1.398-.466.195-.135.445-.334.648-.467.156-.136.149-.267.279-.267.128.016.034.134-.147.332a8.097 8.097 0 01-.69.468zm-1.082-1.583V5.64c-.006-.02.013-.042.029-.05.074-.043.18-.027.26.004.063 0 .16.067.15.135-.006.049-.085.066-.135.066-.055 0-.092-.043-.141-.068-.052-.018-.146-.008-.163-.065zm-.551 0c-.02.058-.113.049-.166.066-.047.025-.086.068-.14.068-.05 0-.13-.02-.136-.068-.01-.066.088-.133.15-.133.08-.031.184-.047.259-.005.019.009.036.03.03.05v.02h.003z"/></svg>',
  android: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#3DDC84" d="M18.4395 5.5586c-.675 1.1664-1.352 2.3318-2.0274 3.498-.0366-.0155-.0742-.0286-.1113-.043-1.8249-.6957-3.484-.8-4.42-.787-1.8551.0185-3.3544.4643-4.2597.8203-.084-.1494-1.7526-3.021-2.0215-3.4864a1.1451 1.1451 0 0 0-.1406-.1914c-.3312-.364-.9054-.4859-1.379-.203-.475.282-.7136.9361-.3886 1.5019 1.9466 3.3696-.0966-.2158 1.9473 3.3593.0172.031-.4946.2642-1.3926 1.0177C2.8987 12.176.452 14.772 0 18.9902h24c-.119-1.1108-.3686-2.099-.7461-3.0683-.7438-1.9118-1.8435-3.2928-2.7402-4.1836a12.1048 12.1048 0 0 0-2.1309-1.6875c.6594-1.122 1.312-2.2559 1.9649-3.3848.2077-.3615.1886-.7956-.0079-1.1191a1.1001 1.1001 0 0 0-.8515-.5332c-.5225-.0536-.9392.3128-1.0488.5449zm-.0391 8.461c.3944.5926.324 1.3306-.1563 1.6503-.4799.3197-1.188.0985-1.582-.4941-.3944-.5927-.324-1.3307.1563-1.6504.4727-.315 1.1812-.1086 1.582.4941zM7.207 13.5273c.4803.3197.5506 1.0577.1563 1.6504-.394.5926-1.1038.8138-1.584.4941-.48-.3197-.5503-1.0577-.1563-1.6504.4008-.6021 1.1087-.8106 1.584-.4941z"/></svg>',
  meta: '<svg class="logo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#0467DF" d="M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z"/></svg>',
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
  if (codes) b.push(`<a class="btn social" href="/entrar/codigo${q}">${waReady() ? LOGO.whatsapp : ''}${dcReady() ? LOGO.discord : ''}${LOGO.email}${LOGO.app}Entrar só com código</a><p class="muted small center">Código por e-mail${waReady() ? ', WhatsApp' : ''}${dcReady() ? ', Discord' : ''} ou app autenticador, sem senha.</p>`);
  const terms = true ? '<p class="muted small center">Ao continuar com Google, Discord ou código, você aceita os <a href="/termos">Termos de uso</a> e a <a href="/privacidade">Política de privacidade</a>.</p>' : '';
  return b.length ? `<div class="socials">${b.join('')}</div>${terms}<p class="or"><span>ou com e-mail e senha</span></p>` : '';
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
${mode === 'open' ? easyLogin(next, 'Criar', false) : ''}<form method="post" action="/criar-conta" class="form"><input type="hidden" name="voltar" value="${esc(next)}">
${mode === 'invite' ? `<label>Código de convite<input name="convite" required value="${esc(invite)}" autocomplete="off"><small>O acesso é por convite. Peça o seu para quem te indicou.</small></label>` : ''}
<label>Nome<input name="nome" required maxlength="60" value="${esc(name)}" autocomplete="name"></label>
<label>E-mail<input name="email" type="email" required value="${esc(email)}" autocomplete="email"></label>
<label>Senha<input name="senha" type="password" required minlength="10" autocomplete="new-password"><small>Mínimo de 10 caracteres.</small></label>
<label>Data de nascimento<input name="nascimento" type="date" required min="1900-01-01" max="${new Date().toISOString().slice(0, 10)}" autocomplete="bday"><small>Usamos só para conferir a idade. A data não fica guardada.</small></label>
<label class="check"><input type="checkbox" name="maior" value="1" required><span>Declaro que tenho <b>18 anos ou mais</b> e que a data acima é verdadeira.</span></label>
<label class="check"><input type="checkbox" name="termos" value="1" required><span>Ao criar a conta com e-mail e senha, li e aceito os <a href="/termos" target="_blank">Termos de uso</a> e a <a href="/privacidade" target="_blank">Política de privacidade</a>.</span></label>
<button class="btn">Criar conta</button></form><p class="muted small">O Kukylink é só para maiores de 18 anos. Criando com Google ou Discord, pedimos a idade logo depois. Depois de criar a conta você já entra no painel (não pedimos confirmação de e-mail) e o próximo passo é instalar o app.</p><p class="muted">Já tem conta? <a href="/entrar">Entrar</a></p></section>`});
}

// Age check: once per account (made before the rule, or with Google/Discord). blocked: the person declared under 18.
export function agePage({user, csrf, next = '/painel', error, blocked}) {
  if (blocked) return layout({title: 'Conta bloqueada', user: {...user, csrf}, body: `<section class="card narrow"><h1>Conta bloqueada</h1>
<p>Você informou que tem menos de 18 anos. O Kukylink é só para adultos, porque dá a uma IA acesso aos arquivos e comandos de um computador. Por isso a conta ficou bloqueada: as IAs conectadas e as chaves de acesso pararam de funcionar.</p>
<p>Se você quiser, pode apagar a conta e todos os dados dela agora. Se a data foi digitada errada, fale com o <a href="/suporte">suporte</a>.</p>
<form method="post" action="/idade/apagar" data-confirm="Apagar a conta e todos os dados dela para sempre?">${csrfField(csrf)}<button class="btn danger">Apagar minha conta</button></form></section>`});
  return layout({title: 'Confirme sua idade', user: {...user, csrf}, body: `<section class="card narrow"><h1>Confirme sua idade</h1>
<p>O Kukylink dá a uma IA acesso aos arquivos e comandos do seu computador, então é só para maiores de 18 anos. Confirme uma vez e pronto.</p>${error ? `<p class="alert">${esc(error)}</p>` : ''}
<form method="post" action="/idade" class="form">${csrfField(csrf)}<input type="hidden" name="voltar" value="${esc(next)}">
<label>Data de nascimento<input name="nascimento" type="date" required min="1900-01-01" max="${new Date().toISOString().slice(0, 10)}" autocomplete="bday"><small>Usamos só para conferir a idade. A data não fica guardada.</small></label>
<label class="check"><input type="checkbox" name="maior" value="1" required><span>Declaro que tenho <b>18 anos ou mais</b> e que a data acima é verdadeira.</span></label>
<button class="btn">Confirmar</button></form>
<p class="muted small">Seguimos o ECA Digital (Lei 15.211/2025): a data serve só para esta conferência e é descartada. Guardamos apenas que você confirmou ter 18 anos ou mais.</p></section>`});
}

export function consentPage({user, csrf, client, params, redirectHost}) {
  const hidden = Object.entries(params).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
  return layout({title: 'Autorizar conexão', user: {...user, csrf}, body: `<section class="card narrow"><p class="eyebrow">Autorizar conexão</p>
<h1>${esc(client.name)} quer acessar seus computadores</h1>
<p>Conectado como <b>${esc(user.email)}</b>. Ao permitir, esse aplicativo poderá usar as ferramentas do Kukylink nos computadores da sua conta, dentro da pasta e das permissões definidas em cada computador.</p>
<ul class="ticks"><li>Ver quais computadores estão online</li><li>Ler e procurar arquivos nas pastas compartilhadas</li><li>Criar, editar, mover e mandar arquivos para a lixeira, onde a edição estiver ligada</li></ul>
<p class="muted">Retorno para: <code>${esc(redirectHost)}</code>. Você pode revogar quando quiser no painel.</p>
<form method="post" action="/oauth/authorize" class="actions">${csrfField(csrf)}${hidden}
<button class="btn lg" name="decision" value="allow">Permitir</button><button class="btn lg ghost" name="decision" value="deny">Cancelar</button></form></section>`});
}

function connectBlock() {
  const t = (id, logo, name, on) => `<button type="button" data-tab="${id}"${on ? ' class="on"' : ''}>${logo}${name}</button>`;
  return `<p class="muted">Escolha a sua IA, copie o prompt e mande no chat dela. Ela se conecta sozinha ou te guia pelos menus.</p><div class="tabs" data-tabs>
  <div class="tablist">${t('claude', LOGO.claude, 'Claude', 1)}${t('chatgpt', LOGO.openai, 'ChatGPT')}${t('gemini', LOGO.gemini, 'Gemini')}${t('muse', LOGO.meta, 'Muse')}${t('term', LOGO.terminal, 'Terminal')}${t('other', LOGO.plug, 'Outras')}</div>
  <div class="tab on" data-panel="claude">${promptFor('claude', 'Claude')}${manual(`<ol><li>No claude.ai, abra <b>Configurações → Conectores</b>.</li><li>Clique em <b>Adicionar conector personalizado</b>, dê o nome <b>Kukylink</b> e cole a URL:<br>${copy(MCP_URL)}</li><li>Clique em <b>Conectar</b>, entre com esta conta e aperte <b>Permitir</b>.</li><li>Na conversa, ative o Kukylink no menu de ferramentas e peça, por exemplo: "liste os arquivos do meu computador".</li></ol><p class="muted">Vale também para o Claude Desktop e o app de celular, que usam a mesma conta.</p>`)}</div>
  <div class="tab" data-panel="chatgpt">${promptFor('chatgpt', 'ChatGPT')}${manual(`<ol><li>No ChatGPT, abra <b>Configurações → Apps e Conectores → Configurações avançadas</b> e ative o <b>Modo desenvolvedor</b>.</li><li>Volte e clique em <b>Criar</b>. Nome: <b>Kukylink</b>. URL do servidor MCP:<br>${copy(MCP_URL)}</li><li>Autenticação: <b>OAuth</b>. Confirme, entre com esta conta e aperte <b>Permitir</b>.</li></ol>`)}</div>
  <div class="tab" data-panel="gemini">${promptFor('gemini', 'Gemini')}${manual(`<ol><li>No Gemini (web), abra <b>Customization → Connected Services</b>.</li><li>Clique em <b>+ Custom</b> e cole a URL:<br>${copy(MCP_URL)}</li><li>Conclua o login com esta conta e aperte <b>Permitir</b>.</li></ol><p class="muted">Se a opção não aparecer, pode ser limitação de região ou do tipo de conta.</p>`)}</div>
  <div class="tab" data-panel="muse"><p>Copie e mande no chat do <b>Muse</b>: ele cria o conector com login pela sua conta, confere se funcionou e guarda para as próximas conversas.</p>${musePromptBox()}<p class="muted">Ele vai te mandar um link de autorização: abra, entre com esta conta e aperte <b>Permitir</b>. Para o Muse também rodar comandos no computador dele, use a aba <b>Muse</b> em "Adicionar computador".</p></div>
  <div class="tab" data-panel="term"><div class="tabs sub" data-tabs><div class="tablist">${t('code', LOGO.claude, 'Claude Code', 1)}${t('codex', LOGO.codex, 'Codex')}${t('local', LOGO.terminal, 'Outra IA com terminal')}</div>
    <div class="tab on" data-panel="code">${promptFor('code', 'Claude Code')}${manual(`<p>Instale o plugin (gratuito) dentro do Claude Code:</p>${copy(`/plugin marketplace add ${BASE}/claude.git`)}${copy('/plugin install kukylink@kukylink')}<p>Ou só o servidor MCP, no terminal:</p>${copy(`claude mcp add --transport http kukylink ${MCP_ADV}`)}<p>Depois rode <code>/mcp</code> dentro do Claude Code, escolha <b>kukylink</b> e faça login.</p><p class="muted">Este endereço (<code>/mcp/avancado</code>) inclui a ferramenta de comandos de terminal, que você aprova no painel. O endereço normal <code>/mcp</code> tem só as ferramentas de arquivos.</p>`)}</div>
    <div class="tab" data-panel="codex">${promptFor('codex', 'Codex')}${manual(`${copy(`codex mcp add kukylink --url ${MCP_URL}`)}${copy('codex mcp login kukylink')}<p class="muted">Para comandos de terminal (aprovados no painel), use <code>${esc(MCP_ADV)}</code> no lugar.</p>`)}</div>
    <div class="tab" data-panel="local"><p>Para uma IA que roda no próprio computador (um agente numa VM, por exemplo): ela instala o Kukylink ali e te manda o link para aprovar. Copie e mande no chat dela:</p>${aiPromptBox()}<p>Depois de aprovado, a IA ganha acesso total à conta e usa:</p>${copy('kukylink computadores')}${copy('kukylink rodar NOME-DO-PC "comando"')}<p class="muted">Também tem <code>kukylink ferramentas</code>, <code>kukylink chamar</code> e <code>kukylink mcp</code> (MCP local). Não precisa de token.</p></div></div></div>
  <div class="tab" data-panel="other"><p>Para qualquer outra IA que aceite conectores, plugins ou servidores MCP. Copie e mande no chat dela:</p><div class="promptbox"><pre>${esc(CONNECT_PROMPT)}</pre><button type="button" class="btn sm" data-copy="${esc(CONNECT_PROMPT)}">Copiar prompt</button></div>${manual(`<p>Qualquer IA que aceite <b>conectores</b>, <b>plugins</b> ou <b>servidores MCP</b>: adicione um com este link e, quando ela pedir login, entre com esta conta.</p>${copy(MCP_URL)}<p>Se a IA pedir uma <b>chave</b> em vez de login, crie um <b>token de API</b> abaixo e configure:</p>${copy(MCP_URL)}<p class="muted">Com comandos de terminal (aprovados no painel): <code>${esc(MCP_ADV)}</code></p><p>Cabeçalho: <code>Authorization: Bearer SEU_TOKEN</code>. No Codex (<code>~/.codex/config.toml</code>):</p>
  <pre>[mcp_servers.kukylink]\nurl = "${esc(MCP_ADV)}"\nbearer_token_env_var = "KUKYLINK_TOKEN"</pre>`)}</div>
</div>`;
}

export function telaPage({user, csrf, device: d, sess}) {
  const state = d.paused ? 'O aparelho está pausado no painel.' : !d.online ? 'O aparelho está offline.' : d.tela !== 'ask' ? 'O controle de tela está desligado nesse aparelho. Ligue no app Kukylink dele (Ajustes, Controle de tela).' : '';
  return layout({title: `Tela de ${d.name}`, user, wide: true, body: `<section class="card tela-page" id="tela" data-id="${esc(d.id)}" data-csrf="${esc(csrf)}" data-android="${d.android ? 1 : 0}" data-ativo="${sess ? esc(sess.mode) : ''}">
<div class="row tela-top"><a class="btn sm ghost" href="/painel">Voltar</a><h1 class="tela-title">${esc(d.name)}</h1></div>
${state ? `<p class="muted">${esc(state)}</p>` : `<div class="tela-start" ${sess ? 'hidden' : ''}><p>Veja a tela desse aparelho daqui, por até 30 minutos. No aparelho aparece um aviso o tempo todo, e quem estiver nele pode parar quando quiser.</p>
<div class="actions"><button class="btn" data-tela-iniciar="controlar">Ver e controlar</button><button class="btn ghost" data-tela-iniciar="ver">Só ver</button></div></div>
<div class="tela-live" ${sess ? '' : 'hidden'}>
<div class="tela-bar"><span class="badge warn" data-tela-modo>${sess?.mode === 'controlar' ? 'controlando' : 'vendo'}</span><span class="muted small" data-tela-status>Conectando…</span><button class="btn sm danger" data-tela-parar>Parar</button></div>
<div class="tela-screen"><img data-tela-img alt="Tela de ${esc(d.name)}"></div>
<div class="tela-keys" data-tela-ctl><button class="btn sm ghost" data-key="back">Voltar</button><button class="btn sm ghost" data-key="home">Início</button><button class="btn sm ghost" data-key="recents">Recentes</button><button class="btn sm ghost" data-key="enter">Enter</button><button class="btn sm ghost" data-scroll="-1">Rolar ↑</button><button class="btn sm ghost" data-scroll="1">Rolar ↓</button></div>
<form class="tela-type" data-tela-ctl data-tela-type><input name="texto" maxlength="400" autocomplete="off" placeholder="Digitar no aparelho (não use para senhas)" aria-label="Texto para digitar"><button class="btn sm">Digitar</button></form>
<p class="muted small" data-tela-ctl>Toque na imagem para tocar no aparelho. Segure para um toque longo.</p>
</div>`}
</section><script src="/static/tela.js" defer></script>`});
}

const telaBadge = d => d.tela ? `<span class="badge warn">${d.tela.mode === 'controlar' ? 'IA controlando a tela' : 'IA vendo a tela'}</span>` : d.caps.tela === 'ask' ? '<span class="badge">tela com aprovação</span>' : '';
const adminBadge = d => d.caps.admin === 'always' ? '<span class="badge warn">admin sempre ligado</span>'
  : d.adminUntil ? '<span class="badge warn">modo admin ativo</span>' : d.caps.admin === 'ask' ? '<span class="badge">admin com aprovação</span>' : '';

// "Permissões" block of a computer card: presets plus each switch. Needs agent 3.10+ (it applies what the site saves).
const seg = (name, cur, opts) => `<div class="seg">${opts.map(([v, label]) => `<label><input type="radio" name="${name}" value="${v}"${v === cur ? ' checked' : ''}><span>${label}</span></label>`).join('')}</div>`;
function permsBlock(d, csrf) {
  const c = d.caps || {}, ver = (d.agent || '').replace(/-(node|rust)$/, '');
  if (!d.online && !c.admin) return '';
  if (!ver || newer('3.10.0', ver)) return `<p class="muted small">Para mudar permissões por aqui, o app deste computador precisa da versão 3.10 (atualiza sozinho).</p>`;
  const all = c.write && c.commands && c.approval === 'none' && c.admin === 'always';
  const act = `/painel/dispositivos/${d.id}/permissoes`;
  return `<details class="perms"${all ? '' : ''}><summary>Permissões${all ? ' <span class="badge warn">tudo liberado</span>' : ''}</summary><p class="permhelp">O que a IA pode fazer aqui ${HELP.permissoes()}</p>
    <div class="presets">
      <form method="post" action="${act}" data-confirm="Liberar TUDO em ${esc(d.name)}? Qualquer IA da sua conta poderá ler, mudar e apagar arquivos e rodar comandos no computador inteiro, sem pedir. Você recebe um aviso de segurança.">${csrfField(csrf)}<input type="hidden" name="preset" value="tudo"><button class="btn sm danger"${all ? ' disabled' : ''}>Sempre permitir tudo</button></form>
      <form method="post" action="${act}">${csrfField(csrf)}<input type="hidden" name="preset" value="padrao"><button class="btn sm ghost">Voltar ao padrão</button></form>
    </div>
    <form method="post" action="${act}" class="permgrid">${csrfField(csrf)}
      <span>Edição de arquivos</span>${seg('edicao', c.write ? 'on' : 'off', [['on', 'Ligada'], ['off', 'Só leitura']])}
      <span>Comandos no terminal</span>${seg('comandos', c.commands ? 'on' : 'off', [['on', 'Ligados'], ['off', 'Desligados']])}
      <span>Aprovar comandos</span>${seg('aprovacao', c.approval === 'none' ? 'sempre' : 'pedir', [['pedir', 'Pedir'], ['sempre', 'Sempre']])}
      <span>Modo admin <small class="muted">(computador inteiro)</small></span>${seg('admin', {off: 'off', ask: 'pedir', always: 'sempre'}[c.admin] || 'pedir', [['off', 'Desligado'], ['pedir', 'Pedir'], ['sempre', 'Sempre']])}
      <button class="btn sm">Salvar permissões</button>
    </form>
    <p class="muted small">Também dá pra mudar no próprio computador: <code>kukylink painel</code>.</p></details>`;
}

const ACTION_LABEL = {list_directory: 'listou uma pasta', read_file: 'leu um arquivo', file_info: 'viu detalhes de arquivo', search_files: 'procurou arquivos',
  grep: 'buscou texto', write_file: 'escreveu um arquivo', edit_file: 'editou um arquivo', create_directory: 'criou uma pasta', move_path: 'moveu ou renomeou',
  delete_path: 'mandou para a lixeira', run_command: 'rodou um comando', comando_aprovado: 'você aprovou um comando', admin_aprovado: 'você liberou o modo admin',
  admin_recusado: 'você recusou o modo admin', admin_encerrado: 'modo admin encerrado', tela_ver: 'viu a tela', tela_agir: 'agiu na tela', tela_parar: 'parou o controle de tela', tela_aprovado: 'você liberou o controle de tela', tela_recusado: 'você recusou o controle de tela', tela_encerrada: 'controle de tela encerrado', tela_parada_no_aparelho: 'você parou o controle de tela no aparelho', login: 'entrou na conta', token_criado: 'chave criada',
  computador_pareado: 'computador conectado', computador_pausado: 'computador pausado', computador_religado: 'computador religado', permissoes_alteradas: 'permissões alteradas', comandos_liberados: 'você liberou os próximos comandos', computador_removido: 'computador removido', ia_conectada: 'IA conectada'};

// Device kinds the owner can pick (the icon in the dashboard orbit).
const KIND_LABEL = {notebook: 'Notebook', desktop: 'PC de mesa', phone: 'Celular', server: 'Servidor', cloud: 'Máquina na nuvem'};
// Data for the animated dashboard, read by orbita.js. A JSON block never runs, so the CSP allows it; "<" is escaped so it can't close the tag.
const jsonBlock = (id, v) => `<script type="application/json" id="${id}">${JSON.stringify(v).replace(/</g, '\\u003c')}</script>`;
// The dashboard logo: a K while nothing is connected, the link mark once something is (orbita.js morphs it).
const ORBIT_CORE = `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="orb-lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8a1f"/><stop offset="1" stop-color="#ff5a00"/></linearGradient></defs><g fill="none" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"><g class="kk"><path class="k1" d="M21 15v34" stroke="#f8e6c8"/><path class="k2" d="M43.5 15L28.5 30.5" stroke="url(#orb-lg)"/><path class="k3" d="M32.5 34.5L44 49" stroke="url(#orb-lg)"/></g><g class="lnk"><g class="la"><path d="M28.5 35.5l-5.2 5.2a7.2 7.2 0 0 1-10.2-10.2l7.4-7.4a7.2 7.2 0 0 1 10.2 0" stroke="#f8e6c8"/></g><g class="lb"><path d="M35.5 28.5l5.2-5.2a7.2 7.2 0 0 1 10.2 10.2l-7.4 7.4a7.2 7.2 0 0 1-10.2 0" stroke="url(#orb-lg)"/></g><path class="lm" d="M26 38l12-12" stroke="url(#orb-lg)"/></g></g></svg>`;

export function dashboard({user, csrf, devices, devData = [], conns, tokens, activity, newToken, flash, sec = {}, plan}) {
  const u = {...user, csrf};
  const kindOf = Object.fromEntries(devData.map(d => [d.id, d.kind]));
  const anyPaused = devices.some(d => d.paused);
  const dev = devices.map(d => `<li class="dev${d.paused ? ' paused' : ''}" id="dev-${d.id}" data-id="${d.id}"><div class="devhead"><span class="dot ${d.online && !d.paused ? 'on' : ''}" title="${d.paused ? 'pausado' : d.online ? 'online' : 'offline'}"></span>
    <b>${esc(d.name)}</b><span class="muted">${esc(d.os || '')}${d.agent ? ' · app v' + esc(d.agent.replace(/-(node|rust)$/, '')) + (d.agent.endsWith('-rust') ? ' nativo' : '') + (newer(agentVersion(), d.agent.replace(/-(node|rust)$/, '')) ? ' <span class="badge">atualizando</span>' : '') : ''}${d.legacy ? ' · agente antigo' : ''}</span></div>
    <form method="post" action="/painel/dispositivos/${d.id}/${d.paused ? 'religar' : 'pausar'}" class="row pauserow">${csrfField(csrf)}<span class="muted small">${d.paused ? '<b>Pausado.</b> Nenhuma IA consegue usar este computador.' : 'A IA pode usar este computador.'}</span><button class="btn sm${d.paused ? '' : ' ghost'}">${d.paused ? 'Religar' : 'Pausar'}</button></form>
    <div class="badges">${d.paused ? '<span class="badge warn">pausado</span>' : ''}<span class="badge">${d.online ? 'online' : 'visto ' + ago(d.last_seen)}</span>${d.place ? `<span class="badge" title="local aproximado pelo IP">📍 ${esc(d.place)}</span>` : ''}${d.workspace ? `<span class="badge">pasta: ${esc(d.workspace)}</span>` : ''}
    <span class="badge ${d.caps.write ? 'yes' : ''}">${d.caps.write ? 'edição ligada' : 'só leitura'}</span><span class="badge ${d.caps.commands ? (d.caps.approval === 'none' ? 'warn' : 'yes') : ''}">${!d.caps.commands ? 'sem comandos' : d.caps.approval === 'none' ? 'comandos sem aprovação' : 'comandos com aprovação'}</span>${adminBadge(d)}${telaBadge(d)}</div>
    ${d.trustUntil ? `<form method="post" action="/painel/dispositivos/${d.id}/comandos/encerrar" class="row">${csrfField(csrf)}<span class="muted small">Comandos liberados sem perguntar até ${new Date(d.trustUntil).toLocaleString('pt-BR', {day: '2-digit', month: '2-digit', year: d.trustUntil - Date.now() > 300 * 86400e3 ? 'numeric' : undefined, hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo'})}</span><button class="btn sm danger">Voltar a pedir aprovação</button></form>` : ''}
    ${d.caps.tela === 'ask' && d.online && !d.paused ? `<div class="row"><a class="btn sm" href="/painel/tela/${esc(d.id)}">Ver e controlar a tela</a></div>` : ''}
    ${d.tela ? `<form method="post" action="/painel/dispositivos/${d.id}/tela/encerrar" class="row">${csrfField(csrf)}<span class="muted small">${d.tela.mode === 'controlar' ? 'A IA pode ver e controlar a tela' : 'A IA pode ver a tela'} até ${new Date(d.tela.until).toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo'})}</span><button class="btn sm danger">Encerrar controle de tela</button></form>` : ''}
    ${d.adminUntil && d.caps.admin !== 'always' ? `<form method="post" action="/painel/dispositivos/${d.id}/admin/encerrar" class="row">${csrfField(csrf)}<span class="muted small">Modo admin ativo até ${new Date(d.adminUntil).toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo'})}</span><button class="btn sm danger">Encerrar modo admin</button></form>` : ''}
    ${permsBlock(d, csrf)}
    <details><summary>Gerenciar</summary><form method="post" action="/painel/dispositivos/${d.id}/renomear" class="row">${csrfField(csrf)}<input name="nome" value="${esc(d.name)}" maxlength="60" required><button class="btn sm ghost">Renomear</button></form>
    <form method="post" action="/painel/dispositivos/${d.id}/tipo" class="row">${csrfField(csrf)}<select name="tipo" aria-label="Tipo de aparelho">${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}"${kindOf[d.id] === k ? ' selected' : ''}>${l}</option>`).join('')}</select><button class="btn sm ghost">Trocar tipo</button></form>
    <form method="post" action="/painel/dispositivos/${d.id}/remover" data-confirm="Remover ${esc(d.name)}? O app desse computador vai precisar ser pareado de novo.">${csrfField(csrf)}<button class="btn sm danger">Remover computador</button></form></details></li>`).join('');
  return layout({title: 'Painel', user: u, wide: true, body: `
${flash ? `<p class="flash">${esc(flash)}</p>` : ''}
${!sec.mfa || !sec.recovery ? `<p class="nudge">🔒 <b>Proteja sua conta:</b> ${!sec.mfa ? 'ative a verificação em 2 etapas' : ''}${!sec.mfa && !sec.recovery ? ' e ' : ''}${!sec.recovery ? 'cadastre um e-mail de recuperação ou telefone' : ''}. <a href="/painel/seguranca">Fazer agora</a></p>` : ''}
<h1 class="pagetitle">Olá, ${esc(user.name.split(' ')[0])}</h1>
${plan ? planCard({...plan, uid: user.id}) : ''}
<div class="cols">
<section class="card" id="computadores"><div class="cardhead"><h2>Computadores ${HELP.computadores()}</h2><span class="row tight"><button class="btn sm ghost" type="button" data-orbit-toggle hidden>Ver em lista</button><a class="btn sm" href="/parear" aria-label="Adicionar computador">+ Adicionar</a></span></div>
${devices.length ? `<div class="allbar" aria-label="Todos os computadores"><span class="muted small" data-orbit-sum></span>
  <form method="post" action="/painel/dispositivos/pausar-todos">${csrfField(csrf)}<button class="btn sm danger">Pausar todos</button></form>
  ${anyPaused ? `<form method="post" action="/painel/dispositivos/religar-todos">${csrfField(csrf)}<button class="btn sm">Religar todos</button></form>` : ''}
  <details class="allcfg"><summary class="btn sm ghost">Configurar todos</summary><div class="menu">
    <form method="post" action="/painel/dispositivos/permissoes-todos">${csrfField(csrf)}<input type="hidden" name="preset" value="padrao"><button class="menuitem"><b>Padrão</b><span>Edição ligada, comandos e modo admin com aprovação</span></button></form>
    <form method="post" action="/painel/dispositivos/permissoes-todos">${csrfField(csrf)}<input type="hidden" name="preset" value="leitura"><button class="menuitem"><b>Só leitura</b><span>A IA só lê. Sem edição, sem comandos, sem modo admin</span></button></form>
    <form method="post" action="/painel/dispositivos/permissoes-todos" data-confirm="Liberar TUDO em todos os computadores? Qualquer IA da sua conta poderá ler, mudar e apagar arquivos e rodar comandos neles inteiros, sem pedir. Você recebe um aviso de segurança." data-confirm-ok="Liberar tudo">${csrfField(csrf)}<input type="hidden" name="preset" value="tudo"><button class="menuitem danger"><b>Tudo liberado</b><span>Sem pedir aprovação. Só se você confia nas IAs conectadas</span></button></form>
  </div></details></div>
<div class="orbit" data-orbit hidden><div class="sq"><div class="ring"></div><div class="core" aria-hidden="true">${ORBIT_CORE}</div></div><div class="tray"><span>Pausados e offline</span><em>Todos os computadores estão conectados.</em></div><svg class="wires" aria-hidden="true"></svg></div>
<p class="orbtip" data-orbit-tip hidden>Toque para ver detalhes. Arraste para a linha de baixo para pausar e para o centro para religar.</p>
<ul class="devs" data-autorefresh>${dev}</ul>${jsonBlock('devs-data', devData)}<script src="/static/orbita.js" defer></script>` : `<div class="empty"><p><b>Nenhum computador ainda.</b> Conecte o primeiro:</p>${installTabs()}</div>`}</section>
<section class="card"><h2>Conectar sua IA ${HELP.conectar()}</h2>${connectBlock()}</section>
</div>
<div class="cols">
<section class="card"><h2>Conexões de IA autorizadas ${HELP.conexoes()}</h2>${conns.length ? `<table><tr><th>Aplicativo</th><th>Autorizado</th><th></th></tr>${conns.map(c => `<tr><td>${esc(c.name)}</td><td>${date(c.since)}</td><td><form method="post" action="/painel/conexoes/${esc(c.client_id)}/revogar">${csrfField(csrf)}<button class="btn sm ghost">Revogar</button></form></td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma ainda. Siga "Conectar sua IA".</p>'}
<h2 class="mt">Tokens de API ${HELP.tokens()}</h2>
${newToken ? `<div class="secret"><p><b>Copie agora.</b> Este token não será mostrado de novo:</p>${copy(newToken)}</div>` : ''}
${tokens.length ? `<table><tr><th>Nome</th><th>Último uso</th><th></th></tr>${tokens.map(t => `<tr><td>${esc(t.name)}${t.full ? ' <span class="badge yes">acesso total</span>' : ''}</td><td>${ago(t.last_used)}</td><td><form method="post" action="/painel/tokens/${t.id}/remover">${csrfField(csrf)}<button class="btn sm ghost">Apagar</button></form></td></tr>`).join('')}</table>` : ''}
<form method="post" action="/painel/tokens" class="row">${csrfField(csrf)}<input name="nome" placeholder="Nome (ex.: Codex no notebook)" maxlength="60" required><button class="btn sm">Criar token</button></form></section>
<section class="card"><div class="cardhead"><h2>Atividade recente ${HELP.atividade()}</h2>${activity.length ? `<form method="post" action="/painel/atividade/apagar" data-confirm="Apagar todo o seu histórico de atividade?">${csrfField(csrf)}<button class="btn sm ghost">Apagar histórico</button></form>` : ''}</div>
<p class="muted small">Guardamos só o tipo de ação e o computador, por 30 dias. Nomes de arquivos, comandos, buscas e o conteúdo dos arquivos nunca ficam salvos.</p>
${activity.length ? `<table class="log" id="atividade"><tr><th>Quando</th><th>O que</th><th>Detalhe</th></tr>${activity.map((a, i) => `<tr${i >= 5 ? ' class="more"' : ''}><td>${date(a.ts)}</td><td><span class="badge ${a.outcome === 'ok' ? '' : 'err'}">${esc(ACTION_LABEL[a.action] || a.action.replaceAll('_', ' '))}</span></td><td class="trunc">${esc(a.device_name || (AI_ACTIONS.includes(a.action) ? '' : a.detail || ''))}</td></tr>`).join('')}</table>${activity.length > 5 ? `<button type="button" class="btn sm ghost showmore" data-showmore="atividade" data-less="Exibir menos">Exibir mais (${activity.length - 5})</button>` : ''}` : '<p class="muted">Nada ainda.</p>'}</section>
</div>
${cafeCard(true)}
<section class="card" id="conta"><details><summary><b>Conta e senha</b></summary><p class="muted">${esc(user.email)}</p>
<form method="post" action="/painel/senha" class="form inline-form">${csrfField(csrf)}${sec.hasPassword === false ? '<p class="muted">Você entra com Google, Discord ou código. Se quiser, crie uma senha para entrar também com e-mail.</p>' : '<label>Senha atual<input type="password" name="atual" required autocomplete="current-password"></label>'}<label>Nova senha<input type="password" name="nova" minlength="10" required autocomplete="new-password"></label><button class="btn sm">${sec.hasPassword === false ? 'Criar senha' : 'Trocar senha'}</button></form>
</details></section>
<section class="card danger-zone" id="apagar-conta"><h2>Apagar minha conta ${HELP.apagar()}</h2><p>Apaga na hora e para sempre: sua conta, computadores, conexões de IA, chaves, histórico, avisos e dados de tráfego. Não dá para desfazer. Seus arquivos continuam nos seus computadores; para tirar o app deles, rode o comando de instalação com <code>desinstalar</code>.</p>
<form method="post" action="/painel/conta/apagar" class="form inline-form" data-confirm="Apagar sua conta Kukylink para sempre? Isso não pode ser desfeito.">${csrfField(csrf)}${sec.hasPassword === false ? '<label>Digite APAGAR para confirmar<input name="confirmar" required autocomplete="off"></label>' : '<label>Sua senha, para confirmar<input type="password" name="senha" required autocomplete="current-password"></label>'}<button class="btn danger">Apagar minha conta para sempre</button></form></section>`});
}

// Drawn check for the end of a flow that the server has confirmed.
export const DONE_CHECK = '<svg class="drawcheck" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23"/><path d="M15 27l7.5 7.5L37 19"/></svg>';
export function pairPage({user, csrf, code = '', pending, error, done}) {
  return layout({title: 'Adicionar computador', user: {...user, csrf}, body: `<section class="card narrow"><h1>Adicionar computador ${HELP.parear()}</h1>
${done ? `<div class="pairdone">${DONE_CHECK}<p class="flash">Pronto! <b>${esc(done)}</b> foi conectado com acesso total. Volte ao terminal: ele conecta sozinho em alguns segundos.</p></div><a class="btn" href="/painel#computadores">Ver no painel</a>` : `
${error ? `<p class="alert">${esc(error)}</p>` : ''}
${pending ? `<p>Confirme se este é o seu computador:</p><div class="pairbox"><b>${esc(pending.name)}</b><span class="muted">${esc(pending.os || '')}</span><span class="code">${esc(pending.user_code)}</span></div>
<p class="muted">Só aprove se o mesmo código aparece agora no computador na sua frente.</p>
<p class="nudge small">Ao aprovar, este computador entra na conta e a IA que roda nele (Muse, Codex, um agente na VM) ganha <b>acesso total</b> à conta: todos os computadores, arquivos e comandos, sem pedir aprovação. Dá para cortar a qualquer momento removendo o computador no painel.</p>
<form method="post" action="/parear" class="actions">${csrfField(csrf)}<input type="hidden" name="codigo" value="${esc(pending.user_code)}"><button class="btn lg" name="acao" value="aprovar">Aprovar</button><button class="btn lg ghost" name="acao" value="recusar">Recusar</button></form>`
  : `<ol><li>No computador, rode o comando de instalação (veja <a href="/baixar">Conectar computador</a>).</li><li>Ele mostra um código como <code>ABCD-2345</code>.</li><li>Digite o código aqui:</li></ol>
<form method="get" action="/parear" class="row"><input name="codigo" value="${esc(code)}" placeholder="ABCD-2345" maxlength="9" required autocomplete="off" class="codeinput" autofocus><button class="btn">Continuar</button></form>`}`}</section>`});
}

function dlItem(file, label, hint) {
  const p = DL + file;
  if (!existsSync(p)) return '';
  const mb = (statSync(p).size / 1048576).toFixed(1);
  return `<a class="dl" href="/downloads/${file}"><b>${label}</b><span class="muted">${hint} · ${mb} MB</span></a>`;
}
function appsCard() {
  const apps = nativeApps();
  if (!apps.length) return '';
  return `<h2 class="mt">Apps com janela (Android e Windows)</h2>
<p class="muted">Gerenciador de arquivos com o Kukylink embutido, em fase de testes. Eles se atualizam sozinhos em Ajustes, Atualizações. <a href="/apps">Veja tudo o que os apps fazem</a>.</p>
<div class="dls">${apps.map(a => `<a class="dl" href="/static/apps/${encodeURIComponent(a.f)}" download><b>${esc(a.label)}</b><span class="muted">${esc(a.hint)} · ${a.mb} MB</span></a>`).join('')}</div>
<ul class="muted small"><li><b>Android:</b> abra o APK e permita instalar de fonte desconhecida. No app, ligue "Acesso a todos os arquivos" e, na aba IA, toque em Gerar código.</li>
<li><b>Windows:</b> se aparecer "O Windows protegeu o computador", clique em Mais informações e Executar assim mesmo (o app ainda não tem assinatura da Microsoft).</li></ul>`;
}
export function downloadPage(user) {
  const cmd = CMD;
  return layout({title: 'Conectar computador', user, body: `<section class="card narrow wide-ish"><h1>Conectar computador ou celular</h1>
<p class="muted">Passo 2 de 4: ${user ? 'instale o app e aprove o código' : 'primeiro <a href="/criar-conta">crie a sua conta</a>, depois instale o app e aprove o código'}. Em seguida você conecta a sua IA e escolhe a pasta, no <a href="/guia">Guia</a>. Leva uns 5 a 10 minutos na primeira vez.</p>
${installTabs()}
${appsCard()}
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

export function appsPage(user) {
  const apps = nativeApps();
  const ver = apps[0]?.label.match(/v([\d.]+)/)?.[1];
  const li = items => `<ul class="ticks">${items.map(([b, t]) => `<li><b>${b}</b> ${t}</li>`).join('')}</ul>`;
  return layout({title: 'Apps do Kukylink', user, body: `<section class="card narrow prose"><h1>Apps do Kukylink</h1>
<p class="muted">Android e Windows${ver ? ` · versão ${esc(ver)}` : ''} · em fase de testes · baixe em <a href="/baixar">Baixar app</a>. Sem loja: o APK e o instalador vêm direto deste site.</p>
<p>Um gerenciador de arquivos com o Kukylink embutido. Organize, busque e limpe seus arquivos e, quando quiser, deixe a sua IA trabalhar numa pasta escolhida por você, sempre com a sua aprovação.</p>
<h2>Nos dois sistemas</h2>
${li([
  ['Gerenciador de arquivos.', 'Navegue, abra, copie, mova, renomeie e crie pastas. O que você apaga vai para a Lixeira do app e pode ser restaurado.'],
  ['Busca rápida.', 'Procure pelo nome ou por categoria (fotos, vídeos, documentos e outras), com um índice que fica no próprio aparelho.'],
  ['Limpar cópias.', 'Acha arquivos idênticos mesmo com nomes diferentes. Uma cópia de cada grupo fica protegida, você confere antes e o espaço só é liberado ao esvaziar a Lixeira. A análise é feita sem internet.'],
  ['Pergunte à Drippy.', 'Opcional: envia só a sua pergunta e os totais por categoria, para receber uma sugestão do que vale limpar. Fotos e caminhos ficam no aparelho.'],
  ['Sua IA conectada.', 'Na aba IA, gere um código, confirme no site e o aparelho aparece na sua conta. Você escolhe se a IA pode editar arquivos e rodar comandos, e pode exigir aprovação para cada comando.'],
  ['Atualização assinada.', 'Em Ajustes, Atualizações, o app baixa a versão nova deste site e confere a assinatura digital antes de instalar.'],
])}
<h2>Só no Android</h2>
${li([
  ['ADB embutido, sem app extra.', 'O próprio Kukylink se conecta ao seu celular pela Depuração sem fio e liga um ajudante com a permissão do ADB. Não precisa de Shizuku nem de computador: você digita uma vez o código de pareamento numa notificação. Exige Android 11 ou mais novo, Wi-Fi ligado e celular de 64 bits (arm64). Depois de reiniciar o celular, basta tocar em Iniciar de novo.'],
  ['Terminal com dois modos.', '<b>Normal</b>: o shell do Android com as permissões do app. <b>ADB</b>: roda com a permissão do ADB, e cada comando só roda depois que você confirma aquele comando exato. A IA nunca usa o modo ADB.'],
  ['Arquivos com acesso ADB.', 'Veja e organize pastas que apps comuns não abrem, como Android/data e Android/obb. Não é root: as pastas privadas de outros apps continuam fechadas. Apagar pede confirmação.'],
  ['Controle de tela.', 'Vem desligado. Ligado em Ajustes, a IA que você aprovar no painel pode ver a tela e, se você deixar, tocar e digitar, por até 30 minutos. Usa o serviço de acessibilidade do Android (ou o ADB embutido, se a acessibilidade estiver desligada). Um aviso vermelho fica na tela o tempo todo; tocar nele para tudo na hora. Campos de senha não são lidos nem preenchidos.'],
  ['Assistente do app.', 'Escreva ou fale o que quer, e uma IA com a sua própria chave (Claude, OpenAI, Gemini ou OpenRouter) usa a tela do celular para fazer. Os prints vão direto do celular para o provedor escolhido, sem passar pelo Kukylink. A chave fica cifrada no celular. Precisa do Controle de tela ligado.'],
  ['Chacoalhe para relatar.', 'Algo deu errado? Chacoalhe o celular: o app abre um relato com a tela de agora, onde você pode circular, riscar e escrever, juntar fotos e contar o que aconteceu. O relato fica salvo no celular e, se você quiser, vai para a equipe do Kukylink com os registros de erro do app. Dá para desligar o chacoalhar em Ajustes.'],
  ['Sempre ligado.', 'Mantém a IA conectada com a tela desligada, com uma notificação fixa. Pedidos de aprovação chegam como notificação.'],
  ['Tema escuro', 'em todas as abas.'],
  ['Bloquear a tela.', 'Opcional: com a permissão de administrador do dispositivo, o app só pode bloquear a tela, nada além disso.'],
  ['EasyDex.', 'Em celulares Galaxy com Samsung DeX, abre a área de trabalho do DeX na própria tela do celular, sem monitor e sem cabo, com trackpad ou toque direto, modos de tela prontos e cuidado com a temperatura. Só aparece nos aparelhos compatíveis (Android 11 ou mais novo). App independente, sem ligação com a Samsung.'],
])}
<h2>Só no Windows</h2>
${li([
  ['Terminal.', 'Abre o PowerShell na pasta em que você está.'],
  ['Controle de tela.', 'Vem desligado. Ligado em Ajustes, a IA que você aprovar no painel pode ver a tela e, se você deixar, clicar e digitar, por até 30 minutos. Uma faixa vermelha fica sempre por cima das janelas; aperte Esc duas vezes ou o botão Parar para tudo na hora. O app não digita em campos de senha.'],
  ['Assistente do app.', 'Escreva o que quer (ou dite com Win+H), e uma IA com a sua própria chave (Claude, OpenAI, Gemini, OpenRouter ou um modelo local no Ollama) usa a tela do computador para fazer. Os prints vão direto do PC para o provedor escolhido, sem passar pelo Kukylink. A chave fica cifrada pelo Windows. Precisa do Controle de tela ligado.'],
  ['Mais confortável.', 'A janela funciona menor (a partir de 760 px), as telas de Ajustes e a barra de ferramentas rolam, o painel da IA se recolhe em telas estreitas, e dá para navegar pelo teclado (setas, Enter, Alt+Esquerda, Ctrl+F, Ctrl+L, F5).'],
  ['Modo administrador.', 'Em Ajustes, reabre o app com permissão de administrador, para mexer em pastas do sistema. O Windows pede a sua confirmação.'],
  ['EasyDex no PC.', 'Mostra o DeX do seu Galaxy numa janela ou em tela cheia (F11), com mouse e teclado, som do celular saindo no PC, copiar e colar nos dois sentidos e arrastar arquivos para a janela para enviar à pasta Download do celular. Pareia por QR code ou pelo código da Depuração sem fio; os dois precisam estar no mesmo Wi-Fi.'],
  ['Versão portátil.', 'Um .zip que roda sem instalar.'],
])}
<h2>O que ainda não faz</h2>
${li([
  ['Controle de tela no Linux.', 'O app do Linux ainda não tem o controle de tela.'],
  ['iPhone e Mac.', 'Planejados, ainda sem data.'],
  ['Assinatura da Microsoft.', 'O instalador ainda não tem certificado pago, então o Windows mostra um aviso na primeira vez.'],
])}
<h2 id="creditos">Créditos e licenças</h2>
<p>O código do Kukylink é MIT, da Kuky Solutions, e está aberto no <a href="https://github.com/kuky13/kukylink">GitHub</a>. Os apps também usam trabalho de outras pessoas:</p>
${li([
  ['scrcpy-server 5.1', '(Genymobile e Romain Vimont, Apache-2.0): cria e captura a tela do EasyDex, sem modificação.'],
  ['Open Skydive', '(Open Skydive contributors, a partir do trabalho original Freefall, MIT): o motor do controle de tela no Windows (captura, acessibilidade, teclado e mouse, regras de segurança).'],
  ['EasyDex', '(Kuky Solutions, MIT): a área de trabalho do DeX. Inspirado na ideia do localdex, sem código dele.'],
  ['Shizuku e Shevery', '(Rikka; HmnDev-Tech, Apache-2.0): a ideia de ligar um ajudante com a permissão do ADB pela Depuração sem fio. O ADB embutido do Kukylink é código nosso, sem código deles.'],
  ['Slint', '(SixtyFPS GmbH): interface do app do Windows, usada sob a licença GPLv3; o código-fonte completo está no GitHub.'],
  ['SDK da Anthropic para Rust', '(Anthropic, Apache-2.0): o Assistente do app falando com o Claude.'],
  ['AndroidX, Jetpack Compose e Kotlin', '(Google e JetBrains, Apache-2.0).'],
  ['Bricolage Grotesque', '(Mathieu Triay, SIL OFL 1.1): a fonte do site e do EasyDex.'],
  ['freedive e droid', '(LarryWg, MIT; Zfinix, Apache-2.0): ideias para o controle no Android, sem código copiado.'],
])}
<p class="muted small">Também usamos centenas de bibliotecas Rust livres (MIT, Apache-2.0, BSD, ISC, Zlib, Unicode). A lista com cada versão e licença está em <a href="https://github.com/kuky13/kukylink/blob/main/apps/TERCEIROS.md">TERCEIROS.md</a>, e os avisos completos em <a href="https://github.com/kuky13/kukylink/blob/main/apps/CREDITOS.md">CREDITOS.md</a>. This software is based in part on the work of the Independent JPEG Group. Samsung e Samsung DeX são marcas da Samsung; o EasyDex não tem ligação com ela.</p>
<h2>Privacidade e segurança</h2>
<p>Os arquivos ficam no aparelho. A IA só alcança a pasta que você liberou, com as permissões que você escolheu na aba IA, e cada comando pode exigir a sua aprovação. O EasyDex funciona só na sua rede local. Detalhes em <a href="/seguranca">Segurança</a> e na <a href="/privacidade">Política de privacidade</a>.</p>
<p><a class="btn" href="/baixar">Baixar os apps</a></p></section>`});
}

export function adminPage({user, csrf, users, invites, stats, newInvite, mode, support = [], apps = []}) {
  return layout({title: 'Admin', user: {...user, csrf}, wide: true, body: `${adminTabs('admin')}<h1 class="pagetitle">Administração</h1>
<p class="muted small">Site v${VERSION} · app dos computadores v${agentVersion()} · atualização automática pelo GitHub</p>
<div class="tiles"><div class="tile"><span>Usuários</span><b>${stats.users}</b></div><div class="tile"><span>Computadores</span><b>${stats.devices}</b></div><div class="tile"><span>Online agora</span><b>${stats.online}</b></div><div class="tile"><span>Ações (24h)</span><b>${stats.actions24}</b></div></div>
${apps.length ? `<section class="card"><h2>Apps em teste</h2>
<p class="muted">Só administradores veem e baixam. Ainda não foram testados em aparelho real: instale, teste e conte o que achou no Discord.</p>
<table><tr><th>Arquivo</th><th>Tamanho</th><th>SHA-256</th><th></th></tr>${apps.map(a => `<tr><td>${esc(a.name)}</td><td>${(a.size / 1048576).toFixed(1).replace('.', ',')} MB</td><td><code class="small">${esc(a.sha256.slice(0, 16))}...</code></td><td><a class="btn sm" href="/admin/apps/${encodeURIComponent(a.name)}" download>Baixar</a></td></tr>`).join('')}</table>
<ul class="muted small"><li><b>Android:</b> abra o APK e permita instalar de fonte desconhecida. No app, ligue "Acesso a todos os arquivos" e, na aba IA, toque em Gerar código.</li>
<li><b>Windows:</b> abra o instalador. Se aparecer "O Windows protegeu o computador", clique em Mais informações e Executar assim mesmo (ainda sem assinatura).</li></ul></section>` : ''}
<div class="cols"><section class="card"><h2>Convites</h2><p class="muted">Cadastro: <b>${mode === 'open' ? 'aberto' : 'só com convite'}</b>.</p>
${newInvite ? `<div class="secret"><p>Link de convite:</p>${copy(BASE + '/criar-conta?convite=' + newInvite)}</div>` : ''}
<form method="post" action="/admin/convites" class="row">${csrfField(csrf)}<input name="nota" placeholder="Para quem? (opcional)" maxlength="60"><input name="usos" type="number" min="1" max="100" value="1" title="Usos" class="num"><button class="btn sm">Gerar convite</button></form>
${invites.length ? `<table><tr><th>Código</th><th>Nota</th><th>Usos</th><th></th></tr>${invites.map(i => `<tr><td><code>${esc(i.code)}</code></td><td>${esc(i.note || '')}</td><td>${i.uses_left}</td><td><form method="post" action="/admin/convites/${esc(i.code)}/apagar">${csrfField(csrf)}<button class="btn sm ghost">Apagar</button></form></td></tr>`).join('')}</table>` : ''}</section>
<section class="card"><h2>Usuários</h2><table><tr><th>Nome</th><th>E-mail</th><th>PCs</th><th>2 etapas</th><th>Desde</th><th></th></tr>${users.map(x => `<tr class="${x.disabled ? 'off' : ''}"><td>${esc(x.name)}${x.is_admin ? ' <span class="badge yes">admin</span>' : ''}</td><td>${esc(x.email)}</td><td>${x.devices}</td><td>${x.totp_enabled ? `<span class="badge yes">sim</span><form method="post" action="/admin/usuarios/${x.id}/remover-2fa" data-confirm="Remover a verificação em 2 etapas de ${esc(x.email)}? Faça isso só depois de confirmar a identidade da pessoa.">${csrfField(csrf)}<button class="link">remover</button></form>` : '<span class="muted">não</span>'}</td><td>${date(x.created_at)}</td><td>${x.id === user.id ? '' : `<form method="post" action="/admin/usuarios/${x.id}/${x.disabled ? 'ativar' : 'desativar'}">${csrfField(csrf)}<button class="btn sm ${x.disabled ? '' : 'ghost'}">${x.disabled ? 'Reativar' : 'Desativar'}</button></form>`}</td></tr>`).join('')}</table></section></div>
<section class="card"><h2>Suporte</h2>${support.length ? `<table><tr><th>Quando</th><th>De</th><th>Mensagem</th><th></th></tr>${support.map(m => `<tr class="${m.done ? 'off' : ''}"><td>${date(m.ts)}</td><td>${esc(m.name || '')}<br><a href="mailto:${esc(m.email)}">${esc(m.email)}</a></td><td class="pre">${esc(m.message)}</td><td>${m.done ? '' : `<form method="post" action="/admin/suporte/${m.id}/resolver">${csrfField(csrf)}<button class="btn sm ghost">Resolvido</button></form>`}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma mensagem.</p>'}</section>`});
}

export function statusPage({user, s}) {
  return layout({title: 'Status', user, body: `<section class="card narrow"><h1>Status</h1><p><span class="dot on"></span> <b>Operacional</b></p>
<div class="tiles"><div class="tile"><span>No ar há</span><b>${s.uptime}</b></div><div class="tile"><span>Versão</span><b>${esc(s.version)}</b></div></div>
<p class="muted">Quando houver instabilidade ou manutenção, avisamos primeiro no <a href="/discord">Discord</a> e em <a href="/novidades">Novidades</a>. Servidor MCP: <code>${esc(MCP_URL)}</code></p></section>`});
}

export function securityPage(user) {
  return layout({title: 'Segurança', user, body: `<section class="card narrow"><h1>Segurança</h1>
<ul class="ticks"><li><b>Uma pasta só.</b> O Kukylink recusa caminhos fora da pasta escolhida, inclusive atalhos e links simbólicos que apontem para fora.</li>
<li><b>Senhas e chaves ficam de fora.</b> Arquivos como <code>.env</code>, chaves SSH, certificados, cofres de senha e dados de login de navegadores são recusados, mesmo dentro da pasta.</li>
<li><b>Você decide o que vale.</b> Edição pode ser desligada (<code>edicao off</code>). Comandos de terminal só existem no endereço avançado e cada um precisa da sua aprovação no painel.</li>
<li><b>Apagar é recuperável.</b> Itens apagados vão para <code>.kukylink-lixeira</code> dentro da pasta.</li>
<li><b>Login padrão OAuth 2.1 com PKCE.</b> ChatGPT e Claude nunca veem sua senha, e você pode revogar o acesso no painel a qualquer momento.</li>
<li><b>Seus arquivos não ficam guardados.</b> O conteúdo passa pelo servidor só durante o pedido. O registro de atividade guarda só o tipo de ação e o computador, por 30 dias, sem nomes de arquivos nem comandos.</li>
<li><b>Credenciais protegidas.</b> Senhas com scrypt e tokens guardados só como hash.</li></ul>
<h2>O caminho dos seus arquivos</h2>
<ol class="flow"><li><b>Sua IA</b><span>pede uma ação, por exemplo "lê esse PDF"</span></li><li><b>Kukylink (servidor)</b><span>confere a sua permissão e só repassa o pedido</span></li><li><b>Seu computador</b><span>o app faz a ação na pasta liberada e devolve o resultado</span></li></ol>
<ul class="ticks"><li><b>O que trafega:</b> o pedido da IA e o resultado (por exemplo, o texto do arquivo que ela pediu para ler). Tudo por HTTPS.</li>
<li><b>O que fica no servidor:</b> sua conta, a lista de computadores e o registro de atividade (só o tipo de ação, por 30 dias). O conteúdo dos arquivos não é guardado.</li>
<li><b>Quem mais participa:</b> a IA que você conectou (ela recebe o resultado do que pediu), a hospedagem do servidor (Hostinger), o Mercado Pago (pagamentos) e, se você usar, Google ou Discord para entrar. A lista completa está na <a href="/privacidade">Política de privacidade</a>.</li></ul>
<h2>Aprovações: o que vale saber</h2>
<ul class="ticks"><li><b>Cada comando pede o seu OK.</b> Ao aprovar, você escolhe: só esse comando, ou este e os próximos por um tempo de 1 hora até 1 ano. Recomendamos o menor tempo que resolva.</li>
<li><b>"Sempre permitir tudo"</b> libera comandos e o computador inteiro, sem perguntar, para qualquer IA da sua conta. Use só em computador seu e se souber o que está fazendo. Dá para voltar ao padrão a qualquer momento em <b>Permissões</b>.</li>
<li><b>Mudou de ideia?</b> Revogue a conexão da IA ou remova o computador no painel e o acesso termina na hora.</li></ul>
<p class="muted">Veja também a <a href="/privacidade">Política de privacidade</a>.</p></section>`});
}

const UPDATED = '13 de dezembro de 2026';

export function privacyPage(user) {
  return layout({title: 'Política de privacidade', user, body: `<section class="card narrow prose"><h1>Política de privacidade</h1>
<p class="muted">Kukylink, operado por Kuky Solutions · atualizada em ${UPDATED}</p>
<h2>O que é o Kukylink</h2><p>O Kukylink liga assistentes de IA (como ChatGPT e Claude) a uma pasta que você escolhe no seu próprio computador. Um programa instalado por você no computador ("agente") executa os pedidos da IA só dentro dessa pasta.</p>
<h2>Dados que coletamos</h2><ul>
<li><b>Conta:</b> nome, e-mail e senha (guardada só como hash scrypt).</li>
<li><b>Idade:</b> pedimos a data de nascimento só para conferir se você tem 18 anos ou mais. A data é descartada na hora; guardamos apenas a data em que você confirmou (ECA Digital, Lei 15.211/2025, art. 13).</li>
<li><b>Computadores:</b> nome do computador, sistema operacional, versão do agente, nome da pasta compartilhada, permissões e último horário online.</li>
<li><b>Registro de atividade:</b> data, computador, tipo de ação (ex.: "leu um arquivo") e se deu certo. Nomes de arquivos, caminhos, comandos e textos buscados não são guardados.</li>
<li><b>Conexões:</b> nome do aplicativo de IA que você autorizou e tokens de acesso (guardados só como hash).</li>
<li><b>Entrar com Google ou Discord (opcional):</b> se você usar, recebemos deles só o identificador da conta, o nome, o e-mail e, no Discord, o nome de usuário. Não recebemos sua senha nem acesso a mensagens ou arquivos. Ao ligar o Discord, você entra no servidor do Kukylink no Discord, para o nosso bot poder mandar códigos e avisos por mensagem direta. Dá para desligar quando quiser na página Segurança.</li>
<li><b>Segurança da conta (opcional):</b> e-mail de recuperação e telefone que você cadastrar, a chave da verificação em 2 etapas (guardada criptografada) e os códigos de recuperação (só o hash). Usamos esses dados apenas para confirmar que é você, recuperar o acesso e enviar avisos de segurança, nunca para marketing. Os e-mails saem por um serviço de envio (SMTP) e os códigos por celular saem pelo WhatsApp, por um número do próprio Kukylink; esses serviços recebem só o destino e a mensagem.</li>
<li><b>Aparelhos conectados:</b> para cada navegador ou celular em que você entra, guardamos o tipo de navegador e sistema, o endereço IP, a cidade aproximada (calculada a partir do IP) e quando entrou e usou pela última vez. Nos computadores com o app, guardamos o último IP. Isso serve para você ver e remover aparelhos e para os avisos de novo acesso.</li>
<li><b>Uso de rede:</b> quantidade de dados e de pedidos por dia, por conta, computador e endereço IP, para medir consumo, aplicar franquias e evitar abuso. Nunca o conteúdo.</li>
<li><b>Suporte:</b> nome, e-mail e mensagem que você enviar pelo formulário.</li></ul>
<h2>O que não guardamos</h2><p>O conteúdo dos seus arquivos e as respostas dos comandos passam pelo servidor só para chegar à IA que pediu e não são gravados. Não guardamos suas conversas com a IA. Não usamos cookies de rastreio nem ferramentas de análise.</p>
<h2 id="relatos">Relatos de problema</h2><p>No app Android, chacoalhar o celular (ou tocar em Relatar um problema, em Ajustes) abre um relato. Ele fica salvo só no celular até você tocar em Enviar. Ao enviar, chegam para nós a sua descrição, as fotos que você escolheu (incluindo a captura da tela que o app tira no momento do chacoalhão, que você pode tirar antes de enviar), o modelo do aparelho, a versão do Android e do app e, se você deixar ligado, os registros de erro do próprio app Kukylink (não incluem seus arquivos nem o conteúdo de outros apps). Só a equipe de administração vê os relatos, usados apenas para corrigir problemas. Eles são apagados depois de 180 dias ou quando você apaga a conta, e aparecem no arquivo de Baixar meus dados. O app também guarda no celular um registro dos próprios erros, que nunca sai do aparelho sem você enviar um relato.</p>
<h2 id="tela">Controle de tela</h2><p>Vem desligado. Só funciona se você ligar no app Kukylink do aparelho e, a cada vez, aprovar no painel por até 30 minutos, escolhendo entre a IA só ver a tela ou também clicar e digitar. Enquanto isso, o aparelho mostra um aviso o tempo todo e você pode parar na hora (Esc duas vezes no computador, o quadrado vermelho no celular) ou encerrar pelo painel. Os prints da tela passam pelo nosso servidor só para chegar à IA que pediu e <b>não são gravados</b>; no registro de atividade fica só que houve uma sessão de tela e cada ação, sem imagem nem texto digitado. Campos de senha não são lidos nem preenchidos pela IA. A IA que você conectou recebe os prints, conforme a política de privacidade dela. No <b>Assistente do app</b>, que usa a sua própria chave de IA, os prints e o seu pedido vão direto do aparelho para o provedor que você escolheu (por exemplo, Anthropic, OpenAI ou Google), sem passar pelo Kukylink, e seguem a política desse provedor; a chave fica cifrada no aparelho e nunca é enviada para nós. Quando é você quem usa o botão Ver e controlar a tela no painel, os prints vão só para o seu navegador, do mesmo jeito sem gravação. Pedimos à IA que confirme com você antes de enviar mensagens, pagar ou apagar algo, mas isso é uma instrução, não uma trava: enquanto a sessão de controle estiver aberta, ela consegue clicar no que você poderia clicar. Por isso a sessão é curta e você pode parar a qualquer momento.</p>
<h2>Cookies</h2><p>Usamos só cookies necessários: o de login (30 dias ou até sair) e cookies temporários de 10 minutos durante a verificação em 2 etapas e o login com Google, Discord ou código. Nenhum de propaganda, rastreio ou estatística, e nenhum script ou fonte de outra empresa. Ao entrar no site, você pode aceitar ou recusar; recusando, nenhum cookie é criado até você tentar entrar na conta. A lista completa e o botão para apagar tudo do seu navegador estão em <a href="/cookies">Cookies</a>.</p>
<h2>Localização aproximada</h2><p>A cidade mostrada nos aparelhos conectados e nos avisos vem do endereço IP, consultada numa base de dados que fica no nosso próprio servidor (GeoLite2, da MaxMind). O IP não é enviado a nenhuma outra empresa para isso. A cidade é aproximada e pode ser a da sua operadora. Não usamos GPS nem a localização do aparelho.</p>
<h2>Cópias de segurança</h2><p>Uma vez por dia fazemos uma cópia do banco de dados para recuperar o serviço em caso de falha. Cada cópia é criptografada com uma chave só dela e fica guardada por 30 dias. Depois disso, a chave é destruída e o arquivo é sobrescrito e apagado, sem como recuperar. Ao apagar sua conta, ela some na hora do sistema e das cópias em até 30 dias; as cópias nunca são usadas para trazer de volta uma conta apagada.</p>
<h2 id="pagamentos">Planos e pagamentos</h2><p>Quando você assina um plano, guardamos o pedido: qual plano, valor, data, situação e um código de identificação (que aparece no Pix). Não vemos nem guardamos dados do seu cartão ou da sua conta no banco. No Pix manual, o pagamento vai direto para a nossa conta e só usamos o que o extrato mostra (nome de quem pagou e valor) para conferir o pedido.</p><p><b>Pagamento pelo Mercado Pago:</b> quando o pagamento passa pelo Mercado Pago, ele é o operador que gera o Pix, recebe o dinheiro e, na assinatura no cartão, cuida das cobranças de cada período. Enviamos a ele o <b>e-mail da sua conta</b> e o valor, usados só para a cobrança, nunca para marketing. Se o Mercado Pago pedir o CPF para gerar um Pix, você digita no momento, ele vai só para o Mercado Pago e <b>nós não guardamos</b>. Os dados do cartão você digita direto na página do Mercado Pago: nós nunca vemos. O Mercado Pago trata esses dados conforme a política de privacidade dele e as regras do Banco Central. A assinatura pode ser cancelada quando você quiser em Meus pagamentos.</p><p><b>Nota fiscal:</b> não emitimos nota automática; ela é emitida a pedido, pelo <a href="/suporte">suporte</a>. Nesse caso pedimos só os dados que a nota exigir, usados só para emiti-la.</p><p> Também contamos quantas chamadas de ferramentas sua conta fez no mês, para o limite do plano Free. Pedidos pagos ficam guardados por 5 anos por exigência fiscal, mesmo se você apagar a conta, mas sem seu nome ou e-mail.</p>
<h2>Discord e Drippy</h2><p>No servidor do Kukylink no Discord, a Drippy guarda só contadores (quantas mensagens cada pessoa mandou no dia, para os limites), as últimas 50 perguntas e respostas, do Discord e do chat do site (para a equipe acompanhar a qualidade) e os tickets de suporte (assunto, descrição, e-mail que você informar e um resumo ao fechar). O canal do ticket é apagado 24 horas depois de fechado. As mensagens dos canais ficam no próprio Discord, conforme a política deles.</p>
<p><b>Voz:</b> quando alguém da equipe chama a Drippy para um canal de voz (/join), ela ouve o que é dito no canal enquanto estiver lá, para poder responder. O áudio vai em tempo real para a OpenAI, que transforma a fala em texto e gera a resposta falada. Nada é gravado nem guardado por nós: ficam só os minutos de uso do dia. Ela avisa no chat quando entra e sai sozinha quando ninguém fala com ela.</p>
<h2>Para que usamos</h2><p>Só para fazer o serviço funcionar: entrar na conta, entregar pedidos ao computador certo, mostrar sua atividade no painel, proteger contra abuso e responder ao suporte. Não vendemos dados e não usamos seus dados para anúncios nem para treinar modelos de IA.</p>
<h2>Com quem compartilhamos</h2><ul><li><b>O aplicativo de IA que você conectou</b> (por exemplo, OpenAI/ChatGPT ou Anthropic/Claude) recebe o resultado de cada ferramenta que ele chamar, inclusive conteúdo de arquivos que ele pediu para ler. O uso desses dados por eles segue a política de privacidade de cada um.</li>
<li><b>A IA da Drippy</b>, no Discord do Kukylink e no chat do site: o que você escreve para a Drippy (no canal dela, ao mencioná-la, numa dúvida, num ticket ou no chat "Pergunte à Drippy" do site) e as últimas mensagens da conversa são enviados ao provedor de IA escolhido pela equipe (hoje, a OpenAI pelo Codex) só para gerar a resposta. A conversa do chat do site fica só no seu navegador e some quando você fecha a aba.</li>
<li><b>Provedor de hospedagem</b> do servidor (Hostinger), que armazena o banco de dados.</li>
<li><b>Mercado Pago</b>, operador de pagamento, quando você paga um plano por ele: e-mail da conta e o valor, para gerar o Pix e as cobranças da assinatura no cartão; se ele pedir o CPF para o Pix, é digitado na hora e não guardamos.</li>
<li>Autoridades, só quando a lei exigir.</li></ul>
<h2>Por quanto tempo</h2><ul><li>Cópias de segurança: 30 dias, depois destruídas de vez.</li><li>Aparelhos conectados (IP e cidade): enquanto a sessão existir (até 30 dias, ou até você remover o aparelho ou sair).</li><li>Registro de atividade: 30 dias (você pode apagar antes, no painel).</li><li>Endereços IP no medidor de uso: 30 dias (depois fica só o total por conta, até 400 dias).</li><li>Mensagens de suporte: até 1 ano.</li><li>Drippy: contadores do dia, as últimas 50 respostas e o resumo dos tickets fechados (até 1 ano). Canal do ticket: 24 horas depois de fechado.</li><li>Pedidos pagos: 5 anos (exigência fiscal). Pedidos não pagos: 7 dias. Contagem de chamadas: o mês atual e o anterior.</li><li>Códigos enviados por e-mail/WhatsApp: expiram em 10 minutos e são apagados em 1 dia; o registro de envios (sem o código) fica 30 dias.</li><li>Sessões e tokens: até expirarem (sessão 30 dias, token de acesso 1 hora, renovação 60 dias) ou serem revogados.</li><li>Conta e computadores: até você apagar a conta.</li></ul>
<h2>Seus controles</h2><ul><li>Ver tudo o que guardamos, baixar uma cópia (JSON) e apagar tudo em <a href="/painel/dados">Seus dados</a>.</li><li>Ver e remover aparelhos conectados em <a href="/painel/seguranca#sessoes">Segurança</a>.</li><li>Aceitar, recusar ou apagar os cookies em <a href="/cookies">Cookies</a>.</li><li>Ver toda a atividade e remover computadores no <a href="/painel">painel</a>.</li><li>Revogar o acesso de qualquer IA conectada no painel.</li><li>Desligar a edição ou desinstalar o agente com um comando.</li><li>Apagar seu histórico de atividade a qualquer momento no painel.</li><li>Apagar sua conta no <a href="/painel#apagar-conta">painel</a> (<b>Apagar minha conta</b>): conta, computadores, chaves, histórico e dados de uso são apagados na hora.</li><li>Pedir acesso, correção ou exclusão pelo <a href="/suporte">suporte</a>, conforme a LGPD.</li></ul>
<h2>Segurança</h2><p>Conexões só por HTTPS, senhas com scrypt, tokens guardados como hash, acesso limitado à pasta escolhida e bloqueio de arquivos de credenciais. Detalhes em <a href="/seguranca">Segurança</a>.</p>
<h2>Contato</h2><p>Pelo <a href="/suporte">formulário de suporte</a>.</p>
</section>`});
}

export function termsPage(user) {
  return layout({title: 'Termos de uso', user, body: `<section class="card narrow prose"><h1>Termos de uso</h1>
<p class="muted">Kukylink, operado por Kuky Solutions · atualizados em ${UPDATED}</p>
<ol><li><b>O serviço.</b> O Kukylink permite que assistentes de IA que você conectar acessem uma pasta escolhida por você nos seus próprios computadores. Existe um plano gratuito e planos pagos (veja abaixo). O serviço é oferecido "no estado em que se encontra".</li>
<li><b>Aceite.</b> Ao criar a conta (ou entrar com Google ou Discord pela primeira vez) você aceita estes termos e a <a href="/privacidade">Política de privacidade</a>. Quando eles mudarem, pedimos o aceite de novo antes de continuar; se não aceitar, você pode baixar seus dados e apagar a conta.</li>
<li><b>Idade.</b> O Kukylink é só para maiores de 18 anos. Contas de quem informar idade menor são bloqueadas.</li>
<li><b>Sua conta.</b> Você é responsável pela sua senha e pelo que conectar à sua conta. Só instale o agente em computadores que são seus ou que você tem autorização para usar.</li>
<li><b>Uso permitido.</b> É proibido usar o Kukylink para acessar computadores de outras pessoas sem consentimento, para vigiar alguém, para distribuir malware ou para qualquer atividade ilegal.</li>
<li><b>O que a IA faz.</b> Ações feitas pela IA na pasta compartilhada são pedidas por você ou pelo assistente que você conectou. Revise o que permite: edição pode ser desligada e apagados vão para uma lixeira recuperável. Faça backup do que for importante.</li>
<li id="planos"><b>Planos e pagamentos.</b> <b>Free:</b> grátis, até 5 aparelhos, 5.000 chamadas de ferramentas por mês e 50 GB de tráfego por mês; a franquia renova no dia 1º às 00:00 (UTC) e, ao acabar, as ferramentas pausam até a renovação. <b>Pro</b> (semanal, mensal, semestral ou anual): chamadas sem limite para uso normal, com um teto de uso justo para proteger o serviço de todos: até 50 aparelhos, 500 GB de tráfego por mês e 600 pedidos por minuto; se alguém passar disso, entramos em contato antes de limitar. O pagamento é por Pix e o plano vale pelo número de dias pago a partir da confirmação; ao fim do período a conta volta ao Free sem perder dados. Os pagamentos podem ser processados pelo <b>Mercado Pago</b>, operador de pagamento que gera o Pix, cobra a assinatura no cartão e confirma o pagamento sozinho; ele recebe o e-mail da conta e, se pedir para o Pix, o CPF digitado na hora, que não guardamos. Não há nota fiscal automática: ela é emitida a pedido, pelo <a href="/suporte">suporte</a>. No Mensal, Semestral e Anual pagos pelo Mercado Pago, quando a renovação automática estiver liberada, você pode assinar no <b>cartão</b>, que renova sozinho a cada período até você cancelar, o que dá para fazer a qualquer momento em Meus pagamentos; cancelando, você continua com o Pro até o fim do período já pago. Quem prefere Pix paga cada período por Pix e a Drippy avisa antes de vencer. Se uma cobrança da assinatura falhar, mandamos um lembrete e mantemos o Pro por 7 dias de carência; depois disso, sem pagamento, a conta volta ao Free. O Semanal e o Infinito são pagamentos únicos, sem renovação automática. <b>Infinito:</b> pagamento único que dá os recursos Pro, atuais e futuros, enquanto o serviço Kukylink existir (não durante toda a vida do comprador). É pessoal e intransferível, limitado a 5 licenças no total, e esse número não aumenta. Se o serviço for encerrar, avisaremos com pelo menos 90 dias de antecedência, e o código continua aberto para você hospedar o seu. <b>Desistência:</b> em até 7 dias depois do pagamento devolvemos o valor inteiro, a pedido pelo Suporte (Código de Defesa do Consumidor, art. 49). Contas suspensas por violar estes termos não têm reembolso do período restante.</li>
<li><b>Disponibilidade.</b> Podemos mudar, suspender ou encerrar o serviço ou contas que violem estes termos.</li>
<li><b>Responsabilidade.</b> Na extensão permitida pela lei, a Kuky Solutions não responde por perda de dados ou danos indiretos decorrentes do uso.</li>
<li><b>Privacidade.</b> Veja a <a href="/privacidade">Política de privacidade</a>.</li>
<li><b>Lei aplicável.</b> Leis da República Federativa do Brasil.</li></ol>
</section>`});
}

export function supportPage(user, {sent, error, csrf} = {}) {
  return layout({title: 'Suporte', user: user && csrf ? {...user, csrf} : user, body: `<section class="card narrow"><h1>Suporte</h1>
<div class="dcbox"><div><b>O jeito mais rápido: nosso Discord</b><p>Relate bugs em <b>#bugs</b>, tire dúvidas com a Drippy em <b>#suporte</b> (ela responde na hora e abre ticket com a equipe) e converse com a comunidade.</p></div><a class="btn" href="/discord">Entrar no Discord</a></div>
${sent ? '<p class="flash">Mensagem enviada. Respondemos pelo e-mail informado.</p>' : ''}${error ? `<p class="alert">${esc(error)}</p>` : ''}
<details><summary><b>Perguntas frequentes</b></summary><ul class="ticks">
<li><b>O computador aparece offline.</b> Rode isto nele e, se estiver parado, troque <code>status</code> por <code>start</code>:${copy(CMD + ' status')}</li>
<li><b>A IA diz que não pode editar.</b> A edição está desligada nesse computador; ligue com:${copy(CMD + ' edicao on')}</li>
<li><b>Como remover tudo?</b> Rode no computador e depois apague a conta no painel:${copy(CMD + ' desinstalar')}</li>
<li><b>Recuperar um arquivo apagado:</b> ele está em <code>.kukylink-lixeira</code> dentro da pasta.</li></ul></details>
<form method="post" action="/suporte" class="form">${user && csrf ? `<input type="hidden" name="_csrf" value="${esc(csrf)}">` : ''}
<label>Nome<input name="nome" maxlength="60" value="${esc(user?.name || '')}"></label>
<label>E-mail para resposta<input name="email" type="email" required maxlength="120" value="${esc(user?.email || '')}"></label>
<label>Mensagem<textarea name="mensagem" required minlength="10" maxlength="4000" rows="6"></textarea></label>
<label class="hp" aria-hidden="true">Não preencha<input name="site" tabindex="-1" autocomplete="off"></label>
<button class="btn send">Enviar</button></form>
<p class="muted">Prefere e-mail? Use o formulário acima. English is fine. Status do serviço: <a href="/status">/status</a>.</p></section>
${cafeCard(true)}`});
}

// ---------- admin: traffic monitor ----------
const meterBar = (frac, label) => `<div class="meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(Math.min(frac, 1) * 100)}" aria-label="${esc(label)}"><span data-w="${(Math.min(frac, 1) * 100).toFixed(1)}" class="${frac >= 0.9 ? 'hot' : frac >= 0.75 ? 'warm' : ''}"></span></div>`;
const ICON = {critical: '⛔', serious: '▲', warning: '⚠'};
const LEVEL = {critical: 'Crítico', serious: 'Sério', warning: 'Atenção'};

export function adminTabs(active) {
  return `<nav class="subnav"><a href="/admin" class="${active === 'admin' ? 'on' : ''}">Usuários e convites</a><a href="/admin/trafego" class="${active === 'trafego' ? 'on' : ''}">Monitor de tráfego</a><a href="/admin/canais" class="${active === 'canais' ? 'on' : ''}">Canais e login</a><a href="/admin/planos" class="${active === 'planos' ? 'on' : ''}">Planos e pagamentos</a><a href="/admin/oficina" class="${active === 'oficina' ? 'on' : ''}">Oficina</a><a href="/admin/relatos" class="${active === 'relatos' ? 'on' : ''}">Relatos</a><a href="/drippy" class="${active === 'drippy' ? 'on' : ''}">Drippy</a></nav>`;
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
export {guidePage} from './views-guide.mjs';
export {devicesCard, cookieBar, cookiesPage, termsAcceptPage, dataPage} from './views-data.mjs';
export {plansPage, orderPage, planCard, adminPlansPage} from './views-plans.mjs';
export {communityPage, newsPage} from './views-community.mjs';
import {drippyArt} from './views-community.mjs';
import {planCard} from './views-plans.mjs';
import {cookieBar} from './views-data.mjs';

// ---------- bug reports from the apps (admin) ----------
const BUG_ST = {novo: 'Novo', vendo: 'Em análise', resolvido: 'Resolvido', descartado: 'Descartado'};
const BUG_CAT = {fechou: 'Fechou ou travou', erro: 'Algo deu errado', visual: 'Aparência ou texto', ideia: 'Sugestão', outro: 'Outro'};
const opts = (map, cur, all) => (all ? `<option value="">${all}</option>` : '') + Object.entries(map).map(([k, l]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${l}</option>`).join('');

export function bugsPage({user, csrf, bugs, counts, status, category, msg}) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return layout({title: 'Relatos dos apps', user: {...user, csrf}, wide: true, body: `${adminTabs('relatos')}<h1 class="pagetitle">Relatos dos apps</h1>
<p class="muted">Enviados por quem chacoalhou o celular ou tocou em Relatar um problema. Só administradores veem. Somem depois de 180 dias ou quando a conta é apagada.</p>
${msg ? `<p class="alert">${esc(msg)}</p>` : ''}
<div class="tiles"><div class="tile"><span>Novos</span><b>${counts.novo || 0}</b></div><div class="tile"><span>Em análise</span><b>${counts.vendo || 0}</b></div><div class="tile"><span>Resolvidos</span><b>${counts.resolvido || 0}</b></div><div class="tile"><span>Total</span><b>${total}</b></div></div>
<form method="get" action="/admin/relatos" class="row"><select name="status" aria-label="Situação">${opts(BUG_ST, status, 'Todas as situações')}</select><select name="categoria" aria-label="Categoria">${opts(BUG_CAT, category, 'Todas as categorias')}</select><button class="btn sm">Filtrar</button></form>
<section class="card">${bugs.length ? `<table><tr><th>Quando</th><th>Relato</th><th>Categoria</th><th>App</th><th>Situação</th></tr>${bugs.map(b => `<tr class="${b.status === 'resolvido' || b.status === 'descartado' ? 'off' : ''}"><td>${date(b.ts)}</td><td><a href="/admin/relatos/${esc(b.id)}">${esc(b.title || b.description || 'Sem título')}</a>${b.images ? ` <span class="muted small">(${b.images} foto${b.images > 1 ? 's' : ''})</span>` : ''}${b.tags ? `<br><span class="muted small">${esc(b.tags)}</span>` : ''}</td><td>${esc(BUG_CAT[b.category] || b.category)}</td><td>${esc(b.app)} ${esc(b.version || '')}<br><span class="muted small">${esc(b.device || '')}</span></td><td>${esc(BUG_ST[b.status] || b.status)}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhum relato com esse filtro.</p>'}</section>`});
}

export function bugPage({user, csrf, b, msg}) {
  const imgs = Array.from({length: b.images}, (_, n) => `<a href="/admin/relatos/${esc(b.id)}/foto/${n}" target="_blank" rel="noopener"><img class="bugimg" src="/admin/relatos/${esc(b.id)}/foto/${n}" alt="Foto ${n + 1} do relato" loading="lazy"></a>`).join('');
  return layout({title: 'Relato', user: {...user, csrf}, wide: true, body: `${adminTabs('relatos')}<p><a href="/admin/relatos">← Todos os relatos</a></p>
<h1 class="pagetitle">${esc(b.title || 'Relato sem título')}</h1>
<p class="muted">${date(b.ts)} · ${esc(BUG_CAT[b.category] || b.category)} · ${esc(b.app)} ${esc(b.version || '')} · ${esc(b.device || '')}<br>De ${esc(b.email || 'conta apagada')}${b.device_name ? ` (aparelho "${esc(b.device_name)}")` : ''}</p>
${msg ? `<p class="alert">${esc(msg)}</p>` : ''}
<section class="card"><h2>O que a pessoa contou</h2><p class="pre">${esc(b.description || '(sem descrição)')}</p>${imgs ? `<div class="bugimgs">${imgs}</div>` : ''}</section>
<section class="card"><h2>Catalogar</h2><form method="post" action="/admin/relatos/${esc(b.id)}" class="bugform">${csrfField(csrf)}
<label>Situação <select name="status">${opts(BUG_ST, b.status)}</select></label>
<label>Categoria <select name="categoria">${opts(BUG_CAT, b.category)}</select></label>
<label>Etiquetas (separadas por vírgula) <input name="tags" value="${esc(b.tags)}" maxlength="200" placeholder="adb, pareamento"></label>
<label>Anotação da equipe <textarea name="nota" rows="4" maxlength="4000">${esc(b.note)}</textarea></label>
<button class="btn">Salvar</button></form>
<form method="post" action="/admin/relatos/${esc(b.id)}/apagar" data-confirm="Apagar este relato e as fotos dele para sempre?">${csrfField(csrf)}<button class="btn sm ghost danger">Apagar relato</button></form></section>
<section class="card"><h2>Registros do aparelho</h2>${b.log ? `<pre class="buglog">${esc(b.log)}</pre>` : '<p class="muted">A pessoa não anexou registros.</p>'}</section>`});
}
