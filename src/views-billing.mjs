// Pages of the automatic billing (Asaas): name and CPF form, the Pix QR page, "Meus pagamentos", and the dashboard banners.
import {layout, esc, csrfField, copy, date} from './views.mjs';
import {PLANS, brl} from './plans.mjs';

const title = plan => plan === 'infinito' ? 'Licença Infinito' : 'Pro ' + esc(PLANS[plan]?.name || plan);
const AUTO = {mensal: 'todo mês', semestral: 'a cada 6 meses', anual: 'todo ano'};
const STATUS = {pending: 'aguardando o Pix', paid: 'pago', overdue: 'vencido', canceled: 'cancelado', erro: 'pago, mas vamos devolver'};
const SUB = {pending: 'esperando o primeiro Pix', active: 'ativa', overdue: 'Pix atrasado', canceled: 'cancelada'};

export function dataPage({user, csrf, plan, name = '', cpf = '', error, field}) {
  const p = PLANS[plan];
  return layout({title: 'Dados para a nota fiscal', user: {...user, csrf}, body: `<section class="card narrow billing-form"><h1>${title(plan)}</h1>
<p class="price">${brl(p.price)}${AUTO[plan] ? ` <small class="muted">${AUTO[plan]}</small>` : ''}</p>
<p>A nota fiscal precisa do seu nome completo e CPF. Eles vão só para a nota e para a cobrança no Asaas, o banco que processa o Pix, e ficam guardados criptografados.</p>
${error ? `<p class="alert">${esc(error)}</p>` : ''}
<form method="post" action="/pagamentos/${esc(plan)}/dados" class="form">${csrfField(csrf)}
<label>Nome completo<input name="nome" autocomplete="name" required minlength="3" maxlength="100" value="${esc(name)}"${field === 'nome' ? ' autofocus' : ''}></label>
<label>CPF<input name="cpf" inputmode="numeric" autocomplete="off" required maxlength="14" placeholder="000.000.000-00" value="${esc(cpf)}"${field === 'cpf' ? ' autofocus' : ''}></label>
<button class="btn">Gerar o Pix</button></form>
${AUTO[plan] ? `<p class="muted small">Com o <b>Pix Automático</b>, o banco paga sozinho ${AUTO[plan]} depois que você autorizar no app dele. Dá para cancelar quando quiser, aqui em <a href="/pagamentos">Meus pagamentos</a> ou no app do banco.</p>` : '<p class="muted small">Pagamento único, sem renovação automática.</p>'}
<p class="muted small">Desistiu? Até 7 dias depois do pagamento devolvemos tudo: peça no <a href="/suporte">Suporte</a>. Detalhes na <a href="/privacidade#pagamentos">Privacidade</a>.</p></section>`});
}

export function payPage({user, csrf, b, sub}) {
  const pending = b.status === 'pending' || b.status === 'overdue';
  return layout({title: 'Pagamento', user: {...user, csrf}, body: `<section class="card narrow cafe-page order" data-wait-src="/pagamentos/estado/${esc(b.id)}" data-wait-for="${esc(b.status)}">
<h1>${title(b.plan)}</h1><p class="price">${brl(b.cents)}</p><p class="muted">${esc(STATUS[b.status] || b.status)}</p>
${pending && b.qr_payload ? `<ol class="paysteps"><li>Abra o app do seu banco → Pix → <b>Ler QR code</b> (ou Pix copia e cola). O valor já vem preenchido.</li>
${sub?.mode === 'pix_auto' ? `<li>O banco vai pedir para <b>autorizar o Pix Automático</b>: assim as próximas cobranças (${AUTO[b.plan] || ''}) caem sozinhas.</li>` : ''}
<li>Pronto! Esta página atualiza sozinha quando o Pix cair.</li></ol>
${b.qr_image ? `<div class="qr"><img src="data:image/png;base64,${esc(b.qr_image)}" alt="QR code Pix de ${brl(b.cents)}" width="220" height="220"></div>` : ''}${copy(b.qr_payload, 'copiar')}
<p class="muted small waitnote">Esperando o Pix… 💛</p>` : ''}
${pending && !b.qr_payload ? '<p>Esta cobrança vai ser debitada pelo Pix Automático. Se o banco não pagar, você recebe um lembrete com o caminho para pagar.</p>' : ''}
${b.status === 'paid' ? `<p class="alert ok">Pix recebido em ${esc(date(b.paid_at))}. Seu plano está liberado! Obrigada por apoiar o Kukylink 🧡</p>
${b.nfse_url ? `<p><a class="btn ghost" href="${esc(b.nfse_url)}" rel="noopener noreferrer" target="_blank">Ver nota fiscal</a></p>` : '<p class="muted small">A nota fiscal chega por aqui (e em Meus pagamentos) assim que a prefeitura emitir.</p>'}
<a class="btn" href="/painel">Ir para o painel</a>` : ''}
${b.status === 'erro' ? '<p class="alert">Seu Pix chegou, mas não deu para liberar esse plano (por exemplo, as licenças acabaram). A equipe já foi avisada e vai devolver o valor inteiro pelo Asaas.</p>' : ''}
${b.status === 'canceled' ? '<p>Esta cobrança foi cancelada. Para assinar de novo, escolha um plano.</p><a class="btn" href="/planos">Ver planos</a>' : ''}
<p class="muted small"><a href="/pagamentos">Meus pagamentos</a></p></section>`});
}

export function myBillingPage({user, csrf, sub, pays, customer, msg}) {
  return layout({title: 'Meus pagamentos', user: {...user, csrf}, body: `<section class="card narrow"><h1>Meus pagamentos</h1>
${msg ? `<p class="flash">${esc(msg)}</p>` : ''}
${sub ? `<h2>Assinatura</h2><p>${title(sub.plan)} · <b>${esc(SUB[sub.status] || sub.status)}</b>${sub.mode === 'pix_auto' ? ' · Pix Automático' : ' · um Pix por período'}</p>
<form method="post" action="/pagamentos/assinatura/cancelar" data-confirm-title="Cancelar a assinatura?" data-confirm="As próximas cobranças param. Você continua com o Pro até o fim do período que já pagou." data-confirm-ok="Cancelar assinatura">${csrfField(csrf)}<button class="btn sm ghost">Cancelar assinatura</button></form>
${sub.mode === 'pix_auto' ? '<p class="muted small">Também dá para cancelar o Pix Automático no app do seu banco, na área de Pix Automático.</p>' : ''}` : '<p class="muted">Nenhuma assinatura ativa.</p>'}
<h2>Cobranças</h2>${pays.length ? `<table class="log"><tr><th>Quando</th><th>Plano</th><th>Valor</th><th>Situação</th><th></th></tr>${pays.map(b => `<tr><td>${esc(date(b.paid_at || b.created_at))}</td><td>${title(b.plan)}</td><td>${brl(b.cents)}</td><td>${esc(STATUS[b.status] || b.status)}</td>
<td>${b.nfse_url ? `<a href="${esc(b.nfse_url)}" rel="noopener noreferrer" target="_blank">Nota fiscal</a>` : b.status === 'pending' || b.status === 'overdue' ? `<a href="/pagamentos/p/${esc(b.id)}">Pagar</a>` : ''}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma cobrança ainda.</p>'}
${customer ? `<p class="muted small">Dados da nota: ${esc(customer.name)}, CPF ${esc(customer.cpf)}.</p>` : ''}</section>`});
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
