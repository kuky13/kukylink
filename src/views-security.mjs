// Screens for two-step login, account recovery and the Security page.
import {layout, esc, csrfField, copy, date, adminTabs, LOGO, help} from './views.mjs';

const MSG = {
  'codigo-enviado': ['ok', 'Código enviado. Ele vale 10 minutos.'],
  'codigo-app-incorreto': ['err', 'O código do app não confere. Confira se a hora do celular está automática e digite o código atual.'],
  'senha-ou-codigo-incorreto': ['err', 'Senha ou código incorretos.'], 'senha-incorreta': ['err', 'Senha incorreta.'],
  '2fa-ativada': ['ok', 'Verificação em 2 etapas ativada.'], '2fa-desativada': ['ok', 'Verificação em 2 etapas desligada.'],
  'codigos-novos': ['ok', 'Novos códigos de recuperação gerados. Os antigos não funcionam mais.'],
  'email-confirmado': ['ok', 'E-mail confirmado.'], 'recuperacao-confirmada': ['ok', 'E-mail de recuperação confirmado.'],
  'telefone-confirmado': ['ok', 'Telefone confirmado.'], 'removido': ['ok', 'Removido.'], 'sessoes-encerradas': ['ok', 'As outras sessões foram encerradas.'],
  'email-invalido': ['err', 'Informe um e-mail válido e diferente do principal.'], 'telefone-invalido': ['err', 'Telefone inválido. Use DDD + número, ex.: (11) 91234-5678.'],
  'telefone-salvo-sem-whatsapp': ['ok', 'Telefone salvo. A confirmação pelo WhatsApp fica disponível assim que o envio for ligado no servidor.'],
  'muitos-envios': ['err', 'Muitos envios. Espere um pouco antes de pedir outro código.'], 'muitas-tentativas': ['err', 'Muitas tentativas. Espere um pouco.'],
  'recuperado': ['ok', 'Acesso recuperado. A verificação em 2 etapas foi desligada: ative de novo abaixo.'],
  'poucos-codigos': ['err', 'Restam poucos códigos de recuperação. Gere novos abaixo.'],
  'codigo-incorreto': ['err', 'Código incorreto ou expirado.'], 'canal-invalido': ['err', 'Escolha uma das opções.'],
  'salvo': ['ok', 'Configuração salva.'], 'ultimo-metodo': ['err', 'Esse é o único jeito de entrar na sua conta. Ligue outro (ou crie uma senha) antes de desligar.'],
  'google-ligado': ['ok', 'Google ligado. Agora você pode entrar com ele.'], 'discord-ligado': ['ok', 'Discord ligado. Agora você pode entrar com ele e receber códigos e avisos por lá.'],
  'google-desligado': ['ok', 'Google desligado da sua conta.'], 'discord-desligado': ['ok', 'Discord desligado da sua conta.'],
  'avisos-salvos': ['ok', 'Pronto. Os avisos vão chegar nos canais marcados.'], 'avisos-minimo': ['err', 'Pelo menos um canal precisa ficar ligado, então deixamos o e-mail.'],
  'senha-nova': ['ok', 'Senha nova salva. As outras sessões foram encerradas.'],
  'aviso-teste': ['ok', 'Aviso de teste enviado para os canais marcados.'], 'whatsapp-desconectado': ['ok', 'WhatsApp desconectado.'], 'novo': ['ok', 'Conta criada! Antes de tudo, proteja sua conta: ative a verificação em 2 etapas e cadastre um contato de recuperação.'], 'teste-enviado': ['ok', 'Mensagem de teste enviada.'],
};
const flash = m => { if (!m) return ''; const [k, t] = MSG[m] || ['err', m]; return `<p class="${k === 'ok' ? 'flash' : 'alert'}">${esc(t)}</p>`; };
const codeInput = (name = 'codigo', ph = '123 456') => `<input name="${name}" inputmode="numeric" autocomplete="one-time-code" placeholder="${ph}" maxlength="12" required class="codeinput">`;

export function mfaPage({error, dead}) {
  return layout({title: 'Verificação em 2 etapas', body: `<section class="card narrow"><h1>Verificação em 2 etapas</h1>
${error ? `<p class="alert">${esc(error)}</p>` : ''}
${dead ? '<a class="btn" href="/entrar">Voltar</a>' : `<p>Abra o app autenticador (Authy, Google Authenticator, Microsoft Authenticator…) e digite o código de 6 dígitos do <b>Kukylink</b>.</p>
<form method="post" action="/entrar/verificar" class="form"><label>Código<input name="codigo" inputmode="numeric" autocomplete="one-time-code" placeholder="123 456" maxlength="14" required autofocus class="codeinput"></label>
<button class="btn">Entrar</button></form>
<p class="muted">Sem o celular? Digite um dos seus <b>códigos de recuperação</b> (formato ABCDE-12345) no mesmo campo.<br>
Perdeu tudo? <a href="/entrar/recuperar">Recuperar acesso por e-mail ou WhatsApp</a>.</p>`}</section>`});
}

