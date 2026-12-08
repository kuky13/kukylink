// Routes for account security: two-step login, lost-authenticator recovery, password reset,
// the user's Security page and the admin's e-mail/SMS configuration.
import {randomBytes} from 'node:crypto';
import {db, hash, now, randomUUID, hashPassword, checkPassword} from './db.mjs';
import {BASE, cookies, startSession, requireUser, requireAdmin, checkCsrf, limited} from './session.mjs';
import * as S from './security.mjs';
import * as V from './views-security.mjs';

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
  res.redirect(303, to || p.next || '/painel');
}
// The verified channels a user can receive recovery codes on.
function channels(u) {
  const out = [];
  if (u.email_verified) out.push({id: 'email', kind: 'email', label: 'E-mail principal', target: u.email});
  if (u.recovery_email && u.recovery_email_verified) out.push({id: 'recovery', kind: 'email', label: 'E-mail de recuperação', target: u.recovery_email});
  if (u.phone && u.phone_verified && S.smsReady()) out.push({id: 'sms', kind: 'sms', label: 'SMS', target: u.phone});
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
    res.send(V.recoverPage({channels: ch.map(c => ({...c, masked: c.kind === 'sms' ? S.mask.phone(c.target) : S.mask.email(c.target)})),
      both: needsTwo(ch), sent: String(req.query.enviado || '').split(',').filter(Boolean), msg: req.query.m}));
  });
  // With a verified phone and a verified e-mail, both codes are required; otherwise one is enough.
  const needsTwo = ch => ch.some(c => c.kind === 'sms') && ch.some(c => c.kind === 'email');
  app.post('/entrar/recuperar/enviar', async (req, res) => {
    const p = pendingOf(req);
    if (!p) return res.redirect(303, '/entrar');
    const u = S.getUserSec(p.user_id), c = channels(u).find(x => x.id === req.body.canal);
    if (!c) return back(res, '/entrar/recuperar', 'canal-invalido');
    if (limited('recsend:' + u.id, 6, 3600e3)) return back(res, '/entrar/recuperar', 'muitos-envios');
    const sent = new Set(String(req.body.enviado || '').split(',').filter(Boolean));
    try { await S.sendOtp({userId: u.id, purpose: 'login_recovery', channel: c.id, target: c.target}); sent.add(c.id); }
    catch (e) { return back(res, '/entrar/recuperar', e.message); }
    res.redirect(303, '/entrar/recuperar?enviado=' + [...sent].join(','));
  });
  app.post('/entrar/recuperar/confirmar', async (req, res) => {
    const p = pendingOf(req);
    if (!p) return res.redirect(303, '/entrar');
    const u = S.getUserSec(p.user_id), ch = channels(u);
    if (limited('reccheck:' + u.id, 15, 3600e3)) return back(res, '/entrar/recuperar', 'muitas-tentativas');
    const email = ch.find(c => c.kind === 'email' && req.body['codigo_' + c.id]), sms = ch.find(c => c.kind === 'sms');
    const ok = c => c && S.checkOtp({userId: u.id, purpose: 'login_recovery', channel: c.id, code: req.body['codigo_' + c.id]}).ok;
    const passed = needsTwo(ch) ? ok(email) && ok(sms) : ch.some(c => req.body['codigo_' + c.id] && ok(c));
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
      for (const t of to) { try { await S.sendMail(t, 'Kukylink: redefinir senha', `Para criar uma nova senha, abra o link abaixo (vale 30 minutos e só uma vez):\n${link}\n\nSe você não pediu, ignore este e-mail: sua senha continua a mesma.`); } catch {} }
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
    const others = db.prepare('SELECT count(*) n FROM sessions WHERE user_id=? AND csrf<>? AND expires_at>?').get(u.id, req.csrf, now()).n;
    const events = db.prepare(`SELECT ts, action, detail FROM audit WHERE user_id=? AND device_id IS NULL ORDER BY ts DESC LIMIT 12`).all(u.id);
    res.send(V.securityPage({user: req.user, csrf: req.csrf, u, qr: pendingQr, secret: pendingQr ? S.unseal(u.totp_secret) : null,
      left: S.recoveryLeft(u.id), others, events, emailReady: S.emailReady(), smsReady: S.smsReady(), msg: req.query.m, sent: req.query.enviado || '', mask: S.mask, ...extra}));
  };
  app.get('/painel/seguranca', requireUser, (req, res) => page(req, res));
  const needPassword = (req, u) => checkPassword(String(req.body.senha || ''), u.pass);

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
    if (!S.smsReady()) return back(res, '/painel/seguranca#contatos', 'telefone-salvo-sem-sms');
    if (limited('vsend:' + u.id, 8, 3600e3)) return back(res, '/painel/seguranca#contatos', 'muitos-envios');
    await sendTo(res, {userId: u.id, purpose: 'verify_phone', channel: 'sms', target: ph}, '#contatos');
  });
  app.post('/painel/seguranca/telefone/confirmar', requireUser, checkCsrf, (req, res) => {
    const r = S.checkOtp({userId: req.user.id, purpose: 'verify_phone', channel: 'sms', code: req.body.codigo});
    if (!r.ok) return back(res, '/painel/seguranca?enviado=sms#contatos', r.error);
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
  app.post('/painel/seguranca/sessoes', requireUser, checkCsrf, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE user_id=? AND csrf<>?').run(req.user.id, req.csrf);
    S.auditSec(req.user.id, 'outras_sessoes_encerradas');
    back(res, '/painel/seguranca#sessoes', 'sessoes-encerradas');
  });

  // ---------- admin: e-mail and SMS delivery ----------
  app.get('/admin/canais', requireUser, requireAdmin, (req, res) => res.send(V.channelsPage({user: req.user, csrf: req.csrf, c: S.channelsConfig(),
    emailReady: S.emailReady(), smsReady: S.smsReady(), outbox: db.prepare('SELECT * FROM outbox ORDER BY id DESC LIMIT 40').all(), msg: req.query.m})));
  app.post('/admin/canais', requireUser, requireAdmin, checkCsrf, (req, res) => {
    S.saveChannels(req.body);
    S.auditSec(req.user.id, 'admin_canais_salvos');
    back(res, '/admin/canais', 'salvo');
  });
  app.post('/admin/canais/teste', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try {
      if (req.body.tipo === 'sms') { const ph = S.normPhone(req.body.telefone); if (!ph) throw new Error('Telefone inválido.'); await S.sendSms(ph, 'Kukylink: teste de SMS ok.'); }
      else await S.sendMail(req.user.email, 'Kukylink: teste de e-mail', 'Se você recebeu este e-mail, o envio está funcionando.');
      back(res, '/admin/canais', 'teste-enviado');
    } catch (e) { back(res, '/admin/canais', e.message); }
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
  return {mfa: !!u.totp_enabled, recovery: !!(u.recovery_email_verified || u.phone_verified), emailVerified: !!u.email_verified};
};
