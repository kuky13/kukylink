// Plans: pricing page, the Pix order page, the "Seu plano" card in the dashboard and the admin page for payments.
import {layout, esc, csrfField, date, copy, adminTabs, DONE_CHECK} from './views.mjs';
import {PLANS, LIMITS, INFINITO_TOTAL, brl, savings, nextReset, myOrders} from './plans.mjs';
import {enabled as autoPay} from './gateway-mercadopago.mjs';

const n = v => Number(v).toLocaleString('pt-BR');
const day = t => new Date(t).toLocaleDateString('pt-BR', {timeZone: 'America/Sao_Paulo'});
const KIND = {free: 'Free', admin: 'Administrador', infinito: 'Infinito', ...Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, 'Pro ' + p.name]))};
const STATUS = {pending: 'aguardando o Pix', claimed: 'conferindo o pagamento', paid: 'pago', canceled: 'cancelado', refunded: 'devolvido'};
const CHECK = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const li = items => `<ul class="feats">${items.map(i => `<li>${CHECK}<span>${i}</span></li>`).join('')}</ul>`;
// Long lists show what matters first; the rest is one tap away.
const liShort = (items, n = 4) => li(items.slice(0, n)) + (items.length > n ? `<details class="morefeats"><summary>Ver tudo</summary>${li(items.slice(n))}</details>` : '');

function buy(user, csrf, plan, label, cls = '') {
  if (!user) return `<a class="btn ${cls}" href="/criar-conta?voltar=${encodeURIComponent('/planos?plano=' + plan)}">${label}</a>`;
  return `<form method="post" action="/planos/${plan}/assinar">${csrfField(csrf)}<button class="btn ${cls}">${label}</button></form>`;
}