export function recoverPage({channels, both, sent, msg}) {
  return layout({title: 'Recuperar acesso', body: `<section class="card narrow"><h1>Recuperar acesso</h1>${flash(msg)}
${channels.length ? `<p>Vamos enviar códigos para os contatos confirmados da sua conta.${both ? ' Como você tem <b>telefone e e-mail</b> confirmados, os <b>dois</b> códigos são necessários.' : ''} Depois disso a verificação em 2 etapas é desligada e você pode ativar de novo.</p>
<div class="stack-list">${channels.map(c => `<form method="post" action="/entrar/recuperar/enviar" class="row"><input type="hidden" name="canal" value="${esc(c.id)}"><input type="hidden" name="enviado" value="${esc(sent.join(','))}">
<span class="grow"><b>${esc(c.label)}</b><br><span class="muted">${esc(c.masked)}</span></span><button class="btn sm ${sent.includes(c.id) ? 'ghost' : ''}">${sent.includes(c.id) ? 'Reenviar' : 'Enviar código'}</button></form>`).join('')}</div>
${sent.length ? `<form method="post" action="/entrar/recuperar/confirmar" class="form mt">${[...new Map(channels.filter(c => sent.includes(c.id)).map(c => [c.kind === 'phone' ? 'phone' : c.id, c])).entries()].map(([k, c]) => `<label>Código recebido ${c.kind === 'phone' ? 'no WhatsApp' : 'por ' + esc(c.label.toLowerCase())}${codeInput('codigo_' + k)}</label>`).join('')}
<button class="btn">Recuperar acesso</button></form>` : ''}`
  : `<p>Sua conta não tem e-mail ou telefone confirmados para recuperação, e você não tem o app autenticador nem códigos de recuperação.</p><p>Fale com o <a href="/suporte">suporte</a> pelo mesmo e-mail da conta: vamos confirmar sua identidade antes de liberar o acesso.</p>`}
<p class="muted"><a href="/entrar/verificar">Voltar e digitar um código do app</a></p></section>`});
}

// Login with only a code: sent by e-mail, WhatsApp or Discord, or from the authenticator app.
export function codeLoginPage({whatsapp, discord, email, next = '/painel', contato = '', sent, step, error}) {
  const chans = [email && ['email', 'e-mail'], whatsapp && ['whatsapp', 'WhatsApp'], discord && ['discord', 'Discord']].filter(Boolean);
  const hint = ['E-mail', whatsapp && 'número do WhatsApp', discord && 'usuário do Discord'].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' ou $1');
  return layout({title: 'Entrar com código', body: `<section class="card narrow"><h1>Entrar com código</h1>${error ? `<p class="alert">${esc(error)}</p>` : ''}
${step ? `${sent ? `<p class="flash">${LOGO[{'e-mail': 'email', WhatsApp: 'whatsapp', Discord: 'discord'}[sent]] || ''} Se esse contato estiver ligado a uma conta, mandamos um código de 6 dígitos ${sent === 'e-mail' ? 'por' : 'no'} <b>${esc(sent)}</b>. Ele vale 10 minutos.</p>` : ''}
<form method="post" action="/entrar/codigo/confirmar" class="form"><label>${sent ? 'Código recebido' : 'Código'}${codeInput('codigo', '123 456')}</label><button class="btn">Entrar</button></form>
<p class="muted">${sent ? 'Também vale' : 'Digite'} o <b>código do app autenticador</b> (se você ativou a verificação em 2 etapas) ou um <b>código de recuperação</b> (formato ABCDE-12345).</p>
<p class="muted"><a href="/entrar/codigo?voltar=${encodeURIComponent(next)}">Não chegou? Pedir de novo</a></p>`
  : `<p>Sem senha. Mandamos um código ${chans.length ? 'para o seu ' + chans.map(([k, n]) => `${LOGO[k]} <b>${n}</b>`).join(', ').replace(/, ([^,]*)$/, ' ou $1') : ''}${chans.length ? ', ou você' : 'Você'} usa o código do ${LOGO.app} <b>app autenticador</b>.</p>
<form method="post" action="/entrar/codigo" class="form"><input type="hidden" name="voltar" value="${esc(next)}">
<label>${esc(hint)}<input name="contato" required autocomplete="username" value="${esc(contato)}" placeholder="voce@email.com${whatsapp ? ' ou (11) 91234-5678' : ''}" autofocus></label>
<button class="btn">Continuar</button></form>
<p class="muted small">O WhatsApp e o Discord funcionam depois de confirmados na página Segurança da conta. O app autenticador funciona para quem ativou a verificação em 2 etapas.</p>`}
<p class="muted"><a href="/entrar">Voltar para o login</a></p></section>`});
}

