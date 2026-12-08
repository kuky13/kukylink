// Screens for two-step login, account recovery and the Security page.
import {layout, esc, csrfField, copy, date, adminTabs} from './views.mjs';

const MSG = {
  'codigo-enviado': ['ok', 'Código enviado. Ele vale 10 minutos.'],
  'codigo-app-incorreto': ['err', 'O código do app não confere. Confira se a hora do celular está automática e digite o código atual.'],
  'senha-ou-codigo-incorreto': ['err', 'Senha ou código incorretos.'], 'senha-incorreta': ['err', 'Senha incorreta.'],
  '2fa-ativada': ['ok', 'Verificação em 2 etapas ativada.'], '2fa-desativada': ['ok', 'Verificação em 2 etapas desligada.'],
  'codigos-novos': ['ok', 'Novos códigos de recuperação gerados. Os antigos não funcionam mais.'],
  'email-confirmado': ['ok', 'E-mail confirmado.'], 'recuperacao-confirmada': ['ok', 'E-mail de recuperação confirmado.'],
  'telefone-confirmado': ['ok', 'Telefone confirmado.'], 'removido': ['ok', 'Removido.'], 'sessoes-encerradas': ['ok', 'As outras sessões foram encerradas.'],
  'email-invalido': ['err', 'Informe um e-mail válido e diferente do principal.'], 'telefone-invalido': ['err', 'Telefone inválido. Use DDD + número, ex.: (11) 91234-5678.'],
  'telefone-salvo-sem-sms': ['ok', 'Telefone salvo. A confirmação por SMS fica disponível assim que o envio de SMS for ligado no servidor.'],
  'muitos-envios': ['err', 'Muitos envios. Espere um pouco antes de pedir outro código.'], 'muitas-tentativas': ['err', 'Muitas tentativas. Espere um pouco.'],
  'recuperado': ['ok', 'Acesso recuperado. A verificação em 2 etapas foi desligada: ative de novo abaixo.'],
  'poucos-codigos': ['err', 'Restam poucos códigos de recuperação. Gere novos abaixo.'],
  'codigo-incorreto': ['err', 'Código incorreto ou expirado.'], 'canal-invalido': ['err', 'Escolha uma das opções.'],
  'salvo': ['ok', 'Configuração salva.'], 'whatsapp-desconectado': ['ok', 'WhatsApp desconectado.'], 'novo': ['ok', 'Conta criada! Antes de tudo, proteja sua conta: ative a verificação em 2 etapas e cadastre um contato de recuperação.'], 'teste-enviado': ['ok', 'Mensagem de teste enviada.'],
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
Perdeu tudo? <a href="/entrar/recuperar">Recuperar acesso por e-mail ou SMS</a>.</p>`}</section>`});
}

export function recoverPage({channels, both, sent, msg}) {
  return layout({title: 'Recuperar acesso', body: `<section class="card narrow"><h1>Recuperar acesso</h1>${flash(msg)}
${channels.length ? `<p>Vamos enviar códigos para os contatos confirmados da sua conta.${both ? ' Como você tem <b>telefone e e-mail</b> confirmados, os <b>dois</b> códigos são necessários.' : ''} Depois disso a verificação em 2 etapas é desligada e você pode ativar de novo.</p>
<div class="stack-list">${channels.map(c => `<form method="post" action="/entrar/recuperar/enviar" class="row"><input type="hidden" name="canal" value="${esc(c.id)}"><input type="hidden" name="enviado" value="${esc(sent.join(','))}">
<span class="grow"><b>${esc(c.label)}</b><br><span class="muted">${esc(c.masked)}</span></span><button class="btn sm ${sent.includes(c.id) ? 'ghost' : ''}">${sent.includes(c.id) ? 'Reenviar' : 'Enviar código'}</button></form>`).join('')}</div>
${sent.length ? `<form method="post" action="/entrar/recuperar/confirmar" class="form mt">${[...new Map(channels.filter(c => sent.includes(c.id)).map(c => [c.kind === 'phone' ? 'phone' : c.id, c])).entries()].map(([k, c]) => `<label>Código recebido ${c.kind === 'phone' ? 'no celular (WhatsApp/SMS)' : 'por ' + esc(c.label.toLowerCase())}${codeInput('codigo_' + k)}</label>`).join('')}
<button class="btn">Recuperar acesso</button></form>` : ''}`
  : `<p>Sua conta não tem e-mail ou telefone confirmados para recuperação, e você não tem o app autenticador nem códigos de recuperação.</p><p>Fale com o <a href="/suporte">suporte</a> pelo mesmo e-mail da conta: vamos confirmar sua identidade antes de liberar o acesso.</p>`}
<p class="muted"><a href="/entrar/verificar">Voltar e digitar um código do app</a></p></section>`});
}

