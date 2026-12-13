// Routes for account security: two-step login, lost-authenticator recovery, password reset,
// the user's Security page and the admin's e-mail/WhatsApp configuration.
import {randomBytes} from 'node:crypto';
import {db, hash, now, randomUUID, hashPassword, checkPassword} from './db.mjs';
import {BASE, cookies, startSession, requireUser, requireAdmin, checkCsrf, limited} from './session.mjs';
import * as S from './security.mjs';
import * as V from './views-security.mjs';
import {place, maskIp} from './geo.mjs';

const SECURE = BASE.startsWith('https://');
const MFA_COOKIE = SECURE ? '__Host-kl-mfa' : 'kl-mfa';
const setMfaCookie = (res, v, age) => res.append('Set-Cookie', `${MFA_COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${SECURE ? '; Secure' : ''}`);
const pendingOf = req => {
  const id = cookies(req)[MFA_COOKIE];
  return id ? db.prepare('SELECT * FROM mfa_pending WHERE id=? AND expires_at>?').get(hash(id), now()) : null;
};
// Redirect with an optional message code, keeping any #anchor at the end of the URL.
const back = (res, to, m) => {
  const [p, h] = to.split('#');
  res.redirect(303, p + (m ? (p.includes('?') ? '&' : '?') + 'm=' + encodeURIComponent(m) : '') + (h ? '#' + h : ''));
};
const strongEnough = pw => pw.length >= 10;

// Called by POST /entrar after the password was checked. Returns true when it took over the response.
export function afterPassword(req, res, userId, next) {
  const u = S.getUserSec(userId);
  if (!u.totp_enabled) return false;
  const id = randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO mfa_pending(id,user_id,next,expires_at) VALUES(?,?,?,?)').run(hash(id), u.id, next, now() + 10 * 60e3);
  setMfaCookie(res, id, 600);
  res.redirect(303, '/entrar/verificar');
  return true;
}
function finishLogin(req, res, p, to) {
  db.prepare('DELETE FROM mfa_pending WHERE id=?').run(p.id);
  setMfaCookie(res, '', 0);
  startSession(res, p.user_id);
  S.notifyLogin(p.user_id, req, 'com verificação em 2 etapas');
  res.redirect(303, to || p.next || '/painel');
}
// The verified channels a user can receive recovery codes on.
function channels(u) {
  const out = [];
  if (u.email_verified) out.push({id: 'email', kind: 'email', label: 'E-mail principal', target: u.email});
  if (u.recovery_email && u.recovery_email_verified) out.push({id: 'recovery', kind: 'email', label: 'E-mail de recuperação', target: u.recovery_email});
  if (u.phone && u.phone_verified && S.waReady()) out.push({id: 'whatsapp', kind: 'phone', label: 'WhatsApp', target: u.phone});
  return out;
}