// Right after a code login, a new password can be set without the old one.
export function newPasswordPage({user, csrf, error}) {
  return layout({title: 'Nova senha', user: {...user, csrf}, body: `<section class="card narrow"><h1>Criar nova senha</h1>${error ? `<p class="alert">${esc(error)}</p>` : ''}
<p>Você entrou com um código, então não precisa da senha antiga.</p>
<form method="post" action="/painel/nova-senha" class="form">${csrfField(csrf)}<label>Nova senha<input name="nova" type="password" minlength="10" required autocomplete="new-password" autofocus><small>Mínimo de 10 caracteres.</small></label>
<button class="btn">Salvar nova senha</button></form><p class="muted"><a href="/painel">Agora não</a></p></section>`});
}

export function forgotPage({sent, error} = {}) {
  return layout({title: 'Esqueci minha senha', body: `<section class="card narrow"><h1>Esqueci minha senha</h1>
${error ? `<p class="alert">${esc(error)}</p>` : ''}${sent ? '<p class="flash">Se existir uma conta com esse e-mail, enviamos um link para criar uma nova senha (vale 30 minutos). Confira também o spam e o e-mail de recuperação.</p>' : ''}
<p>O jeito mais rápido: <b>entre com um código</b> (e-mail, WhatsApp, Discord ou app autenticador) e crie uma senha nova na hora.</p>
<a class="btn" href="/entrar/codigo?voltar=%2Fpainel%2Fnova-senha">Entrar com código e criar senha nova</a>
<p class="or"><span>ou receba um link por e-mail</span></p>
<form method="post" action="/esqueci-senha" class="form"><label>E-mail da conta<input name="email" type="email" required autocomplete="email" autofocus></label><button class="btn">Enviar link</button></form>
<p class="muted"><a href="/entrar">Voltar para o login</a></p></section>`});
}

export function resetPage({token, mfa, error} = {}) {
  return layout({title: 'Nova senha', body: `<section class="card narrow"><h1>Criar nova senha</h1>
${!token ? '<p class="alert">Esse link expirou ou já foi usado. Peça outro em <a href="/esqueci-senha">Esqueci minha senha</a>.</p>' : `${error ? `<p class="alert">${esc(error)}</p>` : ''}
<form method="post" action="/redefinir-senha" class="form"><input type="hidden" name="t" value="${esc(token)}">
<label>Nova senha<input name="senha" type="password" minlength="10" required autocomplete="new-password" autofocus><small>Mínimo de 10 caracteres.</small></label>
${mfa ? `<label>Código do app autenticador (ou de recuperação)${codeInput('codigo', '123 456')}<small>Sua conta tem verificação em 2 etapas, então o e-mail sozinho não basta.</small></label>` : ''}
<button class="btn">Salvar nova senha</button></form>`}</section>`});
}
export const resetDone = () => layout({title: 'Senha alterada', body: `<section class="card narrow"><h1>Senha alterada</h1><p>Pronto. Por segurança, todas as sessões foram encerradas.</p><a class="btn" href="/entrar">Entrar</a></section>`});

const EVENT = {login_2_etapas: 'Login com 2 etapas', login_codigo_recuperacao: 'Login com código de recuperação', '2_etapas_ativada': 'Verificação em 2 etapas ativada',
  '2_etapas_desativada': 'Verificação em 2 etapas desligada', '2_etapas_removida_por_recuperacao': '2 etapas desligada por recuperação', '2_etapas_removida_pelo_suporte': '2 etapas removida pelo suporte',
  codigos_recuperacao_gerados: 'Novos códigos de recuperação', email_confirmado: 'E-mail confirmado', email_recuperacao_definido: 'E-mail de recuperação definido',
  email_recuperacao_confirmado: 'E-mail de recuperação confirmado', telefone_definido: 'Telefone definido', telefone_confirmado: 'Telefone confirmado',
  contato_removido: 'Contato removido', outras_sessoes_encerradas: 'Outras sessões encerradas', pedido_redefinir_senha: 'Pedido de nova senha',
  senha_redefinida: 'Senha redefinida', conta_criada: 'Conta criada', conexao_autorizada: 'IA conectada', login: 'Entrou na conta',
  google_ligado: 'Google ligado', google_desligado: 'Google desligado', discord_ligado: 'Discord ligado', discord_desligado: 'Discord desligado', avisos_alterados: 'Canais de aviso alterados'};

