// Privacy screens: connected devices, cookies (banner and page), accepting the terms, and "Seus dados".
import {layout, esc, csrfField, date, help} from './views.mjs';

const ago = t => {
  if (!t) return 'nunca';
  const m = Math.round((Date.now() - t) / 60e3);
  return m < 2 ? 'agora' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} dia(s)`;
};
const ICON = {
  phone: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.5 18.5h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  desk: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="2.5" y="4" width="19" height="12.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 20h8M12 16.5V20" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  pin: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.3" fill="currentColor"/></svg>'
};

// Every browser or phone signed in to the account, with where it was last seen and a button to remove it.
export function devicesCard({csrf, sessions}) {
  const others = sessions.filter(s => !s.current).length;
  const row = s => `<li class="sess${s.current ? ' cur' : ''}"><span class="sico">${s.mobile ? ICON.phone : ICON.desk}</span><div class="sinfo">
<span class="sname"><b>${esc(s.device)}</b>${s.current ? '<span class="badge ok">este aparelho</span>' : ''}</span>
<small>${ICON.pin} ${s.place ? esc(s.place) : 'local desconhecido'}${s.ip ? ` · IP ${esc(s.ip)}` : ''}</small>
<small>Entrou ${esc(date(s.created_at))} · ativo ${esc(ago(s.last_seen || s.created_at))}</small></div>
${s.current ? '' : `<form method="post" action="/painel/seguranca/sessoes/${s.id}/encerrar" data-confirm-title="Remover este aparelho?" data-confirm="${esc(s.device)}${s.place ? ' em ' + esc(s.place) : ''} vai sair da sua conta na hora. Se você não reconhece este aparelho, troque também a sua senha." data-confirm-ok="Remover">${csrfField(csrf)}<button class="btn sm ghost">Remover</button></form>`}</li>`;
  return `<section class="card" id="sessoes"><h2>Aparelhos conectados ${help('Aparelhos conectados', '<p>Cada navegador ou celular em que alguém entrou na sua conta. A cidade é aproximada: vem do endereço de internet (IP) e pode mostrar a cidade da sua operadora. Se aparecer um que você não reconhece, toque em <b>Remover</b> e troque a senha.</p>', 'entrar')}</h2>
<ul class="sesslist">${sessions.map(row).join('')}</ul>
${others > 1 ? `<form method="post" action="/painel/seguranca/sessoes" data-confirm-title="Tirar todos os outros aparelhos?" data-confirm="Os outros ${others} aparelhos saem da sua conta na hora. Este aqui continua conectado." data-confirm-ok="Remover todos">${csrfField(csrf)}<button class="btn sm ghost">Remover todos os outros</button></form>` : ''}
<p class="muted small">Os computadores com o app do Kukylink ficam no <a href="/painel">Painel</a>. Para trocar a senha, use <a href="/painel">Painel → Conta e senha</a>.</p></section>`;
}

// Cookie notice, on every page until the person chooses. Only necessary cookies exist; refusing keeps the site cookie free.
export function cookieBar(user) {
  return `<div class="cookiebar" id="cookiebar" hidden role="dialog" aria-label="Cookies"><p><b>Cookies e seus dados.</b> Usamos só os cookies necessários para você entrar na conta e mantê-la segura. Nenhum de rastreio, propaganda ou estatística. <a href="/cookies">Ver exatamente o que usamos</a></p>
<div class="cbtns">${user ? `<form method="post" action="/cookies/apagar" data-cookie-refuse data-confirm-title="Recusar os cookies?" data-confirm="Sem o cookie de login você sai da sua conta agora, neste navegador. Dá para mudar de ideia depois em Cookies, no rodapé." data-confirm-ok="Recusar e sair">${csrfField(user.csrf)}<button class="btn sm ghost">Recusar</button></form>`
    : '<button type="button" class="btn sm ghost" data-cookies="no">Recusar</button>'}<button type="button" class="btn sm" data-cookies="ok">Aceitar</button></div></div>`;
}

const COOKIES = [
  ['__Host-drippy', 'Login', 'Mantém você dentro da sua conta enquanto navega. Sem ele, não dá para entrar.', '30 dias, ou até você sair'],
  ['__Host-kl-mfa', 'Verificação em 2 etapas', 'Lembra por 10 minutos que você já digitou a senha, enquanto pede o código.', '10 minutos'],
  ['__Host-kl-oauth', 'Entrar com Google ou Discord', 'Confere que a volta do Google ou do Discord é da mesma pessoa que clicou (proteção contra golpe).', '10 minutos'],
  ['__Host-kl-code', 'Entrar só com código', 'Guarda o pedido de código enquanto você digita o código recebido.', '10 minutos']
];

export function cookiesPage({user, msg}) {
  return layout({title: 'Cookies', user, body: `<section class="card narrow prose"><h1>Cookies</h1>