export function plansPage({user, csrf, t, used, left, error, chosen = ''}) {
  const F = LIMITS.free, P = LIMITS.pro, mine = k => t && (t.kind === k || (k === 'free' && !t.pro));
  const card = (k, tag, cls = '') => {
    if (chosen === k) cls += ' picked';
    const p = PLANS[k], month = Math.round(p.price / (p.days / 30));
    return `<article class="plan ${cls}">${tag ? `<span class="ptag">${tag}</span>` : ''}<h3>${p.name}</h3>
<p class="price">${k === 'semanal' ? `${brl(p.price)}<span class="per">/semana</span>` : `${brl(month)}<span class="per">/mês</span>`}</p>
<p class="muted small">${k === 'semanal' ? `cerca de ${brl(month)} por mês, se renovar toda semana` : `${brl(p.price)} por ${p.days} dias, pagos de uma vez`}</p>
${buy(user, csrf, k, t?.pro && !t.lifetime ? 'Renovar' : 'Assinar', k === 'mensal' ? '' : 'ghost')}</article>`;
  };
  return layout({title: 'Planos', user: user && {...user, csrf}, wide: true, body: `<section class="plans-hero"><h1>Escolha seu plano</h1>
<p>Mais economia, mais tempo e opções para cada necessidade. Comece grátis e mude quando quiser.</p>
${t ? `<p class="myplan">Seu plano agora: <b>${esc(KIND[t.kind] || 'Pro')}</b>${t.until ? ` até ${day(t.until)}` : ''}${!t.pro ? ` · ${n(used)} de ${n(F.calls)} chamadas este mês` : ''}</p>` : ''}
${error ? `<p class="alert">${esc(error)}</p>` : ''}${chosen && user && PLANS[chosen] ? `<p class="alert ok">Você escolheu o plano <b>${esc(PLANS[chosen].name)}</b>. Toque em <b>Assinar</b> nele para continuar.</p>` : ''}</section>
<div class="plangrid">
<article class="plan free"><h3>Free</h3><p class="price">R$ 0</p><p class="muted small">para sempre</p>
${liShort([`Até <b>${F.devices} aparelhos</b> conectados`, `<b>${n(F.calls)} chamadas</b> de ferramentas por mês (cada ação da IA conta 1: ler um arquivo, listar uma pasta, mover um arquivo)`, `Até ${F.gb} GB de tráfego por mês`, 'Todos os recursos do app', 'Aviso no chat ao chegar em 80%', 'Renova todo dia 1º às 00:00 (UTC)'])}
${mine('free') ? '<span class="btn ghost disabled">Seu plano</span>' : user ? '' : '<a class="btn ghost" href="/criar-conta">Começar grátis</a>'}</article>
<div class="pro"><div class="prohead"><h2>Pro</h2>${li(['<b>Chamadas sem limite</b> para uso normal', `Até ${P.devices} aparelhos`, `<span class="withq">Tudo do Free, mas sem limites <details class="qhelp"><summary aria-label="O que muda do Free para o Pro?">?</summary><div class="qpop">
<div class="qtop"><b>O que muda do Free para o Pro</b><button type="button" class="qclose" aria-label="Fechar">×</button></div>
<table><tr><th></th><th>Free</th><th>Pro</th></tr>
<tr><td>Chamadas de ferramentas</td><td>${n(F.calls)} por mês</td><td><b>Sem limite</b></td></tr>
<tr><td>Aparelhos conectados</td><td>${F.devices}</td><td><b>Até ${P.devices}</b></td></tr>
<tr><td>Pedidos por minuto</td><td>${F.rate}</td><td><b>${P.rate}</b></td></tr>
<tr><td>Bloqueio no fim da franquia</td><td>Sim, até o dia 1º</td><td><b>Não existe</b></td></tr></table>
<p>Os recursos do app são os mesmos nos dois: ler, achar, editar e organizar arquivos, comandos com sua aprovação e modo admin.</p>
<p class="fair"><b>Ilimitado com uso justo:</b> para uso normal, você nunca vai sentir limite. Se o uso for exagerado (automação pesada sem parar, revenda de acesso, abuso), existe um teto alto para proteger o servidor de todos (${P.gb} GB de tráfego por mês e ${P.rate} pedidos por minuto). Antes de limitar, a gente avisa.</p>
</div></details></span>`, 'Servidor hospedado e cuidado por nós', '<a href="/oficina">Oficina</a>: posts e canal exclusivos'])}</div>
<div class="procards">${card('semanal')}${card('mensal', 'MAIS POPULAR', 'pop')}${card('semestral')}${card('anual', 'MELHOR OFERTA RECORRENTE', 'best')}</div></div>
<article class="plan infinito"><span class="ptag gold">∞ ILIMITADO PARA SEMPRE · ${INFINITO_TOTAL} VAGAS</span><h3>INFINITO</h3>
<p class="lead">Compre uma vez. Aproveite enquanto o Kukylink existir.</p>
<p class="price">${brl(PLANS.infinito.price)}</p><p class="muted small">pagamento único · acesso vitalício</p>
<p class="freedays gold"><b>Custa o mesmo que ${Math.round(PLANS.infinito.price / PLANS.mensal.price)} meses do Mensal</b> <span>e depois é tudo seu, sem pagar mais nada</span></p>
${li(['Tudo do Pro, sem mensalidade e sem renovação', 'Vale enquanto o serviço Kukylink existir (e se um dia ele fechar, a gente avisa 90 dias antes)', 'Pessoal: fica na sua conta e não pode ser transferido', 'Cargo exclusivo no Discord e suporte com prioridade máxima: você vira tipo o nosso rei da Inglaterra (a gente só falta fazer reverência)'])}
<p class="left"><b>${left > 0 ? `Restam ${left} de ${INFINITO_TOTAL}` : 'Esgotado'}</b></p>
${t?.kind === 'infinito' ? '<span class="btn disabled">Você é Infinito</span>' : left > 0 ? buy(user, csrf, 'infinito', 'Garantir minha licença', 'gold') : '<span class="btn disabled">Esgotado</span>'}</article>
<article class="plan self"><h3>Self-hosted</h3><p class="price">Grátis</p><p class="muted small">código aberto</p>
${li(['Instale no seu computador ou na sua VPS', 'Sem franquia de chamadas do Kukylink', 'Servidor e manutenção por sua conta'])}
<a class="btn ghost" href="https://github.com/kuky13/kukylink">Ver no GitHub</a></article>
</div>
<section class="card narrow prose plansfaq"><h2>Perguntas rápidas</h2>
<details class="faq"><summary>Como pago?</summary><p>${autoPay() ? 'Por Pix ou, no Mensal, Semestral e Anual, por assinatura no cartão, que renova sozinha ; dá para cancelar quando quiser em Meus pagamentos. Quem prefere Pix paga cada período por Pix e a Drippy avisa antes de vencer. Semanal e Infinito são um Pix único, sem renovação. A confirmação é automática, pelo Mercado Pago.' : 'Por Pix, com o valor certinho. A gente confere o pagamento e libera o plano, normalmente no mesmo dia. Não pedimos cartão e não existe cobrança automática: nada renova sozinho.'}</p></details>
<details class="faq"><summary>O Pro é ilimitado mesmo?</summary><p>Para uso normal, sim: chamadas sem limite e sem bloqueio no fim do mês. Se o uso for exagerado, existe um teto bem alto para proteger o servidor de todos: ${P.devices} aparelhos, ${P.gb} GB de tráfego por mês e ${P.rate} pedidos por minuto. Se alguém passar disso, falamos antes de limitar.</p></details>
<details class="faq"><summary>O que é uma chamada de ferramenta?</summary><p>Toda vez que a sua IA faz uma ação no seu computador, conta 1 chamada. Pedir "lê esse PDF" é 1 chamada. Pedir "organiza minha pasta Downloads" pode ser algumas dezenas, porque a IA lista, lê e move arquivos um a um. As ${n(F.calls)} do Free costumam dar para o mês de uso normal.</p></details>
<details class="faq"><summary>Qual plano compensa mais?</summary><p>Todos dão o mesmo acesso. O que muda é o tempo: o preço por mês é menor nos períodos maiores (veja o valor em cada cartão).</p></details>
<details class="faq"><summary>Preciso de nota fiscal?</summary><p>É só pedir pelo <a href="/suporte">suporte</a>.</p></details>
<details class="faq"><summary>Achou um bug ou tem dúvida?</summary><p>Fale com a gente no <a href="/discord">Discord</a>: a Drippy responde na hora e a equipe acompanha os bugs.</p></details>
<details class="faq"><summary>O que acontece no fim do período?</summary><p>A conta volta para o Free. Nada é apagado.</p></details>
<details class="faq"><summary>O que significa vitalício no Infinito?</summary><p>Acesso Pro enquanto o serviço Kukylink existir, não pela vida toda do comprador. Se um dia o serviço fechar, avisamos com pelo menos 90 dias de antecedência, e o código continua aberto para você hospedar o seu.</p></details>
<details class="faq"><summary>Posso desistir?</summary><p>Sim. Em até 7 dias depois do pagamento devolvemos o valor inteiro, é só pedir no <a href="/suporte">Suporte</a>.</p></details>
<p class="muted small">Detalhes completos nos <a href="/termos#planos">Termos de uso</a>.</p></section>`});
}

