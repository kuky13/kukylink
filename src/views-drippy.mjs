// Drippy screens: admin panel /drippy, public /comunidade and /novidades.
import {layout, esc, csrfField, date, copy, adminTabs} from './views.mjs';

const ago = t => { const m = Math.round((Date.now() - t) / 60e3); return m < 1 ? 'agora' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} d`; };
const BACKEND = {codex: 'Codex (sua conta do ChatGPT nesta VPS)', claude: 'Claude (CLI logado nesta VPS)', api: 'API compatível com OpenAI (URL + chave)'};
const SUBJ = {conta: 'Conta e login', pagamento: 'Pagamento e planos', bug: 'Bug', conectar: 'Não conecta', outro: 'Outro'};
const TST = {ai: ['Drippy respondendo', ''], human: ['com a equipe', 'warn'], closed: ['fechado', '']};

// a different Drippy every day (pose + background); 09 stays only on Discord
const ART = ['01', '02', '03', '04', '05', '06', '07', '08', '10'];
export const drippyArt = () => `/static/drippy/drippy-${ART[Math.floor(Date.now() / 864e5) % ART.length]}.webp`;

export function drippyPage({user, csrf, b, bErr, bible, dc, tickets, flash, announced, version, cl}) {
  const c = b?.conf || {}, L = c.limits || {}, S = b?.suggested || {};
  const lim = (k, label, help) => `<label>${label}<input name="${k}" value="${esc(L[k] ?? 0)}" inputmode="numeric"><small>${help} Sugerido: ${S[k] ?? '-'}. 0 = sem limite.</small></label>`;
  const online = dc.state === 'open';
  const models = b?.models || [];
  const open = tickets.filter(t => t.status !== 'closed');
  return layout({title: 'Drippy', user: {...user, csrf}, wide: true, body: `${adminTabs('drippy')}