export function securityPage({user, csrf, u, qr, secret, codes, left, others, events, emailReady, waReady, msg, sent, mask, ids = [], providers = {}, notices = []}) {
  const phoneReady = waReady, how = 'WhatsApp';
  const viaButtons = '<button class="btn sm">Enviar código pelo WhatsApp</button>';
  const pw = u.has_password ? `<label>Sua senha<input type="password" name="senha" required autocomplete="current-password"></label>` : '';
  const idOf = p => ids.find(i => i.provider === p);
  const way = (logo, name, status, action) => `<div class="contact"><div class="way">${logo}<span><b>${name}</b><br>${status}</span></div><div>${action}</div></div>`;
  const prov = (p, name) => providers[p] || idOf(p) ? way(LOGO[p], name, idOf(p) ? `<span class="muted">${esc(idOf(p).email || idOf(p).username || '')}</span> <span class="badge yes">ligado</span>` : '<span class="muted">não ligado</span>',
    idOf(p) ? `<form method="post" action="/painel/seguranca/desligar/${p}" data-confirm="Desligar o login com ${name}?">${csrfField(csrf)}<button class="btn sm ghost">Desligar</button></form>` : `<a class="btn sm" href="/entrar/${p}?ligar=1">Ligar</a>`) : '';
  const waysCard = `<section class="card" id="entrar"><h2>Formas de entrar ${help('Formas de entrar', '<p>Os jeitos de entrar na sua conta: e-mail e senha, Google, Discord ou um código no WhatsApp.</p><p>Ter mais de um é bom: se perder um, ainda entra pelo outro.</p>', 'entrar')}</h2><p class="muted">Ligue quantas quiser. Todas continuam pedindo a verificação em 2 etapas, se ela estiver ativada.</p>
${prov('google', 'Google')}${prov('discord', 'Discord')}
${way(LOGO.whatsapp, 'Código no WhatsApp', u.phone && u.phone_verified ? `<span class="muted">${esc(mask.phone(u.phone))}</span> <span class="badge yes">ligado</span>` : '<span class="muted">confirme seu número em Contatos, abaixo</span>', u.phone && u.phone_verified ? '' : '<a class="btn sm ghost" href="#contatos">Configurar</a>')}
${way(LOGO.email, 'E-mail e senha', u.has_password ? `<span class="muted">${esc(u.email)}</span> <span class="badge yes">ligado</span>` : '<span class="muted">sem senha ainda</span>', u.has_password ? '' : '<a class="btn sm ghost" href="/painel#conta">Criar senha</a>')}</section>`;
  const noticeCard = `<section class="card" id="avisos"><h2>Onde receber avisos de segurança ${help('Avisos de segurança', '<p>Quando algo importante acontece na sua conta (alguém entrou, um computador novo foi aprovado, uma senha mudou), a gente te avisa nos canais marcados aqui.</p><p>Se você receber um aviso e não foi você, troque a senha na hora.</p>', 'avisos')}</h2>
<p class="muted">Avisamos na hora quando alguém entra na sua conta, cria uma chave de acesso, conecta um computador ou uma IA, muda a senha ou a verificação em 2 etapas. Escolha um, dois ou os três.</p>
<form method="post" action="/painel/seguranca/avisos" class="form">${csrfField(csrf)}<div class="pickers">${notices.map(c => `<label class="pick${c.ready ? '' : ' off'}"><input type="checkbox" name="canal" value="${c.id}"${c.on && c.ready ? ' checked' : ''}${c.ready ? '' : ' disabled'}>${LOGO[c.id]}<span><b>${c.label}</b><br><small class="muted">${c.ready ? esc(c.id === 'email' ? c.target : c.id === 'whatsapp' ? mask.phone(c.target) : 'mensagem direta do bot') : c.id === 'whatsapp' ? 'confirme o número em Contatos' : 'ligue o Discord em Formas de entrar'}</small></span></label>`).join('')}</div>
<div class="row"><button class="btn sm">Salvar</button></div></form>
<form method="post" action="/painel/seguranca/avisos/teste">${csrfField(csrf)}<button class="link small">Mandar um aviso de teste</button></form></section>`;
  const score = [u.totp_enabled, u.email_verified, u.recovery_email_verified || u.phone_verified].filter(Boolean).length;
  const check = (ok, text) => `<li class="${ok ? 'done' : 'todo'}">${ok ? '✓' : '○'} ${text}</li>`;
  return layout({title: 'Segurança da conta', user: {...user, csrf}, body: `<h1 class="pagetitle">Segurança da conta</h1>${flash(msg)}
<section class="card"><h2>Nível de proteção: ${['baixo', 'médio', 'bom', 'excelente'][score]} ${help('Nível de proteção', '<p>Uma nota para a segurança da sua conta. Ela sobe quando você liga a verificação em 2 etapas e cadastra um jeito de recuperar a conta.</p>', 'seguranca')}</h2>
<ul class="checklist">${check(u.totp_enabled, '<a href="#2fa">Verificação em 2 etapas</a> com app autenticador')}${check(u.email_verified, '<a href="#contatos">E-mail principal confirmado</a>')}${check(u.recovery_email_verified || u.phone_verified, '<a href="#contatos">E-mail de recuperação ou telefone confirmado</a>')}</ul></section>

${codes ? `<section class="card secret" id="codigos"><h2>Seus códigos de recuperação ${help('Códigos de recuperação', '<p>São códigos de emergência. Se você perder o celular com o app autenticador, um destes códigos te deixa entrar.</p><p>Guarde num lugar seguro, como um papel na gaveta. Cada código só funciona uma vez.</p>', '2etapas')}</h2><p><b>Guarde agora</b> (imprima ou salve num gerenciador de senhas). Cada código funciona uma vez, quando você estiver sem o celular. Eles não serão mostrados de novo.</p>
<div class="rcodes">${codes.map(c => `<code>${esc(c)}</code>`).join('')}</div><div class="row">${copy(codes.join('\n'), 'copiar todos').replace(/<code>[\s\S]*?<\/code>/, '')}<button type="button" class="copy" data-download="kukylink-codigos-de-recuperacao.txt" data-text="${esc('Kukylink: códigos de recuperação (cada um funciona uma vez)\n\n' + codes.join('\n'))}">baixar arquivo</button></div></section>` : ''}

${waysCard}

<section class="card" id="2fa"><h2>Verificação em 2 etapas ${help('Verificação em 2 etapas', '<p>Além da senha, a conta pede um número de 6 dígitos que muda a cada 30 segundos num app do seu celular (Google Authenticator, por exemplo).</p><p>Assim, mesmo que alguém descubra sua senha, não consegue entrar.</p>', '2etapas')}</h2>
${u.totp_enabled ? `<p><span class="badge yes">ativada</span> O login pede a senha e o código do app autenticador. Códigos de recuperação restantes: <b>${left}</b>.</p>
<details id="codigos"><summary>Gerar novos códigos de recuperação</summary><form method="post" action="/painel/seguranca/codigos" class="form inline-form">${csrfField(csrf)}${pw}<button class="btn sm">Gerar novos</button></form></details>
<details><summary>Desligar a verificação em 2 etapas</summary><form method="post" action="/painel/seguranca/2fa/desativar" class="form inline-form" data-confirm="Desligar a verificação em 2 etapas? Sua conta fica menos protegida.">${csrfField(csrf)}${pw}<label>Código do app ou de recuperação${codeInput()}</label><button class="btn sm danger">Desligar</button></form></details>`
  : qr ? `<ol class="setup"><li>Instale um app autenticador no celular: <b>Authy</b>, Google Authenticator, Microsoft Authenticator ou 1Password.</li>
<li>No app, toque em <b>adicionar conta</b> e escaneie o QR code:<div class="qr"><img src="${qr.dataUrl}" alt="QR code para o app autenticador" width="200" height="200"></div>
Não dá para escanear? Digite esta chave no app (tipo: baseada em tempo):${copy(secret.match(/.{1,4}/g).join(' '))}</li>
<li>Digite o código de 6 dígitos que aparece no app. Ele muda a cada 30 segundos.</li></ol>
<form method="post" action="/painel/seguranca/2fa/ativar" class="row">${csrfField(csrf)}${codeInput()}<button class="btn">Ativar</button></form>
<form method="post" action="/painel/seguranca/2fa/cancelar">${csrfField(csrf)}<button class="link">Cancelar</button></form>`
  : `<p>Com a verificação em 2 etapas, além da senha, o login pede um código de 6 dígitos que muda a cada 30 segundos no seu celular. Mesmo que alguém descubra sua senha, não consegue entrar.</p>
<form method="post" action="/painel/seguranca/2fa/iniciar">${csrfField(csrf)}<button class="btn">Configurar com app autenticador</button></form>`}
</section>

<section class="card" id="contatos"><h2>Contatos de recuperação ${help('Contatos de recuperação', '<p>Um e-mail ou telefone extra para recuperar a conta se você esquecer a senha.</p>', 'entrar')}</h2>
<p class="muted">Usados para recuperar a conta se você perder a senha ou o celular, e para avisos de segurança.${emailReady ? '' : ' <b>O envio de e-mails ainda está sendo configurado.</b>'}</p>
<div class="contact"><div><b>E-mail principal</b><br>${esc(u.email)} ${u.email_verified ? '<span class="badge yes">confirmado</span>' : '<span class="badge">não confirmado</span>'}</div>
${u.email_verified ? '' : `<div><form method="post" action="/painel/seguranca/email/enviar">${csrfField(csrf)}<button class="btn sm" ${emailReady ? '' : 'disabled'}>Enviar código</button></form>
${sent === 'email' ? `<form method="post" action="/painel/seguranca/email/confirmar" class="row">${csrfField(csrf)}${codeInput()}<button class="btn sm">Confirmar</button></form>` : ''}</div>`}</div>

<div class="contact"><div><b>E-mail de recuperação</b><br>${u.recovery_email ? `${esc(u.recovery_email)} ${u.recovery_email_verified ? '<span class="badge yes">confirmado</span>' : '<span class="badge">não confirmado</span>'}` : '<span class="muted">nenhum</span>'}</div>
<div>${sent === 'recovery' && !u.recovery_email_verified ? `<form method="post" action="/painel/seguranca/recuperacao/confirmar" class="row">${csrfField(csrf)}${codeInput()}<button class="btn sm">Confirmar</button></form>` : ''}
<details><summary>${u.recovery_email ? 'Trocar' : 'Adicionar'}</summary><form method="post" action="/painel/seguranca/recuperacao" class="form inline-form">${csrfField(csrf)}<label>E-mail de recuperação<input type="email" name="email" required></label>${pw}<button class="btn sm" ${emailReady ? '' : 'disabled'}>Salvar e enviar código</button></form>
${u.recovery_email ? `<form method="post" action="/painel/seguranca/remover/recuperacao" class="form inline-form">${csrfField(csrf)}${pw}<button class="btn sm ghost">Remover</button></form>` : ''}</details></div></div>

<div class="contact"><div><b>WhatsApp</b><br>${u.phone ? `${esc(mask.phone(u.phone))} ${u.phone_verified ? '<span class="badge yes">confirmado</span>' : '<span class="badge">não confirmado</span>'}` : '<span class="muted">nenhum</span>'}
${phoneReady ? '' : '<br><small class="muted">O envio pelo WhatsApp ainda não está ligado no servidor; você já pode cadastrar o número.</small>'}</div>
<div>${sent === 'phone' && !u.phone_verified ? `<form method="post" action="/painel/seguranca/telefone/confirmar" class="row">${csrfField(csrf)}${codeInput()}<button class="btn sm">Confirmar</button></form>` : ''}
${u.phone && !u.phone_verified && phoneReady && sent !== 'phone' ? `<form method="post" action="/painel/seguranca/telefone" class="form inline-form">${csrfField(csrf)}<input type="hidden" name="telefone" value="${esc(u.phone)}">${pw}<div class="row">${viaButtons}</div></form>` : ''}
<details><summary>${u.phone ? 'Trocar' : 'Adicionar'}</summary><form method="post" action="/painel/seguranca/telefone" class="form inline-form">${csrfField(csrf)}<label>Número do WhatsApp com DDD<input type="tel" name="telefone" placeholder="(11) 91234-5678" required autocomplete="tel"></label>${pw}${phoneReady ? `<div class="row">${viaButtons}</div>` : '<button class="btn sm">Salvar</button>'}</form>
${u.phone ? `<form method="post" action="/painel/seguranca/remover/telefone" class="form inline-form">${csrfField(csrf)}${pw}<button class="btn sm ghost">Remover</button></form>` : ''}</details></div></div>
</section>

${noticeCard}

<div class="cols"><section class="card" id="sessoes"><h2>Sessões ${help('Sessões', '<p>Cada navegador ou aparelho em que você entrou na conta. Se aparecer um que você não reconhece, encerre e troque a senha.</p>', 'entrar')}</h2><p>${others ? `Sua conta está aberta em mais <b>${others}</b> navegador(es) além deste.` : 'Sua conta está aberta só neste navegador.'}</p>
${others ? `<form method="post" action="/painel/seguranca/sessoes">${csrfField(csrf)}<button class="btn sm ghost">Sair de todos os outros</button></form>` : ''}
<p class="muted">Para trocar a senha, use <a href="/painel">Painel → Conta e senha</a>.</p></section>
<section class="card"><h2>Atividade de segurança ${help('Atividade de segurança', '<p>Um diário das coisas importantes da conta: entradas, senhas trocadas, 2 etapas ligada ou desligada.</p>', 'avisos')}</h2>${events.length ? `<table class="log" id="atividade-seg">${events.map((e, i) => `<tr${i >= 5 ? ' class="more"' : ''}><td>${date(e.ts)}</td><td>${esc(EVENT[e.action] || e.action.replaceAll('_', ' '))}</td></tr>`).join('')}</table>${events.length > 5 ? `<button type="button" class="btn sm ghost showmore" data-showmore="atividade-seg" data-less="Exibir menos">Exibir mais (${events.length - 5})</button>` : ''}` : '<p class="muted">Nada ainda.</p>'}</section></div>
<p class="muted small">Quer sair do Kukylink? <a href="/painel#apagar-conta">Apagar minha conta</a> apaga tudo na hora.</p>`});
}