${msg ? `<p class="alert ok">${esc(msg)}</p>` : ''}
<p>Cookie é um pequeno arquivo que o site guarda no seu navegador. O Kukylink usa <b>só os necessários</b> para a conta funcionar com segurança. <b>Não usamos</b> cookies de propaganda, de rastreio, de estatística (como Google Analytics), pixel de redes sociais, nem fontes ou scripts de outras empresas.</p>
<p>Sua escolha agora: <b id="cookie-choice">ainda não escolheu</b></p>
<div class="actions"><button type="button" class="btn" data-cookies="ok">Aceitar os cookies necessários</button>
${user ? `<form method="post" action="/cookies/apagar" class="inline" data-cookie-refuse data-confirm-title="Recusar os cookies?" data-confirm="Sem o cookie de login você sai da sua conta agora, neste navegador." data-confirm-ok="Recusar e sair">${csrfField(user.csrf)}<button class="btn ghost">Recusar</button></form>` : '<button type="button" class="btn ghost" data-cookies="no">Recusar</button>'}</div>
<p class="muted small">Se recusar, você continua podendo ler todo o site. Só não dá para entrar na conta, porque o login precisa de um cookie; ao tentar entrar, perguntamos de novo.</p>
<h2>Todos os cookies que usamos</h2>
<div class="tablewrap"><table class="log"><tr><th>Nome</th><th>Para que serve</th><th>Quanto tempo</th></tr>
${COOKIES.map(([n, k, w, t]) => `<tr><td><code>${n}</code><br><small>${k}</small></td><td>${w}</td><td>${t}</td></tr>`).join('')}
<tr><td><code>kl-cookies</code><br><small>Sua escolha</small></td><td>Guarda no seu navegador (armazenamento local, não é enviado para nós) se você aceitou ou recusou, para não perguntar toda hora.</td><td>Até você apagar</td></tr></table></div>
<p class="muted small">Todos são <b>HttpOnly</b> (scripts da página não conseguem ler), só viajam por HTTPS e só funcionam neste site. Os cookies de login e de 2 etapas só aparecem depois que você tenta entrar.</p>
<h2>Apagar tudo deste navegador</h2>
<p>Apaga todos os cookies e dados que o Kukylink guardou neste navegador e tira você da conta aqui. Sua conta continua existindo. Para apagar a conta e os dados no servidor, use <a href="/painel/dados">Seus dados</a>.</p>
<form method="post" action="/cookies/apagar" data-confirm-title="Apagar os cookies deste site?" data-confirm="Todos os cookies e dados do Kukylink neste navegador serão apagados${user ? ' e você sai da conta aqui' : ''}." data-confirm-ok="Apagar">${user ? csrfField(user.csrf) : ''}<input type="hidden" name="tudo" value="1"><button class="btn danger">Apagar cookies e dados deste navegador</button></form>
<p class="muted small">Também dá para apagar pelo próprio navegador, nas configurações de privacidade. Detalhes sobre os seus dados na <a href="/privacidade">Política de privacidade</a>.</p></section>`});
}

// Accept the terms (new rule, or the text changed). Short summary first; the full text is one tap away.
export function termsAcceptPage({user, csrf, next = '/painel', error}) {
  return layout({title: 'Termos de uso', user: {...user, csrf}, body: `<section class="card narrow prose"><h1>Antes de continuar</h1>