export function forgotPage({sent, error} = {}) {
  return layout({title: 'Esqueci minha senha', body: `<section class="card narrow"><h1>Esqueci minha senha</h1>
${error ? `<p class="alert">${esc(error)}</p>` : ''}${sent ? '<p class="flash">Se existir uma conta com esse e-mail, enviamos um link para criar uma nova senha (vale 30 minutos). Confira também o spam e o e-mail de recuperação.</p>' : ''}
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
  senha_redefinida: 'Senha redefinida', conta_criada: 'Conta criada', conexao_autorizada: 'IA conectada'};

export function securityPage({user, csrf, u, qr, secret, codes, left, others, events, emailReady, smsReady, waReady, msg, sent, mask}) {
  const phoneReady = smsReady || waReady, how = [waReady && 'WhatsApp', smsReady && 'SMS'].filter(Boolean).join(' ou ');
  const viaButtons = [waReady && '<button class="btn sm" name="via" value="whatsapp">Enviar código pelo WhatsApp</button>', smsReady && `<button class="btn sm ${waReady ? 'ghost' : ''}" name="via" value="sms">Enviar por SMS</button>`].filter(Boolean).join(' ');
  const pw = `<label>Sua senha<input type="password" name="senha" required autocomplete="current-password"></label>`;
  const score = [u.totp_enabled, u.email_verified, u.recovery_email_verified || u.phone_verified].filter(Boolean).length;
  const check = (ok, text) => `<li class="${ok ? 'done' : 'todo'}">${ok ? '✓' : '○'} ${text}</li>`;
  return layout({title: 'Segurança da conta', user: {...user, csrf}, body: `<h1 class="pagetitle">Segurança da conta</h1>${flash(msg)}
<section class="card"><h2>Nível de proteção: ${['baixo', 'médio', 'bom', 'excelente'][score]}</h2>
<ul class="checklist">${check(u.totp_enabled, '<a href="#2fa">Verificação em 2 etapas</a> com app autenticador')}${check(u.email_verified, '<a href="#contatos">E-mail principal confirmado</a>')}${check(u.recovery_email_verified || u.phone_verified, '<a href="#contatos">E-mail de recuperação ou telefone confirmado</a>')}</ul></section>

${codes ? `<section class="card secret" id="codigos"><h2>Seus códigos de recuperação</h2><p><b>Guarde agora</b> (imprima ou salve num gerenciador de senhas). Cada código funciona uma vez, quando você estiver sem o celular. Eles não serão mostrados de novo.</p>
<div class="rcodes">${codes.map(c => `<code>${esc(c)}</code>`).join('')}</div>${copy(codes.join('\n'), 'copiar todos')}</section>` : ''}

<section class="card" id="2fa"><h2>Verificação em 2 etapas</h2>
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

<section class="card" id="contatos"><h2>Contatos de recuperação</h2>
<p class="muted">Usados para recuperar a conta se você perder a senha ou o celular, e para avisos de segurança.${emailReady ? '' : ' <b>O envio de e-mails ainda está sendo configurado.</b>'}</p>
<div class="contact"><div><b>E-mail principal</b><br>${esc(u.email)} ${u.email_verified ? '<span class="badge yes">confirmado</span>' : '<span class="badge">não confirmado</span>'}</div>
${u.email_verified ? '' : `<div><form method="post" action="/painel/seguranca/email/enviar">${csrfField(csrf)}<button class="btn sm" ${emailReady ? '' : 'disabled'}>Enviar código</button></form>
${sent === 'email' ? `<form method="post" action="/painel/seguranca/email/confirmar" class="row">${csrfField(csrf)}${codeInput()}<button class="btn sm">Confirmar</button></form>` : ''}</div>`}</div>

<div class="contact"><div><b>E-mail de recuperação</b><br>${u.recovery_email ? `${esc(u.recovery_email)} ${u.recovery_email_verified ? '<span class="badge yes">confirmado</span>' : '<span class="badge">não confirmado</span>'}` : '<span class="muted">nenhum</span>'}</div>
<div>${sent === 'recovery' && !u.recovery_email_verified ? `<form method="post" action="/painel/seguranca/recuperacao/confirmar" class="row">${csrfField(csrf)}${codeInput()}<button class="btn sm">Confirmar</button></form>` : ''}
<details><summary>${u.recovery_email ? 'Trocar' : 'Adicionar'}</summary><form method="post" action="/painel/seguranca/recuperacao" class="form inline-form">${csrfField(csrf)}<label>E-mail de recuperação<input type="email" name="email" required></label>${pw}<button class="btn sm" ${emailReady ? '' : 'disabled'}>Salvar e enviar código</button></form>
${u.recovery_email ? `<form method="post" action="/painel/seguranca/remover/recuperacao" class="form inline-form">${csrfField(csrf)}${pw}<button class="btn sm ghost">Remover</button></form>` : ''}</details></div></div>

<div class="contact"><div><b>Celular</b> <small class="muted">${how ? '(' + how + ')' : ''}</small><br>${u.phone ? `${esc(mask.phone(u.phone))} ${u.phone_verified ? '<span class="badge yes">confirmado</span>' : '<span class="badge">não confirmado</span>'}` : '<span class="muted">nenhum</span>'}
${phoneReady ? '' : '<br><small class="muted">O envio por WhatsApp/SMS ainda não está ligado no servidor; você já pode cadastrar o número.</small>'}</div>
<div>${sent === 'phone' && !u.phone_verified ? `<form method="post" action="/painel/seguranca/telefone/confirmar" class="row">${csrfField(csrf)}${codeInput()}<button class="btn sm">Confirmar</button></form>` : ''}
${u.phone && !u.phone_verified && phoneReady && sent !== 'phone' ? `<form method="post" action="/painel/seguranca/telefone" class="form inline-form">${csrfField(csrf)}<input type="hidden" name="telefone" value="${esc(u.phone)}">${pw}<div class="row">${viaButtons}</div></form>` : ''}
<details><summary>${u.phone ? 'Trocar' : 'Adicionar'}</summary><form method="post" action="/painel/seguranca/telefone" class="form inline-form">${csrfField(csrf)}<label>Celular com DDD<input type="tel" name="telefone" placeholder="(11) 91234-5678" required autocomplete="tel"></label>${pw}${phoneReady ? `<div class="row">${viaButtons}</div>` : '<button class="btn sm">Salvar</button>'}</form>
${u.phone ? `<form method="post" action="/painel/seguranca/remover/telefone" class="form inline-form">${csrfField(csrf)}${pw}<button class="btn sm ghost">Remover</button></form>` : ''}</details></div></div>
</section>

<div class="cols"><section class="card" id="sessoes"><h2>Sessões</h2><p>${others ? `Sua conta está aberta em mais <b>${others}</b> navegador(es) além deste.` : 'Sua conta está aberta só neste navegador.'}</p>
${others ? `<form method="post" action="/painel/seguranca/sessoes">${csrfField(csrf)}<button class="btn sm ghost">Sair de todos os outros</button></form>` : ''}
<p class="muted">Para trocar a senha, use <a href="/painel">Painel → Conta e senha</a>.</p></section>
<section class="card"><h2>Atividade de segurança</h2>${events.length ? `<table class="log">${events.map(e => `<tr><td>${date(e.ts)}</td><td>${esc(EVENT[e.action] || e.action.replaceAll('_', ' '))}</td></tr>`).join('')}</table>` : '<p class="muted">Nada ainda.</p>'}</section></div>`});
}

const WA_STATE = {open: 'conectado', qr: 'aguardando QR', pairing: 'aguardando código', connecting: 'conectando', idle: 'desconectado', logged_out: 'desconectado', offline: 'serviço parado'};
export function channelsPage({user, csrf, c, emailReady, smsReady, wa = {state: 'offline'}, outbox, msg}) {
  return layout({title: 'E-mail e SMS', user: {...user, csrf}, wide: true, body: `${adminTabs('canais')}<h1 class="pagetitle">E-mail e SMS</h1>${flash(msg)}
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
<section class="card"><h2>SMS ${smsReady ? '<span class="badge yes">ligado</span>' : '<span class="badge err">desligado</span>'}</h2>
<p class="muted"><b>Grátis:</b> instale o app de código aberto <b>SMS Gateway for Android</b> (sms-gate.app) num Android com chip; ele envia os SMS pelo plano do próprio chip. No app, ligue <b>Cloud server</b> e copie usuário e senha para cá.</p>
<form method="post" action="/admin/canais" class="form">${csrfField(csrf)}<input type="hidden" name="sms_provider" value="smsgate">
<label>Usuário (do app)<input name="smsgate_user" value="${esc(c.smsgate_user)}" autocomplete="off"></label>
<label>Senha (do app)${c.smsgate_pass_set ? ' <small class="muted">(guardada criptografada; deixe vazio para manter)</small>' : ''}<input name="smsgate_pass" type="password" autocomplete="new-password"></label>
<details><summary>Avançado</summary><label>Endereço da API<input name="smsgate_url" value="${esc(c.smsgate_url)}"><small>Troque só se hospedar o servidor do SMS Gateway por conta própria.</small></label></details>
<button class="btn">${c.sms_provider === 'smsgate' ? 'Salvar' : 'Usar o celular Android para SMS'}</button></form>
<details><summary>Usar Twilio (pago) em vez disso</summary><form method="post" action="/admin/canais" class="form">${csrfField(csrf)}<input type="hidden" name="sms_provider" value="twilio">
<label>Account SID<input name="twilio_sid" value="${esc(c.twilio_sid)}" autocomplete="off"></label>
<label>Auth Token${c.twilio_token_set ? ' <small class="muted">(guardado)</small>' : ''}<input name="twilio_token" type="password" autocomplete="new-password"></label>
<label>Número remetente<input name="twilio_from" value="${esc(c.twilio_from)}" placeholder="+15551234567"></label><button class="btn sm">Usar Twilio</button></form></details>
<form method="post" action="/admin/canais/teste" class="row">${csrfField(csrf)}<input type="hidden" name="tipo" value="sms"><input name="telefone" placeholder="seu celular com DDD"><button class="btn sm ghost" ${smsReady ? '' : 'disabled'}>Enviar teste</button></form></section></div>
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
<p class="muted small">Funciona pelo WhatsApp Web (biblioteca de código aberto Baileys), sem custo. Não é a API oficial: use só para códigos, em volume baixo, para não arriscar bloqueio do número.</p></section>
<section class="card"><h2>Últimos envios</h2><p class="muted">Só registramos destino, assunto e resultado; o conteúdo (códigos) nunca é guardado.</p>
${outbox.length ? `<table class="log"><tr><th>Quando</th><th>Canal</th><th>Para</th><th>Assunto</th><th>Resultado</th></tr>${outbox.map(o => `<tr><td>${date(o.ts)}</td><td>${esc(o.channel)}</td><td>${esc(o.target)}</td><td>${esc(o.subject)}</td><td><span class="badge ${o.status === 'enviado' ? 'yes' : 'err'}">${esc(o.status)}</span>${o.error ? `<br><small class="muted">${esc(o.error)}</small>` : ''}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhum envio ainda.</p>'}</section>`});
}