export function orderPage({user, csrf, o, qr, code, pix, done}) {
  const p = PLANS[o.plan], open = ['pending', 'claimed'].includes(o.status);
  return layout({title: 'Pagamento', user: {...user, csrf}, body: `<section class="card narrow cafe-page order"><h1>${o.plan === 'infinito' ? 'Licença Infinito' : 'Pro ' + esc(p.name)}</h1>
<p class="price">${brl(o.amount)}</p><p class="muted">Pedido <code>${esc(o.txid)}</code> · ${esc(STATUS[o.status])}</p>
${done ? `<p class="alert ok">${esc(done)}</p>` : ''}
${o.status === 'pending' ? `<ol class="paysteps"><li>Abra o app do seu banco → Pix → <b>Ler QR code</b> (ou Pix copia e cola). O valor já vem preenchido.</li><li>Pague e volte aqui para tocar em <b>Já paguei</b>.</li></ol>
<div class="qr"><img src="${qr}" alt="QR code Pix de ${brl(o.amount)}" width="220" height="220"></div>${copy(code, 'copiar')}
<dl class="pixinfo"><dt>Recebedor</dt><dd>${esc(pix.name)}</dd><dt>CNPJ</dt><dd>${esc(pix.cnpj)}</dd><dt>Valor</dt><dd>${brl(o.amount)}</dd></dl>
<form method="post" action="/planos/pedido/${o.id}/paguei">${csrfField(csrf)}<button class="btn">Já paguei</button></form>
${o.plan === 'infinito' ? '<p class="muted small">Sua licença fica reservada por 24 horas enquanto o pagamento não chega.</p>' : ''}` : ''}
${o.status === 'claimed' ? '<p>Recebemos o seu aviso. Assim que o Pix aparecer na conta, o plano é liberado e você recebe uma mensagem. Normalmente leva poucas horas.</p>' : ''}
${o.status === 'paid' ? `<div class="pairdone">${DONE_CHECK}<p class="alert ok">Plano liberado em ${esc(date(o.paid_at))}. Obrigado por apoiar o Kukylink! 🧡</p></div><a class="btn" href="/painel">Ir para o painel</a>` : ''}
${open ? `<form method="post" action="/planos/pedido/${o.id}/cancelar" data-confirm-title="Cancelar este pedido?" data-confirm="Se você já pagou, não cancele: fale com o Suporte." data-confirm-ok="Cancelar pedido">${csrfField(csrf)}<button class="btn sm ghost">Cancelar pedido</button></form>` : ''}
<p class="muted small">${autoPay() ? '' : 'Não existe cobrança automática. '}Desistiu? Até 7 dias depois do pagamento devolvemos tudo: peça no <a href="/suporte">Suporte</a>.</p></section>`});
}