<p>Atualizamos os <a href="/termos" target="_blank">Termos de uso</a> e a <a href="/privacidade" target="_blank">Política de privacidade</a>. O resumo:</p>
<ul class="sumlist">
<li><b>O que o Kukylink faz:</b> deixa a IA que você escolher mexer só nas pastas que você liberar no seu computador.</li>
<li><b>Só para maiores de 18 anos.</b></li>
<li><b>O que guardamos:</b> sua conta, seus computadores, os aparelhos conectados (com cidade aproximada pelo IP) e um registro das ações (sem o conteúdo dos arquivos).</li>
<li><b>O que não fazemos:</b> não vendemos dados, não mostramos propaganda, não usamos seus dados para treinar IA e não usamos cookies de rastreio.</li>
<li><b>Cópias de segurança:</b> uma por dia, criptografada, guardada por 30 dias. Depois disso é destruída de vez e não dá para recuperar.</li>
<li><b>Você manda:</b> pode ver, baixar e apagar seus dados e a conta quando quiser, em <b>Seus dados</b>.</li></ul>
${error ? `<p class="alert">${esc(error)}</p>` : ''}
<form method="post" action="/termos/aceitar" class="form">${csrfField(csrf)}<input type="hidden" name="voltar" value="${esc(next)}">
<label class="check"><input type="checkbox" name="termos" value="1" required><span>Li e aceito os <a href="/termos" target="_blank">Termos de uso</a> e a <a href="/privacidade" target="_blank">Política de privacidade</a>.</span></label>
<button class="btn">Aceitar e continuar</button></form>
<p class="muted small">Não quer aceitar? Você pode <a href="/painel/dados/baixar">baixar seus dados</a> e <a href="/painel/dados#apagar">apagar a sua conta</a>.</p></section>`});
}

const n = (v, one, many) => `${v} ${v === 1 ? one : many}`;
// Everything the account has on the server, in plain words, with the controls next to it.
export function dataPage({user, csrf, d, flash}) {
  const L = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
  return layout({title: 'Seus dados', user: {...user, csrf}, body: `<section class="card"><h1>Seus dados</h1>