const WA_STATE = {open: 'conectado', qr: 'aguardando QR', pairing: 'aguardando código', connecting: 'conectando', idle: 'desconectado', logged_out: 'desconectado', offline: 'serviço parado'};
const DC_STATE = {open: 'online', connecting: 'conectando', unconfigured: 'sem token', error: 'erro', offline: 'serviço parado'};
export function channelsPage({user, csrf, c, emailReady, wa = {state: 'offline'}, dc = {state: 'offline'}, google, discordLogin, me = {}, outbox, msg}) {
  const secretField = (k, label) => `<label>${label}${c[k + '_set'] ? ' <small class="muted">(guardado criptografado; deixe vazio para manter)</small>' : ''}<input name="${k}" type="password" autocomplete="new-password"></label>`;
  const invite = c.discord_client_id ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(c.discord_client_id)}&permissions=1&scope=bot` : '';
  const BASE_URL = (process.env.DRIPPY_BASE_URL || 'https://mcp.kuky.solutions').replace(/\/$/, '');
  const social = `<div class="cols"><section class="card" id="google"><h2>${LOGO.google} Entrar com Google ${google ? '<span class="badge yes">ligado</span>' : '<span class="badge err">desligado</span>'}</h2>
<ol class="setup small"><li>Abra <b>console.cloud.google.com</b> → APIs e serviços → <b>Credenciais</b> → Criar credenciais → <b>ID do cliente OAuth</b> (tipo: Aplicativo da Web).</li>
<li>Em <b>URIs de redirecionamento autorizados</b>, cole:${copy(BASE_URL + '/entrar/google/retorno')}</li><li>Na tela de consentimento, deixe o app <b>em produção</b> e cole aqui o ID e a chave secreta:</li></ol>
<form method="post" action="/admin/canais" class="form">${csrfField(csrf)}<input type="hidden" name="secao" value="google">
<label>ID do cliente<input name="google_client_id" value="${esc(c.google_client_id)}" autocomplete="off" placeholder="123-abc.apps.googleusercontent.com"></label>${secretField('google_client_secret', 'Chave secreta do cliente')}
<button class="btn">Salvar</button></form></section>

