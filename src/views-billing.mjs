// Pages of the automatic billing (Mercado Pago): the confirmation before paying, the Pix QR page, "Meus pagamentos", the thank-you
// page after the hosted checkout, and the dashboard banners.
import {layout, esc, csrfField, copy, date, DONE_CHECK} from './views.mjs';
import {PLANS, brl} from './plans.mjs';
import {checkoutUrlOk} from './gateway-mercadopago.mjs';

const title = plan => plan === 'infinito' ? 'Licença Infinito' : 'Pro ' + esc(PLANS[plan]?.name || plan);
const AUTO = {mensal: 'todo mês', semestral: 'a cada 6 meses', anual: 'todo ano'};
const STATUS = {pending: 'aguardando o pagamento', paid: 'pago', overdue: 'vencido', canceled: 'cancelado', erro: 'pago, mas vamos devolver',
  refunded: 'devolvido', disputa: 'em contestação no banco', perdido: 'contestação aceita pelo banco'};
const SUB = {pending: 'esperando a autorização', active: 'ativa', overdue: 'cobrança atrasada', canceled: 'cancelada'};
const NF = '<p class="muted small">Precisa de nota fiscal? Fale com o <a href="/suporte">suporte</a>.</p>';
const QR = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const CHECKOUT = checkoutUrlOk;

// Before paying: the plan, the price and what goes to the payment operator (only the account's name and email).
export function confirmPage({user, csrf, plan, error, needDoc}) {
  const p = PLANS[plan];
  return layout({title: 'Pagamento', user: {...user, csrf}, body: `<section class="card narrow billing-form"><h1>${title(plan)}</h1>
<p class="price">${brl(p.price)}${AUTO[plan] ? ` <small class="muted">${AUTO[plan]}</small>` : ''}</p>
<p>O pagamento é processado pelo <b>Mercado Pago</b>. Ele recebe o e-mail da sua conta (<b>${esc(user.email)}</b>) e o valor. Nós não vemos nem guardamos dados de cartão.</p>
${error ? `<p class="alert">${esc(error)}</p>` : ''}
<form method="post" action="/pagamentos/${esc(plan)}/dados" class="form">${csrfField(csrf)}
${needDoc ? `<p>O Mercado Pago pediu o CPF de quem paga para gerar este Pix. Ele vai só para o Mercado Pago: <b>nós não guardamos</b>.</p>
<label>CPF<input name="cpf" inputmode="numeric" autocomplete="off" maxlength="14" required placeholder="000.000.000-00"></label>` : ''}
<button class="btn">${needDoc ? 'Gerar o Pix' : AUTO[plan] ? 'Ir para o pagamento' : 'Gerar o Pix'}</button></form>
${AUTO[plan] ? `<p class="muted small">Na página do Mercado Pago você informa o cartão (ou usa o saldo da conta dele) e assina: a cobrança renova sozinha ${AUTO[plan]}. Dá para cancelar quando quiser, aqui em <a href="/pagamentos">Meus pagamentos</a>. Quem prefere Pix paga cada período por Pix e a Drippy avisa antes de vencer; se a assinatura não estiver liberada, você paga um Pix do período.</p>` : '<p class="muted small">Pagamento único, sem renovação automática.</p>'}
<p class="muted small">Desistiu? Até 7 dias depois do pagamento devolvemos tudo: peça no <a href="/suporte">Suporte</a>. Detalhes na <a href="/privacidade#pagamentos">Privacidade</a>.</p></section>`});
}

export function payPage({user, csrf, b, sub, canSimulate}) {
  const pending = b.status === 'pending' || b.status === 'overdue';
  const late = pending && b.expires_at && b.expires_at <= Date.now();
  const qr = pending && !late && b.qr_payload;
  return layout({title: 'Pagamento', user: {...user, csrf}, body: `<section class="card narrow cafe-page order" data-wait-src="/pagamentos/estado/${esc(b.id)}" data-wait-for="${esc(b.status)}">
<h1>${title(b.plan)}</h1><p class="price">${brl(b.cents)}</p><p class="muted">${esc(late ? 'Pix expirado' : STATUS[b.status] || b.status)}</p>
${qr ? `<ol class="paysteps"><li>Abra o app do seu banco → Pix → <b>Ler QR code</b> (ou Pix copia e cola). O valor já vem preenchido.</li>
<li>Pronto! Esta página atualiza sozinha quando o Pix cair.</li></ol>
${QR.test(b.qr_image || '') ? `<div class="qr"><img src="${esc(b.qr_image)}" alt="QR code Pix de ${brl(b.cents)}" width="220" height="220"></div>` : ''}${copy(b.qr_payload, 'copiar')}
${AUTO[b.plan] && !b.sub_id ? `<p class="muted small">A renovação automática ainda não está liberada, então este Pix paga um período. Perto do vencimento a Drippy te lembra de renovar.</p>` : ''}
<p class="muted small waitnote">Esperando o Pix… 💛</p>
${canSimulate ? `<form method="post" action="/pagamentos/p/${esc(b.id)}/simular" class="form">${csrfField(csrf)}<button class="btn sm ghost">Simular pagamento (teste)</button></form>` : ''}` : ''}
${late ? `<p>Esse Pix expirou sem pagamento. Gere outro, leva um segundo.</p><form method="post" action="/pagamentos/${esc(b.plan)}/dados">${csrfField(csrf)}<button class="btn">Gerar outro Pix</button></form>` : ''}
${b.status === 'pending' && !b.qr_payload && CHECKOUT(b.checkout_url) ? `<p>O pagamento continua na página segura do Mercado Pago, onde você informa o cartão e autoriza a assinatura.</p>
<p><a class="btn" href="${esc(b.checkout_url)}" rel="noopener noreferrer">Ir para o pagamento</a></p><p class="muted small waitnote">Esperando o Pix… 💛</p>` : ''}
${b.status === 'overdue' && b.sub_id ? `<p>A cobrança desta assinatura não passou. O Mercado Pago pode tentar de novo nos próximos dias: confira o limite e os dados do cartão. Se preferir, pague um período por Pix.</p><a class="btn" href="/planos">Ver planos</a>` : ''}
${b.status === 'paid' ? `<div class="pairdone">${DONE_CHECK}<p class="alert ok">Pix recebido em ${esc(date(b.paid_at))}. Seu plano está liberado! Obrigada por apoiar o Kukylink 🧡</p></div>
<a class="btn" href="/painel">Ir para o painel</a>${NF}` : ''}
${b.status === 'erro' ? '<p class="alert">Seu Pix chegou, mas não deu para liberar esse plano (por exemplo, as licenças acabaram). A equipe já foi avisada e vai devolver o valor inteiro.</p>' : ''}
${b.status === 'refunded' ? '<p>Esse pagamento foi devolvido.</p>' : ''}
${b.status === 'disputa' || b.status === 'perdido' ? '<p>Esse pagamento foi contestado no banco. Se tiver dúvida, fale com o <a href="/suporte">suporte</a>.</p>' : ''}
${b.status === 'canceled' ? '<p>Esta cobrança foi cancelada. Para assinar de novo, escolha um plano.</p><a class="btn" href="/planos">Ver planos</a>' : ''}
<p class="muted small"><a href="/pagamentos">Meus pagamentos</a></p></section>`});
}