${flash ? `<p class="alert ok">${esc(flash)}</p>` : ''}
<p>Aqui está <b>tudo</b> o que o Kukylink guarda sobre você, o que fazemos com isso e como apagar. Sem letras miúdas.</p></section>
<section class="card"><h2>O que guardamos agora</h2><div class="tablewrap"><table class="log kv">
${L('Conta', `${esc(d.name)} · ${esc(d.email)} · criada em ${esc(date(d.created_at))}`)}
${L('Senha', d.has_password ? 'Guardada só embaralhada (hash scrypt). Nem nós conseguimos ver.' : 'Você entra sem senha (Google, Discord ou código).')}
${L('Idade', d.adult_at ? `Confirmou 18 anos ou mais em ${esc(date(d.adult_at))}. A data de nascimento <b>não</b> fica guardada.` : 'Ainda não confirmada.')}
${L('Termos', d.terms_at ? `Aceitos em ${esc(date(d.terms_at))}` : 'Ainda não aceitos')}
${L('Formas de entrar', d.ids.length ? d.ids.map(esc).join(', ') : 'Só e-mail')}
${L('Contato de segurança', [d.recovery ? 'e-mail de recuperação' : '', d.phone ? 'telefone (WhatsApp)' : '', d.totp ? 'app autenticador' : ''].filter(Boolean).join(', ') || 'Nenhum')}
${L('Aparelhos conectados', `${n(d.sessions, 'navegador ou celular', 'navegadores ou celulares')}, com cidade aproximada e IP. <a href="/painel/seguranca#sessoes">Ver e remover</a>`)}
${L('Computadores', `${n(d.devices, 'computador', 'computadores')} (nome, sistema, versão do app, último IP e horário online). <a href="/painel">Ver</a>`)}
${L('IAs conectadas e chaves', `${n(d.conns, 'conexão', 'conexões')} e ${n(d.tokens, 'chave', 'chaves')} (o segredo fica só embaralhado)`)}
${L('Registro de atividade', `${n(d.audit, 'ação', 'ações')} dos últimos 30 dias: quando, qual computador, o tipo de ação e se deu certo. <b>Sem</b> nomes de arquivos, conteúdo ou comandos.`)}
${L('Uso de rede', `${n(d.trafficDays, 'dia', 'dias')} com contagem de pedidos e dados, para aplicar limites. Nunca o conteúdo.`)}
${L('Mensagens ao suporte', n(d.support, 'mensagem', 'mensagens'))}
${L('Cópias de segurança', `Seus dados também estão nas cópias diárias dos últimos ${d.keep} dias${d.backups ? ` (${n(d.backups, 'cópia', 'cópias')} agora)` : ''}.`)}
</table></div></section>
<section class="card prose"><h2>O que fazemos com eles</h2><ul class="sumlist">
<li><b>Só fazer o serviço funcionar:</b> entrar na conta, levar o pedido da IA ao computador certo, mostrar sua atividade, mandar códigos e avisos de segurança e evitar abuso.</li>
<li><b>Localização aproximada:</b> a cidade vem do IP, consultada numa base que fica no nosso próprio servidor. O IP não é mandado para nenhuma outra empresa.</li>
<li><b>Nunca:</b> vender dados, mostrar propaganda, treinar IA com seus dados ou guardar o conteúdo dos seus arquivos e conversas.</li>
<li><b>Quem mais recebe algo:</b> a IA que você conectou (recebe o que ela pedir para ler), a Hostinger (onde fica o servidor), e os serviços que entregam códigos e avisos (e-mail, WhatsApp, Discord) só quando você os usa. Google e Discord só se você entrar com eles.</li>
<li><b>Cookies:</b> só os necessários. <a href="/cookies">Ver a lista</a>.</li></ul></section>
<section class="card prose" id="backup"><h2>Cópias de segurança (backup)</h2>
<p>Uma vez por dia fazemos uma cópia do banco de dados, para não perder contas se algo der errado no servidor. Cada cópia é <b>criptografada com uma chave própria</b> e fica guardada por <b>${d.keep} dias</b>.</p>
<p>No dia ${d.keep + 1}, a chave daquela cópia é destruída e o arquivo é sobrescrito com dados aleatórios e apagado. <b>Sem a chave, ninguém consegue abrir, nem nós.</b> Não existe outra cópia.</p>
<p>Quando você apaga a conta, ela some <b>na hora</b> do sistema. Nas cópias antigas ela some sozinha em até ${d.keep} dias, e essas cópias só seriam usadas para consertar o servidor, nunca para trazer de volta uma conta apagada.</p></section>
<section class="card"><h2>Seus controles</h2><div class="ctrlgrid">
<a class="btn ghost" href="/painel/dados/baixar" download>Baixar todos os meus dados</a>
<form method="post" action="/painel/atividade/apagar" data-confirm-title="Apagar o histórico?" data-confirm="O registro de atividade da conta é apagado agora e não volta." data-confirm-ok="Apagar">${csrfField(csrf)}<button class="btn ghost">Apagar meu histórico</button></form>
<a class="btn ghost" href="/painel/seguranca#sessoes">Remover aparelhos</a>
<a class="btn ghost" href="/cookies">Cookies deste navegador</a></div>
<p class="muted small">O arquivo baixado é um JSON com tudo da tabela acima (sem senhas e segredos), para guardar ou levar para outro serviço.</p></section>
<section class="card danger-zone" id="apagar"><h2>Apagar minha conta e todos os dados</h2>
<p>Apaga <b>na hora e para sempre</b>: conta, computadores, aparelhos conectados, IAs conectadas, chaves, histórico, avisos e dados de uso. Nas cópias de segurança, some em até ${d.keep} dias. Seus arquivos continuam nos seus computadores.</p>
<form method="post" action="/painel/conta/apagar" class="form" data-confirm-title="Apagar a conta para sempre?" data-confirm="Não dá para desfazer. Você perde o acesso de todas as IAs e computadores ligados a esta conta." data-confirm-ok="Apagar para sempre">${csrfField(csrf)}<input type="hidden" name="voltar" value="/painel/dados">
${d.has_password ? '<label>Sua senha<input name="senha" type="password" required autocomplete="current-password"></label>' : '<label>Digite APAGAR para confirmar<input name="confirmar" required autocomplete="off"></label>'}
<button class="btn danger">Apagar minha conta</button></form></section>`});
}