export function mountAccount(app) {
  // ---------- second step of the login ----------
  app.get('/entrar/verificar', (req, res) => {
    const p = pendingOf(req);
    if (!p) return res.redirect(303, '/entrar');
    res.send(V.mfaPage({}));
  });
  app.post('/entrar/verificar', async (req, res) => {
    const p = pendingOf(req);
    if (!p) return res.redirect(303, '/entrar');
    if (limited('mfa:' + p.user_id, 10, 900e3) || p.attempts >= 6) {
      db.prepare('DELETE FROM mfa_pending WHERE id=?').run(p.id);
      return res.status(429).send(V.mfaPage({error: 'Muitas tentativas. Entre de novo com sua senha daqui a alguns minutos.', dead: true}));
    }
    db.prepare('UPDATE mfa_pending SET attempts=attempts+1 WHERE id=?').run(p.id);
    const u = S.getUserSec(p.user_id), code = String(req.body.codigo || '').trim();
    if (/^\d{3}\s?\d{3}$/.test(code) && S.verifyTotpForUser(u, code.replace(/\s/g, ''))) {
      S.auditSec(u.id, 'login_2_etapas');
      return finishLogin(req, res, p);
    }
    if (code.replace(/[^A-Za-z0-9]/g, '').length === 10 && S.useRecoveryCode(u.id, code)) {
      const left = S.recoveryLeft(u.id);
      S.auditSec(u.id, 'login_codigo_recuperacao', `restam ${left}`);
      S.notify(u, 'Kukylink: um código de recuperação foi usado', `Alguém entrou na sua conta usando um código de recuperação. Restam ${left} códigos.\nSe não foi você, troque sua senha e gere novos códigos em ${BASE}/painel/seguranca`);
      return finishLogin(req, res, p, left <= 2 ? '/painel/seguranca?m=poucos-codigos' : null);
    }
    res.status(401).send(V.mfaPage({error: 'Código incorreto ou já usado. Confira a hora do celular e tente o código atual.'}));
  });

  // ---------- lost authenticator ----------
  app.get('/entrar/recuperar', (req, res) => {
    const p = pendingOf(req);
    if (!p) return res.redirect(303, '/entrar');
    const u = S.getUserSec(p.user_id), ch = channels(u);
    res.send(V.recoverPage({channels: ch.map(c => ({...c, masked: c.kind === 'phone' ? S.mask.phone(c.target) : S.mask.email(c.target)})),
      both: needsTwo(ch), sent: String(req.query.enviado || '').split(',').filter(Boolean), msg: req.query.m}));
  });
  // With a verified phone and a verified e-mail, both codes are required; otherwise one is enough.
  const needsTwo = ch => ch.some(c => c.kind === 'phone') && ch.some(c => c.kind === 'email');
  // Codes to the phone go by WhatsApp; the code is stored under "phone".
  const otpKey = c => c.kind === 'phone' ? 'phone' : c.id;
  app.post('/entrar/recuperar/enviar', async (req, res) => {
    const p = pendingOf(req);
    if (!p) return res.redirect(303, '/entrar');
    const u = S.getUserSec(p.user_id), c = channels(u).find(x => x.id === req.body.canal);
    if (!c) return back(res, '/entrar/recuperar', 'canal-invalido');
    if (limited('recsend:' + u.id, 6, 3600e3)) return back(res, '/entrar/recuperar', 'muitos-envios');
    const sent = new Set(String(req.body.enviado || '').split(',').filter(Boolean));
    try { await S.sendOtp({userId: u.id, purpose: 'login_recovery', channel: otpKey(c), target: c.target}); sent.add(c.id); }
    catch (e) { return back(res, '/entrar/recuperar', e.message); }
    res.redirect(303, '/entrar/recuperar?enviado=' + [...sent].join(','));
  });
  app.post('/entrar/recuperar/confirmar', async (req, res) => {
    const p = pendingOf(req);
    if (!p) return res.redirect(303, '/entrar');
    const u = S.getUserSec(p.user_id), ch = channels(u);
    if (limited('reccheck:' + u.id, 15, 3600e3)) return back(res, '/entrar/recuperar', 'muitas-tentativas');
    const field = c => req.body['codigo_' + otpKey(c)];
    const ok = c => !!c && !!field(c) && S.checkOtp({userId: u.id, purpose: 'login_recovery', channel: otpKey(c), code: field(c)}).ok;
    const email = ch.find(c => c.kind === 'email' && field(c)), phone = ch.find(c => c.kind === 'phone');
    const tried = [...new Map(ch.filter(field).map(c => [otpKey(c), c])).values()];
    const passed = needsTwo(ch) ? ok(email) && ok(phone) : tried.some(ok);
    if (!passed) return back(res, '/entrar/recuperar', 'codigo-incorreto');
    db.prepare('UPDATE users SET totp_enabled=0, totp_secret=NULL, totp_last_step=0 WHERE id=?').run(u.id);
    db.prepare('DELETE FROM recovery_codes WHERE user_id=?').run(u.id);
    S.auditSec(u.id, '2_etapas_removida_por_recuperacao');
    await S.notify(u, 'Kukylink: a verificação em 2 etapas foi desligada', `O acesso à sua conta foi recuperado com códigos enviados ao seu e-mail/telefone, e a verificação em 2 etapas foi desligada.\nSe não foi você, troque sua senha agora e ative de novo em ${BASE}/painel/seguranca`);
    finishLogin(req, res, p, '/painel/seguranca?m=recuperado');
  });

  // ---------- forgot password ----------
  app.get('/esqueci-senha', (req, res) => res.send(V.forgotPage({sent: req.query.ok === '1'})));
  app.post('/esqueci-senha', async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (limited('forgot:' + req.ip, 5, 3600e3) || limited('forgot:' + email, 3, 3600e3)) return res.status(429).send(V.forgotPage({error: 'Muitos pedidos. Tente daqui a uma hora.'}));
    const u = db.prepare('SELECT id FROM users WHERE email=? AND disabled=0').get(email);
    if (u) {
      const s = S.getUserSec(u.id), id = randomUUID(), token = randomBytes(24).toString('base64url');
      db.prepare('UPDATE otp SET used=1 WHERE user_id=? AND purpose=? AND used=0').run(u.id, 'reset_password');
      db.prepare('INSERT INTO otp(id,user_id,purpose,channel,target,code,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(id, u.id, 'reset_password', 'link', s.email, hash(id + token), now(), now() + 30 * 60e3);
      const link = `${BASE}/redefinir-senha?t=${id}.${token}`;
      const to = [s.email, s.recovery_email_verified ? s.recovery_email : null].filter(Boolean);
      for (const t of to) { try { await S.sendMail(t, 'Redefinir sua senha do Kukylink', 'Recebemos um pedido para criar uma nova senha para a sua conta. O link vale 30 minutos e funciona uma única vez.\n\nSe você não pediu, ignore este e-mail: sua senha continua a mesma.', {title: 'Redefinir sua senha', button: {label: 'Criar nova senha', url: link}}); } catch {} }
      S.auditSec(u.id, 'pedido_redefinir_senha');
    }
    res.redirect(303, '/esqueci-senha?ok=1'); // same answer whether the account exists or not
  });
  const resetRow = t => {
    const [id, token] = String(t || '').split('.');
    const r = id && token && db.prepare("SELECT * FROM otp WHERE id=? AND purpose='reset_password' AND used=0 AND expires_at>?").get(id, now());
    return r && r.code === hash(id + token) ? r : null;
  };
  app.get('/redefinir-senha', (req, res) => {
    const r = resetRow(req.query.t);
    res.send(V.resetPage({token: r ? req.query.t : null, mfa: r ? !!S.getUserSec(r.user_id).totp_enabled : false}));
  });
  app.post('/redefinir-senha', async (req, res) => {
    const t = String(req.body.t || ''), r = resetRow(t);
    if (!r) return res.status(400).send(V.resetPage({token: null}));
    const u = S.getUserSec(r.user_id), pw = String(req.body.senha || '');
    if (limited('reset:' + u.id, 10, 3600e3)) return res.status(429).send(V.resetPage({token: t, mfa: !!u.totp_enabled, error: 'Muitas tentativas.'}));
    if (!strongEnough(pw)) return res.status(400).send(V.resetPage({token: t, mfa: !!u.totp_enabled, error: 'A senha precisa ter pelo menos 10 caracteres.'}));
    // With two-step login on, the e-mail alone is not enough to take over the account.
    if (u.totp_enabled) {
      const c = String(req.body.codigo || '').trim();
      if (!(S.verifyTotpForUser(u, c.replace(/\s/g, '')) || S.useRecoveryCode(u.id, c)))
        return res.status(401).send(V.resetPage({token: t, mfa: true, error: 'Código do app autenticador (ou de recuperação) incorreto.'}));
    }
    db.prepare('UPDATE otp SET used=1 WHERE id=?').run(r.id);
    db.prepare('UPDATE users SET pass=?, email_verified=1 WHERE id=?').run(hashPassword(pw), u.id); // the link proved the e-mail
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    S.auditSec(u.id, 'senha_redefinida');
    await S.notify(u, 'Kukylink: sua senha foi alterada', `A senha da sua conta foi redefinida e todas as sessões foram encerradas.\nSe não foi você, use "Esqueci minha senha" em ${BASE}/entrar e fale com o suporte.`);
    res.send(V.resetDone());
  });

  // ---------- user's Security page ----------
  const page = async (req, res, extra = {}) => {
    const u = S.getUserSec(req.user.id);
    const pendingQr = !u.totp_enabled && u.totp_secret ? await S.totpQr(u.email, S.unseal(u.totp_secret)) : null;
    const sessions = db.prepare('SELECT rowid id, ip, ua, created_at, last_seen FROM sessions WHERE user_id=? AND expires_at>? ORDER BY COALESCE(last_seen, created_at) DESC').all(u.id, now())
      .map(x => ({id: x.id, device: S.browserName(x.ua || ''), mobile: /Android|iPhone|iPad|Mobile/.test(x.ua || ''), place: place(x.ip), ip: maskIp(x.ip), created_at: x.created_at, last_seen: x.last_seen, current: x.id === req.user.sid}));
    const others = sessions.filter(x => !x.current).length;
    const events = db.prepare(`SELECT ts, action, detail FROM audit WHERE user_id=? AND device_id IS NULL ORDER BY ts DESC LIMIT 12`).all(u.id);
    const ids = db.prepare('SELECT provider, email, username FROM identities WHERE user_id=?').all(u.id);
    res.send(V.securityPage({user: req.user, csrf: req.csrf, u, qr: pendingQr, secret: pendingQr ? S.unseal(u.totp_secret) : null,
      left: S.recoveryLeft(u.id), others, sessions, events, emailReady: S.emailReady(), waReady: S.waReady(), msg: req.query.m, sent: req.query.enviado || '', mask: S.mask,
      ids, providers: {google: S.googleReady(), discord: S.discordLoginReady()}, notices: S.noticeChannels(u), ...extra}));
  };
  app.get('/painel/seguranca', requireUser, (req, res) => page(req, res));
  // Accounts created with Google/Discord have no password yet: the session is enough for them.
  const needPassword = (req, u) => !u.has_password || checkPassword(String(req.body.senha || ''), u.pass);

  app.post('/painel/seguranca/2fa/iniciar', requireUser, checkCsrf, (req, res) => {
    const u = S.getUserSec(req.user.id);
    if (!u.totp_enabled) db.prepare('UPDATE users SET totp_secret=?, totp_last_step=0 WHERE id=?').run(S.seal(S.newTotpSecret()), u.id);
    back(res, '/painel/seguranca#2fa');
  });
  app.post('/painel/seguranca/2fa/cancelar', requireUser, checkCsrf, (req, res) => {
    db.prepare('UPDATE users SET totp_secret=NULL WHERE id=? AND totp_enabled=0').run(req.user.id);
    back(res, '/painel/seguranca');
  });
  app.post('/painel/seguranca/2fa/ativar', requireUser, checkCsrf, async (req, res) => {
    const u = S.getUserSec(req.user.id);
    if (u.totp_enabled || !u.totp_secret) return back(res, '/painel/seguranca');
    if (limited('totpset:' + u.id, 10, 900e3) || !S.verifyTotpForUser(u, String(req.body.codigo || '').replace(/\s/g, '')))
      return back(res, '/painel/seguranca#2fa', 'codigo-app-incorreto');
    db.prepare('UPDATE users SET totp_enabled=1 WHERE id=?').run(u.id);
    const codes = S.newRecoveryCodes(u.id);
    S.auditSec(u.id, '2_etapas_ativada');
    S.notify(u, 'Kukylink: verificação em 2 etapas ativada', 'A verificação em 2 etapas foi ativada na sua conta. A partir de agora, além da senha, o login pede o código do app autenticador.');
    page(req, res, {codes, msg: '2fa-ativada'});
  });
  app.post('/painel/seguranca/2fa/desativar', requireUser, checkCsrf, async (req, res) => {
    const u = S.getUserSec(req.user.id), c = String(req.body.codigo || '').trim();
    if (limited('totpoff:' + u.id, 8, 900e3) || !needPassword(req, u) || !(S.verifyTotpForUser(u, c.replace(/\s/g, '')) || S.useRecoveryCode(u.id, c)))
      return back(res, '/painel/seguranca#2fa', 'senha-ou-codigo-incorreto');
    db.prepare('UPDATE users SET totp_enabled=0, totp_secret=NULL, totp_last_step=0 WHERE id=?').run(u.id);
    db.prepare('DELETE FROM recovery_codes WHERE user_id=?').run(u.id);
    S.auditSec(u.id, '2_etapas_desativada');
    await S.notify(u, 'Kukylink: verificação em 2 etapas desligada', `A verificação em 2 etapas foi desligada na sua conta.\nSe não foi você, troque sua senha agora em ${BASE}/painel/seguranca`);
    back(res, '/painel/seguranca', '2fa-desativada');
  });
  app.post('/painel/seguranca/codigos', requireUser, checkCsrf, (req, res) => {
    const u = S.getUserSec(req.user.id);
    if (!u.totp_enabled || !needPassword(req, u)) return back(res, '/painel/seguranca#codigos', 'senha-incorreta');
    const codes = S.newRecoveryCodes(u.id);
    S.auditSec(u.id, 'codigos_recuperacao_gerados');
    page(req, res, {codes, msg: 'codigos-novos'});
  });

  // e-mail / recovery e-mail / phone verification
  const sendTo = async (res, args, anchor) => {
    try { await S.sendOtp(args); back(res, `/painel/seguranca?enviado=${args.channel}${anchor}`, 'codigo-enviado'); }
    catch (e) { back(res, '/painel/seguranca' + anchor, e.message); }
  };
  app.post('/painel/seguranca/email/enviar', requireUser, checkCsrf, async (req, res) => {
    const u = S.getUserSec(req.user.id);
    if (limited('vsend:' + u.id, 8, 3600e3)) return back(res, '/painel/seguranca#contatos', 'muitos-envios');
    await sendTo(res, {userId: u.id, purpose: 'verify_email', channel: 'email', target: u.email}, '#contatos');
  });
  app.post('/painel/seguranca/email/confirmar', requireUser, checkCsrf, (req, res) => {
    const r = S.checkOtp({userId: req.user.id, purpose: 'verify_email', channel: 'email', code: req.body.codigo});
    if (!r.ok) return back(res, '/painel/seguranca?enviado=email#contatos', r.error);
    db.prepare('UPDATE users SET email_verified=1 WHERE id=?').run(req.user.id);
    S.auditSec(req.user.id, 'email_confirmado');
    back(res, '/painel/seguranca#contatos', 'email-confirmado');
  });
  app.post('/painel/seguranca/recuperacao', requireUser, checkCsrf, async (req, res) => {
    const u = S.getUserSec(req.user.id), e = String(req.body.email || '').trim().toLowerCase();
    if (!needPassword(req, u)) return back(res, '/painel/seguranca#contatos', 'senha-incorreta');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e === u.email) return back(res, '/painel/seguranca#contatos', 'email-invalido');
    if (limited('vsend:' + u.id, 8, 3600e3)) return back(res, '/painel/seguranca#contatos', 'muitos-envios');
    db.prepare('UPDATE users SET recovery_email=?, recovery_email_verified=0 WHERE id=?').run(e, u.id);
    S.auditSec(u.id, 'email_recuperacao_definido', S.mask.email(e));
    await sendTo(res, {userId: u.id, purpose: 'verify_recovery', channel: 'recovery', target: e}, '#contatos');
  });
  app.post('/painel/seguranca/recuperacao/confirmar', requireUser, checkCsrf, (req, res) => {
    const r = S.checkOtp({userId: req.user.id, purpose: 'verify_recovery', channel: 'recovery', code: req.body.codigo});
    if (!r.ok) return back(res, '/painel/seguranca?enviado=recovery#contatos', r.error);
    db.prepare('UPDATE users SET recovery_email_verified=1 WHERE id=? AND recovery_email=?').run(req.user.id, r.target);
    S.auditSec(req.user.id, 'email_recuperacao_confirmado');
    back(res, '/painel/seguranca#contatos', 'recuperacao-confirmada');
  });
  app.post('/painel/seguranca/telefone', requireUser, checkCsrf, async (req, res) => {
    const u = S.getUserSec(req.user.id), ph = S.normPhone(req.body.telefone);
    if (!needPassword(req, u)) return back(res, '/painel/seguranca#contatos', 'senha-incorreta');
    if (!ph) return back(res, '/painel/seguranca#contatos', 'telefone-invalido');
    db.prepare('UPDATE users SET phone=?, phone_verified=0 WHERE id=?').run(ph, u.id);
    S.auditSec(u.id, 'telefone_definido', S.mask.phone(ph));
    if (!S.phoneReady()) return back(res, '/painel/seguranca#contatos', 'telefone-salvo-sem-whatsapp');
    if (limited('vsend:' + u.id, 8, 3600e3)) return back(res, '/painel/seguranca#contatos', 'muitos-envios');
    await sendTo(res, {userId: u.id, purpose: 'verify_phone', channel: 'phone', target: ph}, '#contatos');
  });
  app.post('/painel/seguranca/telefone/confirmar', requireUser, checkCsrf, (req, res) => {
    const r = S.checkOtp({userId: req.user.id, purpose: 'verify_phone', channel: 'phone', code: req.body.codigo});
    if (!r.ok) return back(res, '/painel/seguranca?enviado=phone#contatos', r.error);
    db.prepare('UPDATE users SET phone_verified=1 WHERE id=? AND phone=?').run(req.user.id, r.target);
    S.auditSec(req.user.id, 'telefone_confirmado');
    back(res, '/painel/seguranca#contatos', 'telefone-confirmado');
  });
  app.post('/painel/seguranca/remover/:qual', requireUser, checkCsrf, (req, res) => {
    const u = S.getUserSec(req.user.id);
    if (!needPassword(req, u)) return back(res, '/painel/seguranca#contatos', 'senha-incorreta');
    if (req.params.qual === 'telefone') db.prepare('UPDATE users SET phone=NULL, phone_verified=0 WHERE id=?').run(u.id);
    if (req.params.qual === 'recuperacao') db.prepare('UPDATE users SET recovery_email=NULL, recovery_email_verified=0 WHERE id=?').run(u.id);
    S.auditSec(u.id, 'contato_removido', req.params.qual);
    back(res, '/painel/seguranca#contatos', 'removido');
  });
  // Where security notices go: any mix of e-mail, WhatsApp and Discord.
  app.post('/painel/seguranca/avisos', requireUser, checkCsrf, (req, res) => {
    const on = k => [].concat(req.body.canal || []).includes(k) ? 1 : 0;
    const pick = {email: on('email'), whatsapp: on('whatsapp'), discord: on('discord')};
    const none = !pick.email && !pick.whatsapp && !pick.discord;
    if (none) pick.email = 1; // never left without notices
    db.prepare('UPDATE users SET notify_email=?, notify_whatsapp=?, notify_discord=? WHERE id=?').run(pick.email, pick.whatsapp, pick.discord, req.user.id);
    S.auditSec(req.user.id, 'avisos_alterados', Object.entries(pick).filter(([, v]) => v).map(([k]) => k).join(', '));
    back(res, '/painel/seguranca#avisos', none ? 'avisos-minimo' : 'avisos-salvos');
  });
  app.post('/painel/seguranca/avisos/teste', requireUser, checkCsrf, async (req, res) => {
    if (limited('noticetest:' + req.user.id, 3, 600e3)) return back(res, '/painel/seguranca#avisos', 'muitos-envios');
    await S.notify(S.getUserSec(req.user.id), 'Kukylink: aviso de teste', 'Testando, testando... chegou? Então está tudo certo! Os avisos da sua conta vão chegar nos canais que você escolheu. Os de segurança vêm mais sérios, sem a minha carinha, pra você reconhecer na hora.', {kind: 'drippy', button: {label: 'Ver minhas preferências', url: BASE + '/painel/seguranca#avisos'}});
    back(res, '/painel/seguranca#avisos', 'aviso-teste');
  });
  app.post('/painel/seguranca/sessoes/:id/encerrar', requireUser, checkCsrf, (req, res) => {
    const id = Number(req.params.id);
    if (id && id !== req.user.sid && db.prepare('DELETE FROM sessions WHERE rowid=? AND user_id=?').run(id, req.user.id).changes) S.auditSec(req.user.id, 'aparelho_removido');
    back(res, '/painel/seguranca#sessoes', 'aparelho-removido');
  });
  app.post('/painel/seguranca/sessoes', requireUser, checkCsrf, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE user_id=? AND rowid<>?').run(req.user.id, req.user.sid);
    S.auditSec(req.user.id, 'outras_sessoes_encerradas');
    back(res, '/painel/seguranca#sessoes', 'sessoes-encerradas');
  });

  // ---------- admin: e-mail and WhatsApp delivery ----------
  app.get('/admin/canais', requireUser, requireAdmin, async (req, res) => res.send(V.channelsPage({user: req.user, csrf: req.csrf, c: S.channelsConfig(),
    emailReady: S.emailReady(), wa: await S.waStatus(), dc: await S.dcStatus(), google: S.googleReady(), discordLogin: S.discordLoginReady(), me: S.getUserSec(req.user.id), outbox: db.prepare('SELECT * FROM outbox ORDER BY id DESC LIMIT 40').all(), msg: req.query.m})));
  app.post('/admin/canais', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    S.saveChannels(req.body);
    S.auditSec(req.user.id, 'admin_canais_salvos');
    if (req.body.discord_bot_token || 'discord_guild_id' in req.body) { try { await S.dcConfigure(); await new Promise(r => setTimeout(r, 1500)); await S.dcStatus(); } catch {} }
    back(res, '/admin/canais' + (req.body.secao ? '#' + String(req.body.secao).replace(/\W/g, '') : ''), 'salvo');
  });
  app.post('/admin/canais/teste', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try {
      if (req.body.tipo === 'discord') {
        const me = S.getUserSec(req.user.id);
        if (!me.discord_id) throw new Error('Ligue o seu Discord na página Segurança para receber o teste.');
        await S.dcStatus(); await S.sendDiscord(me.discord_id, {kind: 'code', title: 'Teste de envio pelo Discord', code: String(Math.floor(100000 + Math.random() * 900000)), text: 'Se você está lendo isto, o bot está funcionando.'});
      } else if (req.body.tipo === 'whatsapp') {
        const ph = S.normPhone(req.body.telefone); if (!ph) throw new Error('Telefone inválido.');
        await S.waStatus(); await S.sendWhatsApp(ph, 'Kukylink: teste.', {code: String(Math.floor(100000 + Math.random() * 900000)), purpose: 'Teste de envio pelo WhatsApp', ttlMin: 10});
      } else await S.sendMail(req.user.email, 'Teste de e-mail do Kukylink', 'Se você está lendo isto, o envio de e-mails está funcionando. Os códigos de verificação vão chegar assim:', {title: 'Tudo certo com o envio', code: '123456'});
      back(res, '/admin/canais', 'teste-enviado');
    } catch (e) { back(res, '/admin/canais', e.message); }
  });
  // WhatsApp pairing: QR code or 8-character code typed on the phone.
  app.get('/admin/canais/whatsapp.json', requireUser, requireAdmin, async (req, res) => res.set('Cache-Control', 'no-store').json(await S.waStatus()));
  app.post('/admin/canais/whatsapp/conectar', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try {
      const ph = req.body.telefone ? S.normPhone(req.body.telefone) : null;
      if (req.body.telefone && !ph) throw new Error('Telefone inválido.');
      await S.waCall('POST', '/start', ph ? {phone: ph} : {});
      S.auditSec(req.user.id, 'admin_whatsapp_conectar');
      back(res, '/admin/canais#whatsapp');
    } catch (e) { back(res, '/admin/canais#whatsapp', e.message); }
  });
  app.post('/admin/canais/whatsapp/desconectar', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try { await S.waCall('POST', '/logout'); await S.waStatus(); S.auditSec(req.user.id, 'admin_whatsapp_desconectar'); back(res, '/admin/canais#whatsapp', 'whatsapp-desconectado'); }
    catch (e) { back(res, '/admin/canais#whatsapp', e.message); }
  });
  app.post('/admin/usuarios/:id/remover-2fa', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    const u = S.getUserSec(req.params.id);
    if (u) {
      db.prepare('UPDATE users SET totp_enabled=0, totp_secret=NULL, totp_last_step=0 WHERE id=?').run(u.id);
      db.prepare('DELETE FROM recovery_codes WHERE user_id=?').run(u.id);
      S.auditSec(req.user.id, 'admin_removeu_2_etapas', u.email);
      S.auditSec(u.id, '2_etapas_removida_pelo_suporte');
      await S.notify(u, 'Kukylink: verificação em 2 etapas removida pelo suporte', `A pedido do suporte, a verificação em 2 etapas da sua conta foi removida. Ative de novo em ${BASE}/painel/seguranca`);
    }
    res.redirect(303, '/admin');
  });
}

// Called right after signup: sends the e-mail confirmation code when e-mail is configured. Never throws.
export async function welcome(userId) {
  const u = S.getUserSec(userId);
  if (S.emailReady()) { try { await S.sendOtp({userId, purpose: 'verify_email', channel: 'email', target: u.email}); } catch {} }
}
export const securityStatus = uid => {
  const u = S.getUserSec(uid);
  return {mfa: !!u.totp_enabled, recovery: !!(u.recovery_email_verified || u.phone_verified), emailVerified: !!u.email_verified, hasPassword: !!u.has_password};
};