<div class="drippyhead"><img src="${drippyArt()}" alt="" width="160" height="90"><div><h1 class="pagetitle">Drippy</h1>
<p class="muted">A gatinha do Discord: conversa com a IA que você escolher, atende tickets e posta as atualizações. Também dá para controlar tudo pelo terminal da VPS com <code>drippybot</code>.</p></div></div>
${flash ? `<p class="alert${flash.ok ? ' ok' : ''} pre">${esc(flash.msg)}</p>` : ''}
${bErr ? `<p class="alert">O cérebro da Drippy não respondeu: ${esc(bErr)}. Na VPS: <code>sudo systemctl status drippybot</code></p>` : ''}
${dc.limitedIntents ? `<p class="nudge">⚠️ <b>Ligue o "Message Content Intent"</b> e o <b>"Server Members Intent"</b> no <a href="https://discord.com/developers/applications">Discord Developer Portal</a> → seu app → Bot → Privileged Gateway Intents. Sem eles, a Drippy só responde quando é mencionada e não dá boas-vindas. Depois, reinicie: <code>sudo systemctl restart kukylink-discord</code>.</p>` : ''}
<div class="tiles"><div class="tile"><span>Bot no Discord</span><b>${online ? '🟢 online' : '🔴 ' + esc(dc.state || 'fora')}</b><small>${esc(dc.tag || '')}${dc.guildName ? ' · ' + esc(dc.guildName) : ''}</small></div>
<div class="tile"><span>IA conectada</span><b>${esc(c.backend || '-')}</b><small>${esc(c.model || 'modelo padrão')}${c.backend === 'codex' ? (b?.codexLogged ? ' · logado' : ' · <b>sem login</b>') : ''}</small></div>
<div class="tile"><span>Mensagens hoje</span><b>${b?.today?.total ?? '-'}</b><small>média ${b?.today?.avgMs ? (b.today.avgMs / 1000).toFixed(1) + ' s' : '-'} · total ${b?.allTime ?? '-'}</small></div>
<div class="tile"><span>Tickets abertos</span><b>${open.length}</b><small>fila da IA: ${b?.queue ? b.queue.running + ' rodando, ' + b.queue.waiting + ' esperando' : '-'}</small></div></div>
<div class="cols"><section class="card"><h2>IA e limites</h2>
<form method="post" action="/drippy/config" class="form">${csrfField(csrf)}
<label>Qual IA a Drippy usa<select name="backend">${Object.entries(BACKEND).map(([k, v]) => `<option value="${k}"${c.backend === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
<label>Modelo<select name="model"><option value="">Padrão da IA</option>${models.map(m => `<option value="${esc(m.slug)}"${c.model === m.slug ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
<input name="model_custom" placeholder="ou digite o nome do modelo" value="${models.some(m => m.slug === c.model) ? '' : esc(c.model || '')}"><small>A lista vem do Codex logado na VPS.</small></label>
<label>Quanto ela pensa antes de responder<select name="effort">${[['minimal', 'Mínimo (mais rápido)'], ['low', 'Pouco (recomendado)'], ['medium', 'Médio'], ['high', 'Muito (mais lento)']].map(([k, v]) => `<option value="${k}"${c.effort === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
<label>Canal onde ela responde tudo<input name="channel" value="${esc(c.channel || '')}"><small>Nos outros canais, só quando alguém menciona @Drippy.</small></label>
<div class="grid2">${lim('perUserHour', 'Mensagens por pessoa por hora', '')}${lim('perUserDay', 'Mensagens por pessoa por dia', '')}${lim('totalDay', 'Total de mensagens por dia', 'Protege o limite do seu plano.')}${lim('maxChars', 'Tamanho máximo da pergunta', 'Em caracteres.')}</div>
<label>Conversas ao mesmo tempo<input name="concurrency" value="${esc(c.concurrency || 2)}" inputmode="numeric"><small>1 a 4. Mais que isso pesa na VPS; o resto espera na fila.</small></label>
<details${c.backend === 'api' ? ' open' : ''}><summary>API compatível com OpenAI</summary><label>Endereço<input name="api_url" value="${esc(c.api?.url || '')}" placeholder="https://api.openai.com/v1"></label><label>Modelo da API<input name="api_model" value="${esc(c.api?.model || '')}"></label>
<label>Chave da API ${b?.apiKeySet ? '<span class="badge yes">guardada</span>' : ''}<input name="api_key" type="password" autocomplete="off" placeholder="${b?.apiKeySet ? 'deixe vazio para manter' : 'cole aqui'}"><small>Guardada só na VPS e nunca mostrada de volta.</small></label></details>
<label class="check"><input type="checkbox" name="paused" value="1"${c.paused ? ' checked' : ''}> Pausar a Drippy (ela para de responder conversas e tickets)</label>
<button class="btn">Salvar</button></form></section>
<section class="card"><h2>Testar</h2><form method="post" action="/drippy/testar" class="row">${csrfField(csrf)}<input name="texto" placeholder="Pergunte algo como se fosse alguém do Discord" maxlength="1500" required><button class="btn sm">Enviar</button></form>
<h2 class="mt">Servidor do Discord</h2>
<p class="muted small">Cria o que falta (cargos, canais, regras, verificação, suporte com tickets, AutoMod, comandos) e atualiza as mensagens fixadas. Nunca apaga nada.</p>
<form method="post" action="/drippy/montar" data-confirm-title="Montar o servidor do Discord?" data-confirm="A Drippy vai criar os canais, cargos, regras e AutoMod que faltam em ${esc(dc.guildName || 'seu servidor')}. Nada existente é apagado." data-confirm-ok="Montar">${csrfField(csrf)}<button class="btn sm"${online ? '' : ' disabled'}>${dc.community?.ready ? 'Atualizar servidor' : 'Montar servidor'}</button></form>
${dc.community?.invite ? `<p class="small">Convite: ${copy(dc.community.invite)}</p>` : ''}
<h2 class="mt">Card de atualização</h2>
<p class="muted small">Versão atual <b>${esc(version)}</b>${cl ? ` · "${esc(cl.title)}"` : ''}. Último card postado: <b>${esc(announced || 'nenhum')}</b>. O card sai sozinho quando sobe uma versão importante (com nota no CHANGELOG).</p>
<form method="post" action="/drippy/anunciar" data-confirm="Postar agora o card da versão ${esc(version)} em #atualizações?">${csrfField(csrf)}<button class="btn sm ghost"${online ? '' : ' disabled'}>Postar card desta versão</button></form></section></div>
<section class="card"><h2>Bíblia da Drippy</h2><p class="muted small">A personalidade dela. ${b?.bibleCustom ? 'Usando a sua versão.' : '<b>Ainda é o rascunho padrão</b>: cole aqui a bíblia oficial.'} As regras de segurança (nunca pedir senha, não inventar, sem travessão) valem sempre, por cima disto.</p>
<form method="post" action="/drippy/biblia" class="form">${csrfField(csrf)}<textarea name="biblia" rows="14" maxlength="60000">${esc(bible)}</textarea><button class="btn sm">Salvar bíblia</button></form></section>
<section class="card"><h2>Tickets</h2>${tickets.length ? `<table><tr><th>#</th><th>Pessoa</th><th>Assunto</th><th>Situação</th><th>Aberto</th><th></th></tr>${tickets.slice(0, 40).map(t => `<tr><td>${t.n}</td><td>${esc(t.userName)}${t.email ? `<br><small class="muted">${esc(t.email)}</small>` : ''}</td><td>${esc(SUBJ[t.subject] || t.subject)}<br><small class="muted trunc">${esc(t.summary || t.desc || '')}</small></td>
<td><span class="badge ${TST[t.status]?.[1] || ''}">${TST[t.status]?.[0] || t.status}</span></td><td>${ago(t.at)}</td><td>${t.status === 'closed' ? '' : `<form method="post" action="/drippy/tickets/${esc(t.id)}" class="row">${csrfField(csrf)}<input name="texto" placeholder="Responder como Equipe" maxlength="1800"><button class="btn sm" name="acao" value="responder">Enviar</button>
<button class="btn sm ghost" name="acao" value="${t.status === 'ai' ? 'human' : 'ai'}">${t.status === 'ai' ? 'Assumir' : 'Devolver à Drippy'}</button><button class="btn sm ghost" name="acao" value="close">Fechar</button></form>`}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhum ticket ainda.</p>'}</section>
<div class="cols"><section class="card"><h2>Últimas respostas</h2>${b?.recent?.length ? `<table class="log"><tr><th>Quando</th><th>Quem</th><th>Pergunta e resposta</th></tr>${b.recent.slice(0, 15).map(r => `<tr><td>${ago(r.t)}<br><small class="muted">${(r.ms / 1000).toFixed(1)} s</small></td><td>${esc(r.user || r.kind)}</td><td><small><b>${esc(r.q)}</b><br>${esc(r.a)}</small></td></tr>`).join('')}</table>` : '<p class="muted">Nada ainda.</p>'}
<p class="muted small">Guardamos só as últimas 50, para você acompanhar. Nada de conversas para sempre.</p></section>
<section class="card"><h2>Quem mais conversa hoje</h2>${b?.today?.top?.length ? `<table><tr><th>Pessoa</th><th>Mensagens</th></tr>${b.today.top.map(u => `<tr><td>${esc(u.name || u.id)}</td><td>${u.n}</td></tr>`).join('')}</table>` : '<p class="muted">Ninguém ainda.</p>'}
<h2 class="mt">Erros recentes</h2>${b?.errors?.length ? `<table class="log">${b.errors.slice(0, 8).map(e => `<tr><td>${ago(e.t)}</td><td class="pre small">${esc(e.msg)}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhum.</p>'}</section></div>`});
}

const DISCORD = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M19.3 5.3A17 17 0 0 0 15 4l-.5 1.1a15.6 15.6 0 0 0-5 0L9 4a17 17 0 0 0-4.3 1.3C2 9.4 1.3 13.4 1.6 17.3A17 17 0 0 0 6.9 20l1.1-1.8c-.6-.2-1.2-.5-1.7-.9l.4-.3a12.2 12.2 0 0 0 10.6 0l.4.3c-.5.4-1.1.7-1.7.9l1.1 1.8a17 17 0 0 0 5.3-2.7c.4-4.5-.7-8.5-3.1-12zM8.7 15c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1zm6.6 0c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1z"/></svg>';
const join = invite => invite ? `<a class="btn lg discord" href="${esc(invite)}" rel="noopener">${DISCORD} Entrar no Discord</a>` : '<span class="btn lg disabled">Discord abrindo em breve</span>';

export function communityPage({user, invite}) {
  return layout({title: 'Comunidade', user, wide: true, body: `<section class="drippyhero"><div><p class="eyebrow">Comunidade oficial</p><h1>Conheça a <em>Drippy</em></h1>
<p class="lead">A assistente que cuida do Discord do Kukylink. Ela tira dúvidas na hora, atende o suporte e avisa cada novidade.</p>${join(invite)}</div>
<img src="${drippyArt()}" alt="Drippy, uma gata laranja de óculos redondos e moletom verde-água, acenando para a câmera" width="1200" height="675"></section>
<div class="grid3">
<section class="card"><h3>💬 Fale com ela</h3><p>Em <b>#fale-com-a-drippy</b> ela responde tudo sobre o Kukylink: como instalar, conectar sua IA, planos e dúvidas do dia a dia.</p></section>
<section class="card"><h3>🎫 Suporte com tickets</h3><p>Em <b>#suporte</b>: tire dúvidas com a Drippy em particular, ou abra um ticket e fale com a equipe quando precisar de um humano.</p></section>
<section class="card"><h3>🚀 Novidades primeiro</h3><p>Toda atualização importante ganha um card em <b>#atualizações</b>. Toque em "Quero ser avisado" para ser marcado. <a href="/novidades">Ver as novidades</a></p></section></div>
<section class="card narrow prose"><h2>Como entrar</h2><ol><li>Toque em <b>Entrar no Discord</b>.</li><li>Leia as regras e toque em <b>Li e aceito as regras</b>: o servidor libera na hora.</li><li>Dê um oi para a Drippy em <b>#fale-com-a-drippy</b>.</li></ol>
<p class="muted small">Quem tem Pro ou Infinito e liga o Discord na conta (Painel → Segurança) ganha o cargo no servidor. A Drippy usa IA: ela pode errar, e nunca pede senha, código ou chave. O que você escreve para ela é enviado à IA para gerar a resposta (veja a <a href="/privacidade">Privacidade</a>).</p></section>`});
}

export function newsPage({user, list, invite}) {
  return layout({title: 'Novidades', user, body: `<section class="card narrow prose"><h1>Novidades</h1><p class="muted">O que mudou em cada versão do Kukylink. Os cards das atualizações importantes também saem no ${invite ? `<a href="${esc(invite)}">Discord</a>` : 'Discord'}.</p>
${list.map(e => `<article class="news" id="v${esc(e.version)}"><h2>${esc(e.title || 'Versão ' + e.version)} <span class="badge${e.important ? ' yes' : ''}">v${esc(e.version)}</span></h2><p class="muted small">${esc(e.date)}</p>
<ul>${e.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>${e.forWho ? `<p><b>Para quem usa:</b> ${esc(e.forWho)}</p>` : ''}</article>`).join('')}</section>`});
}
