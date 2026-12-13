// Public community screens: /comunidade and /novidades, and the daily Drippy art.
import {layout, esc, cafeCard} from './views.mjs';

// a different Drippy every day (pose + background); 09 stays only on Discord
const ART = ['01', '02', '03', '04', '05', '06', '07', '08', '10'];
export const drippyArt = (shift = 0) => `/static/drippy/drippy-${ART[(Math.floor(Date.now() / 864e5) + shift) % ART.length]}.webp`;
// /comunidade shows another pose than the home page on the same day

const DISCORD = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M19.3 5.3A17 17 0 0 0 15 4l-.5 1.1a15.6 15.6 0 0 0-5 0L9 4a17 17 0 0 0-4.3 1.3C2 9.4 1.3 13.4 1.6 17.3A17 17 0 0 0 6.9 20l1.1-1.8c-.6-.2-1.2-.5-1.7-.9l.4-.3a12.2 12.2 0 0 0 10.6 0l.4.3c-.5.4-1.1.7-1.7.9l1.1 1.8a17 17 0 0 0 5.3-2.7c.4-4.5-.7-8.5-3.1-12zM8.7 15c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1zm6.6 0c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1z"/></svg>';
const join = invite => invite ? `<a class="btn lg discord" href="${esc(invite)}" rel="noopener">${DISCORD} Entrar no Discord</a>` : '<span class="btn lg disabled">Discord abrindo em breve</span>';

export function communityPage({user, invite}) {
  return layout({title: 'Comunidade', user, wide: true, body: `<section class="drippyhero"><div><p class="eyebrow">Comunidade oficial</p><h1>Conheça a <em>Drippy</em></h1>
<p class="lead">A assistente que cuida do Discord do Kukylink. Ela tira dúvidas na hora, atende o suporte e avisa cada novidade.</p>${join(invite)}</div>
<img src="${drippyArt(4)}" alt="Drippy, uma gata laranja de óculos redondos e moletom verde-água" width="1200" height="675"></section>
<div class="grid3">
<section class="card"><h3>💬 Fale com ela</h3><p>Em <b>#fale-com-a-drippy</b> ela responde tudo sobre o Kukylink: como instalar, conectar sua IA, planos e dúvidas do dia a dia.</p></section>
<section class="card"><h3>🎫 Suporte com tickets</h3><p>Em <b>#suporte</b>: tire dúvidas com a Drippy em particular, ou abra um ticket e fale com a equipe quando precisar de um humano.</p></section>
<section class="card"><h3>🚀 Novidades primeiro</h3><p>Toda atualização importante ganha um card em <b>#atualizações</b>. Toque em "Quero ser avisado" para ser marcado. <a href="/novidades">Ver as novidades</a></p></section></div>
<section class="card narrow prose"><h2>Como entrar</h2><ol><li>Toque em <b>Entrar no Discord</b>.</li><li>Leia as regras e toque em <b>Li e aceito as regras</b>: o servidor libera na hora.</li><li>Dê um oi para a Drippy em <b>#fale-com-a-drippy</b>.</li></ol>
<p class="muted small">Quem tem Pro ou Infinito e liga o Discord na conta (Painel → Segurança) ganha o cargo no servidor. A Drippy usa IA: ela pode errar, e nunca pede senha, código ou chave. O que você escreve para ela é enviado à IA para gerar a resposta (veja a <a href="/privacidade">Privacidade</a>).</p></section>
<div class="narrow-wrap">${cafeCard(true)}</div>`});
}

export function newsPage({user, list, invite}) {
  return layout({title: 'Novidades', user, body: `<section class="card narrow prose"><h1>Novidades</h1><p class="muted">O que mudou em cada versão do Kukylink. Os cards das atualizações importantes também saem no ${invite ? `<a href="${esc(invite)}">Discord</a>` : 'Discord'}.</p>
${list.map(e => `<article class="news" id="v${esc(e.version)}"><h2>${esc(e.title || 'Versão ' + e.version)} <span class="badge${e.important ? ' yes' : ''}">v${esc(e.version)}</span></h2><p class="muted small">${esc(e.date)}</p>
<ul>${e.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>${e.forWho ? `<p><b>Para quem usa:</b> ${esc(e.forWho)}</p>` : ''}</article>`).join('')}</section>`});
}