<section class="card" id="discord"><h2>${LOGO.discord} Discord <span class="badge ${dc.state === 'open' ? 'yes' : 'err'}">bot ${esc(DC_STATE[dc.state] || dc.state)}</span> ${discordLogin ? '<span class="badge yes">login ligado</span>' : ''}</h2>
${dc.error && dc.state !== 'open' ? `<p class="alert">${esc(dc.error)}</p>` : ''}${dc.state === 'open' ? `<p>Bot online como <b>${esc(dc.tag || '')}</b>${dc.guildName ? ` no servidor <b>${esc(dc.guildName)}</b>` : ''}.</p>` : ''}
<ol class="setup small"><li>Abra <b>discord.com/developers/applications</b> → New Application (nome: Kukylink).</li>
<li>Em <b>OAuth2</b>: copie o Client ID e o Client Secret e adicione o redirect:${copy(BASE_URL + '/entrar/discord/retorno')}</li>
<li>Em <b>Bot</b>: Reset Token e copie o token.</li>
<li>Crie um servidor no Discord (por exemplo "Kukylink"), ative o modo desenvolvedor, clique com o botão direito no servidor → Copiar ID.${invite ? ` Depois <a href="${esc(invite)}" target="_blank" rel="noopener">convide o bot para o servidor</a>.` : ''}<br><small class="muted">O Discord só deixa o bot mandar mensagem para quem está num servidor em comum. Quem liga o Discord entra nesse servidor sozinho.</small></li></ol>
<form method="post" action="/admin/canais" class="form">${csrfField(csrf)}<input type="hidden" name="secao" value="discord">
<label>Client ID<input name="discord_client_id" value="${esc(c.discord_client_id)}" autocomplete="off" inputmode="numeric"></label>${secretField('discord_client_secret', 'Client Secret')}${secretField('discord_bot_token', 'Token do bot')}
<label>ID do servidor<input name="discord_guild_id" value="${esc(c.discord_guild_id)}" autocomplete="off" inputmode="numeric"></label>
<button class="btn">Salvar</button></form>
${dc.state === 'open' ? `<form method="post" action="/admin/canais/teste" class="row">${csrfField(csrf)}<input type="hidden" name="tipo" value="discord"><button class="btn sm ghost" ${me.discord_id ? '' : 'disabled'}>Enviar teste para o meu Discord</button>${me.discord_id ? '' : '<small class="muted">ligue seu Discord na página Segurança</small>'}</form>` : ''}</section></div>`;
  return layout({title: 'Canais de envio e login', user: {...user, csrf}, wide: true, body: `${adminTabs('canais')}<h1 class="pagetitle">Canais de envio e login</h1>${flash(msg)}