// Card at the top of the dashboard (anchor #plano, where the header badge points): the plan, a renewal strip
// when 3 days or less are left, and the order history.
const ORDER_TAG = {pending: '', claimed: 'warn', paid: 'ok', canceled: 'err', refunded: 'err'};
function orderHistory(uid) {
  const list = uid ? myOrders(uid) : [];
  if (!list.length) return '';
  return `<details class="orderhist"><summary>Meus pedidos (${list.length})</summary><div class="orderwrap"><table><tr><th>Data</th><th>Plano</th><th>Valor</th><th>Situação</th></tr>
${list.map(o => `<tr><td>${esc(day(o.created_at))}</td><td>${o.status === 'pending' || o.status === 'claimed' ? `<a href="/planos/pedido/${esc(o.id)}">${esc(PLANS[o.plan]?.name || o.plan)}</a>` : esc(PLANS[o.plan]?.name || o.plan)}</td><td>${brl(o.amount)}</td><td><span class="badge ${ORDER_TAG[o.status] || ''}">${esc(STATUS[o.status] || o.status)}</span></td></tr>`).join('')}</table></div></details>`;
}
export function planCard({t, used, devices, uid}) {
  const F = LIMITS.free, hist = orderHistory(uid);
  if (t.pro) {
    const left = t.until ? Math.ceil((t.until - Date.now()) / 864e5) : null;
    const soon = left !== null && left <= 3 ? `<a class="renewbar" href="/planos"><span>Seu Pro vence ${left <= 0 ? 'hoje' : left === 1 ? 'amanhã' : `em ${left} dias`}</span><b>Renovar</b></a>` : '';
    return `<section class="card plancard pro" id="plano"><div class="grow">${soon}<span class="badge yes">${esc(KIND[t.kind] || 'Pro')}</span> <b>Chamadas sem limite</b>
<p class="muted small">${t.lifetime ? 'Acesso vitalício.' : `Válido até ${day(t.until)}.${autoPay() ? '' : ' Nada renova sozinho.'}`} ${devices} de ${LIMITS.pro.devices} aparelhos.</p>${hist}</div>${t.lifetime ? '' : '<a class="btn sm ghost" href="/planos">Renovar</a>'}</section>`;
  }
  const pct = Math.min(used / F.calls * 100, 100), warn = pct >= 80;
  return `<section class="card plancard" id="plano"><div class="grow"><div class="row between"><span><span class="badge">Free</span> <b>${n(used)}</b> de ${n(F.calls)} chamadas este mês</span><span class="muted small">renova ${day(nextReset())}</span></div>
<div class="meter${warn ? ' warn' : ''}" role="meter" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="Chamadas usadas"><i style="width:${pct.toFixed(1)}%"></i></div>
<p class="muted small">${devices} de ${F.devices} aparelhos${t.expired ? ` · seu Pro terminou em ${day(t.expired)}` : ''}${warn ? ' · <b>Você já passou de 80%.</b>' : ''}</p>${hist}</div>
<a class="btn sm" href="/planos">Ver planos</a></section>`;
}