// back_url of the hosted checkout: the webhook confirms the payment; this page only says so.
export function thanksPage({user, csrf}) {
  return layout({title: 'Obrigada!', user: {...user, csrf}, body: `<section class="card narrow cafe-page"><h1>Obrigada! 🧡</h1>
<p>Assim que o Mercado Pago confirmar o pagamento, seu plano é liberado sozinho e você recebe um aviso. No Pix costuma levar poucos segundos; na assinatura no cartão, a primeira cobrança pode levar até cerca de 1 hora.</p>
<p><a class="btn" href="/pagamentos">Meus pagamentos</a> <a class="btn ghost" href="/painel">Ir para o painel</a></p>${NF}</section>`});
}

export function myBillingPage({user, csrf, sub, pays, msg}) {
  return layout({title: 'Meus pagamentos', user: {...user, csrf}, body: `<section class="card narrow"><h1>Meus pagamentos</h1>
${msg ? `<p class="flash">${esc(msg)}</p>` : ''}
${sub ? `<h2>Assinatura</h2><p>${title(sub.plan)} · <b>${esc(SUB[sub.status] || sub.status)}</b> · cartão</p>
<form method="post" action="/pagamentos/assinatura/cancelar" data-confirm-title="Cancelar a assinatura?" data-confirm="As próximas cobranças param. Você continua com o Pro até o fim do período que já pagou." data-confirm-ok="Cancelar assinatura">${csrfField(csrf)}<button class="btn sm ghost">Cancelar assinatura</button></form>
<p class="muted small">Também dá para cancelar a assinatura direto na sua conta do Mercado Pago.</p>` : '<p class="muted">Nenhuma assinatura ativa.</p>'}
<h2>Cobranças</h2>${pays.length ? `<table class="log"><tr><th>Quando</th><th>Plano</th><th>Valor</th><th>Situação</th><th></th></tr>${pays.map(b => `<tr><td>${esc(date(b.paid_at || b.created_at))}</td><td>${title(b.plan)}</td><td>${brl(b.cents)}</td><td>${esc(STATUS[b.status] || b.status)}</td>
<td>${b.status === 'pending' || b.status === 'overdue' ? `<a href="/pagamentos/p/${esc(b.id)}">Pagar</a>` : ''}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma cobrança ainda.</p>'}
${NF}</section>`});
}

// Injected at the top of the dashboard.
export function bannerHtml(b, csrf) {
  if (!b) return '';
  if (b.kind === 'pay') return `<div class="billband pay" role="status"><span>${esc(b.text)}</span><a class="btn sm" href="${esc(b.url)}">Pagar</a></div>`;
  return `<div class="billband cafe" role="status"><span>${esc(b.text)}</span><a class="btn sm ghost" href="/cafe">Ver o Pix</a>
<form method="post" action="/painel/cafezinho/dispensar">${csrfField(csrf)}<button class="link small" aria-label="Dispensar">Dispensar</button></form></div>`;
}

// Injected below "Onde receber avisos" on the security page.
export function cafePrefCard(csrf, off) {
  return `<section class="card" id="cafezinho"><h2>Cafezinho da Drippy</h2><p class="muted small">Uma vez por ano, num dia qualquer, a Drippy manda um recadinho pedindo um cafezinho de qualquer valor.</p>
<form method="post" action="/painel/cafezinho/preferencia" class="form">${csrfField(csrf)}<label class="check"><input type="checkbox" name="nao" value="1"${off ? ' checked' : ''}><span>Não quero receber o cafezinho</span></label>
<button class="btn sm ghost">Salvar</button></form></section>`;
}