<div class="cols"><section class="card"><h2>E-mail (SMTP) ${emailReady ? '<span class="badge yes">ligado</span>' : '<span class="badge err">desligado</span>'}</h2>
<p class="muted">A VPS não pode enviar e-mail direto (a Hostinger bloqueia a porta 25), então o envio passa por um servidor SMTP. Opções gratuitas: <b>Gmail</b> com senha de app (smtp.gmail.com, porta 587, até 500/dia) ou <b>Brevo</b> (smtp-relay.brevo.com, 300/dia).</p>
<form method="post" action="/admin/canais" class="form">${csrfField(csrf)}
<label>Servidor<input name="smtp_host" value="${esc(c.smtp_host)}" placeholder="smtp.gmail.com"></label>
<label>Porta<input name="smtp_port" value="${esc(c.smtp_port)}" inputmode="numeric"></label>
<label>Usuário<input name="smtp_user" value="${esc(c.smtp_user)}" autocomplete="off"></label>
<label>Senha${c.smtp_pass_set ? ' <small class="muted">(guardada criptografada; deixe vazio para manter)</small>' : ''}<input name="smtp_pass" type="password" autocomplete="new-password"></label>
<label>Remetente<input name="smtp_from" value="${esc(c.smtp_from)}" placeholder="Kukylink &lt;seu@gmail.com&gt;"></label>
<button class="btn">Salvar</button></form>
<form method="post" action="/admin/canais/teste" class="row">${csrfField(csrf)}<input type="hidden" name="tipo" value="email"><button class="btn sm ghost" ${emailReady ? '' : 'disabled'}>Enviar teste para ${esc(user.email)}</button></form></section>