export function adminPlansPage({user, csrf, pending, recent, rev, sold, left, msg}) {
  const row = o => `<tr><td>${esc(date(o.created_at))}</td><td>${esc(o.email || '(conta apagada)')}</td><td>${esc(PLANS[o.plan]?.name || o.plan)}</td><td><b>${brl(o.amount)}</b></td><td><code>${esc(o.txid)}</code>${o.gateway ? ' <span class="badge">Mercado Pago</span>' : ''}</td><td><span class="badge ${o.status === 'claimed' ? 'warn' : ''}">${esc(STATUS[o.status])}</span></td>`;
  return layout({title: 'Planos e pagamentos', user: {...user, csrf}, wide: true, body: `${adminTabs('planos')}<h1 class="pagetitle">Planos e pagamentos</h1>
${msg ? `<p class="flash">${esc(msg)}</p>` : ''}
<div class="tiles"><div class="tile"><span>Recebido este mês</span><b>${brl(rev.month)}</b></div><div class="tile"><span>Assinantes Pro agora</span><b>${rev.pro}</b></div><div class="tile"><span>Contas Free</span><b>${rev.free}</b></div><div class="tile"><span>Infinito vendidas</span><b>${sold} de ${INFINITO_TOTAL}</b></div></div>
<section class="card"><h2>Esperando confirmação</h2><p class="muted small">Confira no extrato do banco o <b>valor</b> e, quando aparecer, o identificador do pedido. Só confirme depois que o dinheiro entrou.</p>
${pending.length ? `<table><tr><th>Quando</th><th>Conta</th><th>Plano</th><th>Valor</th><th>Pedido</th><th>Situação</th><th></th></tr>${pending.map(o => `${row(o)}<td class="acts2">
<form method="post" action="/admin/planos/${o.id}/confirmar" data-confirm-title="Confirmar pagamento?" data-confirm="Confirme só se ${brl(o.amount)} entrou na conta. O plano ${esc(PLANS[o.plan]?.name)} será liberado para ${esc(o.email)}." data-confirm-ok="Pagamento recebido">${csrfField(csrf)}<button class="btn sm">Pagamento recebido</button></form>
<form method="post" action="/admin/planos/${o.id}/recusar">${csrfField(csrf)}<button class="btn sm ghost">Recusar</button></form></td></tr>`).join('')}</table>` : '<p class="muted">Nenhum pedido aberto.</p>'}</section>
<div class="cols"><section class="card"><h2>Dar ou corrigir um plano</h2><p class="muted small">Para presentes, parcerias ou corrigir um erro. Não gera cobrança.</p>
<form method="post" action="/admin/planos/dar" class="form">${csrfField(csrf)}<label>E-mail da conta<input name="email" type="email" required></label>
<label>Plano<select name="plano">${Object.entries(PLANS).map(([k, p]) => `<option value="${k}">${p.name}${p.days ? ` (+${p.days} dias)` : ` (vitalício, ${left} livres)`}</option>`).join('')}</select></label><button class="btn sm">Dar plano</button></form>
<form method="post" action="/admin/planos/encerrar" class="form mt" data-confirm="Voltar essa conta para o Free agora?">${csrfField(csrf)}<label>Voltar para o Free (e-mail)<input name="email" type="email" required></label><button class="btn sm ghost">Encerrar plano</button></form></section>
<section class="card"><h2>Últimos pagamentos</h2>${recent.length ? `<table><tr><th>Quando</th><th>Conta</th><th>Plano</th><th>Valor</th><th>Pedido</th><th>Situação</th><th></th></tr>${recent.map(o => `${row(o)}<td>${o.status === 'paid' ? `<form method="post" action="/admin/planos/${o.id}/devolver" data-confirm-title="Devolver este pagamento?" data-confirm="${o.gateway ? `Tira o plano que esse pedido deu. Um Pix avulso volta sozinho pelo Mercado Pago; numa assinatura, ela é cancelada e o reembolso de ${brl(o.amount)} você faz no painel do Mercado Pago.` : `Tira o plano que esse pedido deu. Faça o Pix de volta de ${brl(o.amount)} pelo banco.`}" data-confirm-ok="Devolver">${csrfField(csrf)}<button class="btn sm ghost">Devolver</button></form>` : ''}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhum ainda.</p>'}</section></div>`});
}