<section class="card" id="whatsapp"><h2>WhatsApp <span class="badge ${wa.state === 'open' ? 'yes' : 'err'}" data-wa-badge>${esc(WA_STATE[wa.state] || wa.state)}</span></h2>
${wa.error && wa.state !== 'open' ? `<p class="alert">${esc(wa.error)}</p>` : ''}
${wa.state === 'offline' ? '<p class="muted">O serviço de WhatsApp (kukylink-whatsapp) não está rodando na VPS.</p>'
  : wa.state === 'open' ? `<p>Conectado como <b>+${esc(wa.me || '')}</b>. Os códigos saem por este número.</p>
<form method="post" action="/admin/canais/teste" class="row">${csrfField(csrf)}<input type="hidden" name="tipo" value="whatsapp"><input name="telefone" placeholder="número para teste, com DDD"><button class="btn sm ghost">Enviar teste</button></form>
<form method="post" action="/admin/canais/whatsapp/desconectar" data-confirm="Desconectar o WhatsApp? Os códigos por WhatsApp param até conectar de novo.">${csrfField(csrf)}<button class="btn sm danger">Desconectar</button></form>`
  : wa.state === 'qr' && wa.qr ? `<p>No celular do número que vai enviar os códigos: <b>WhatsApp → Configurações → Dispositivos conectados → Conectar dispositivo</b> e escaneie:</p>
<div class="qr"><img src="${wa.qr}" alt="QR code do WhatsApp" width="240" height="240" data-wa-qr></div><p class="muted">O código muda a cada ~20 s; esta página atualiza sozinha.</p>`
  : wa.state === 'pairing' && wa.pairCode ? `<p>No celular: <b>WhatsApp → Dispositivos conectados → Conectar dispositivo → Conectar com número de telefone</b> e digite:</p>
<p class="paircode">${esc(wa.pairCode.replace(/^(.{4})(.{4})$/, '$1-$2'))}</p>`
  : wa.state === 'connecting' ? '<p class="muted">Conectando…</p>'
  : `<p class="muted">Use um número só para isso (um chip que você não usa no dia a dia). Ele vira um "dispositivo conectado", como o WhatsApp Web, e envia os códigos de verificação para os usuários.</p>
<form method="post" action="/admin/canais/whatsapp/conectar">${csrfField(csrf)}<button class="btn">Conectar com QR code</button></form>
<form method="post" action="/admin/canais/whatsapp/conectar" class="row mt">${csrfField(csrf)}<input type="tel" name="telefone" placeholder="ou: número com DDD para receber um código"><button class="btn sm ghost">Conectar com código</button></form>`}
<p class="muted small">Funciona pelo WhatsApp Web (biblioteca de código aberto Baileys), sem custo. Não é a API oficial: use só para códigos, em volume baixo, para não arriscar bloqueio do número.</p></section></div>
${social}
<section class="card"><h2>Últimos envios</h2><p class="muted">Só registramos destino, assunto e resultado; o conteúdo (códigos) nunca é guardado.</p>
${outbox.length ? `<table class="log"><tr><th>Quando</th><th>Canal</th><th>Para</th><th>Assunto</th><th>Resultado</th></tr>${outbox.map(o => `<tr><td>${date(o.ts)}</td><td>${esc(o.channel)}</td><td>${esc(o.target)}</td><td>${esc(o.subject)}</td><td><span class="badge ${o.status === 'enviado' ? 'yes' : 'err'}">${esc(o.status)}</span>${o.error ? `<br><small class="muted">${esc(o.error)}</small>` : ''}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhum envio ainda.</p>'}</section>`});
}
