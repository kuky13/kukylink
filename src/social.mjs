// Easy login: "Entrar com Google", "Entrar com Discord" (OAuth 2.0 authorization code) and
// login with a one-time code sent by WhatsApp or by the Discord bot. Two-step login still applies.
import {randomBytes, createHash} from 'node:crypto';
import {db, hash, now, randomUUID, hashPassword, audit} from './db.mjs';
import {BASE, cookies, startSession, requireUser, checkCsrf, limited} from './session.mjs';
import {getSetting} from './traffic.mjs';
import * as S from './security.mjs';
import {afterPassword} from './account.mjs';
import {errorPage} from './views.mjs';
import {codeLoginPage} from './views-security.mjs';

const SECURE = BASE.startsWith('https://');
const cookieName = k => (SECURE ? '__Host-kl-' : 'kl-') + k;
const setCookie = (res, k, v, age) => res.append('Set-Cookie', `${cookieName(k)}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${SECURE ? '; Secure' : ''}`);
const safeNext = n => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/painel');
const b64url = b => b.toString('base64url');

// Endpoints can point to a local fake provider in tests (KUKYLINK_GOOGLE_BASE / KUKYLINK_DISCORD_BASE).
const G = process.env.KUKYLINK_GOOGLE_BASE, D = process.env.KUKYLINK_DISCORD_BASE;
export const PROVIDERS = {
  google: {name: 'Google', scope: 'openid email profile', pkce: true, extra: {prompt: 'select_account'},
    auth: G ? G + '/auth' : 'https://accounts.google.com/o/oauth2/v2/auth', token: G ? G + '/token' : 'https://oauth2.googleapis.com/token',
    me: G ? G + '/userinfo' : 'https://openidconnect.googleapis.com/v1/userinfo',
    ready: S.googleReady, id: () => getSetting('google_client_id'), secret: () => S.secretSetting('google_client_secret'),
    profile: j => ({subject: String(j.sub || ''), email: String(j.email || '').toLowerCase(), verified: j.email_verified === true || j.email_verified === 'true', name: j.name || j.given_name || '', username: j.email})},
  discord: {name: 'Discord', scope: 'identify email guilds.join', pkce: false, extra: {prompt: 'none'},
    auth: D ? D + '/auth' : 'https://discord.com/oauth2/authorize', token: D ? D + '/token' : 'https://discord.com/api/oauth2/token',
    me: D ? D + '/userinfo' : 'https://discord.com/api/users/@me',
    ready: S.discordLoginReady, id: () => getSetting('discord_client_id'), secret: () => S.secretSetting('discord_client_secret'),
    profile: j => ({subject: String(j.id || ''), email: String(j.email || '').toLowerCase(), verified: !!j.verified, name: j.global_name || j.username || '', username: j.username || ''})}
};
const redirectUri = p => `${BASE}/entrar/${p}/retorno`;

// Short-lived login steps (OAuth state, code login) live in login_flows, keyed by the hash of a cookie value.
function newFlow(res, cookie, kind, userId, data, ttl = 600) {
  const id = b64url(randomBytes(24));
  db.prepare('INSERT INTO login_flows(id,kind,user_id,data,expires_at) VALUES(?,?,?,?,?)').run(hash(id), kind, userId, JSON.stringify(data), now() + ttl * 1000);
  setCookie(res, cookie, id, ttl);
  return id;
}
function getFlow(req, cookie, kind) {
  const id = cookies(req)[cookieName(cookie)];
  const f = id && db.prepare('SELECT * FROM login_flows WHERE id=? AND kind=? AND expires_at>?').get(hash(id), kind, now());
  return f ? {...f, raw: id, data: JSON.parse(f.data || '{}')} : null;
}
const dropFlow = (res, cookie, f) => { if (f) db.prepare('DELETE FROM login_flows WHERE id=?').run(f.id); setCookie(res, cookie, '', 0); };

// Login methods a user has; the last one can't be removed.
export function loginMethods(uid) {
  const u = S.getUserSec(uid);
  const ids = db.prepare('SELECT provider FROM identities WHERE user_id=?').all(uid).map(r => r.provider);
  return {password: !!u.has_password, google: ids.includes('google'), discord: ids.includes('discord'), whatsapp: !!(u.phone && u.phone_verified)};
}
const linkIdentity = (uid, provider, p) => {
  db.prepare(`INSERT INTO identities(provider,subject,user_id,email,username,created_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(provider,subject) DO UPDATE SET email=excluded.email, username=excluded.username`).run(provider, p.subject, uid, p.email || null, p.username || null, now());
  if (provider === 'discord') db.prepare('UPDATE users SET discord_id=?, discord_name=? WHERE id=?').run(p.subject, String(p.username || '').toLowerCase(), uid);
};

// Finishes a login from any easy method: two-step login first, then the session and the notice.
function loginAs(req, res, uid, next, how) {
  if (afterPassword(req, res, uid, next, how)) return;
  startSession(res, uid);
  audit(uid, null, 'login', how, 'ok');
  S.notifyLogin(uid, req, how);
  res.redirect(303, next);
}

export function mountSocial(app, {signup}) {
  // ---------- Google / Discord ----------
  app.get('/entrar/:provider', (req, res, next) => {
    const P = PROVIDERS[req.params.provider];
    if (!P) return next();
    if (!P.ready()) return res.redirect(303, '/entrar');
    const linking = req.query.ligar === '1' && req.user;
    const verifier = b64url(randomBytes(32));
    const state = newFlow(res, 'oauth', 'oauth:' + req.params.provider, linking ? req.user.id : null, {next: safeNext(req.query.voltar), verifier});
    const u = new URL(P.auth);
    const q = {client_id: P.id(), redirect_uri: redirectUri(req.params.provider), response_type: 'code', scope: P.scope, state, ...P.extra};
    if (P.pkce) Object.assign(q, {code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256'});
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    res.redirect(303, u.href);
  });

  app.get('/entrar/:provider/retorno', async (req, res, next) => {
    const name = req.params.provider, P = PROVIDERS[name];
    if (!P) return next();
    const fail = (msg, status = 400) => res.status(status).send(errorPage('Não deu para entrar', msg + ' <a href="/entrar">Voltar para o login</a>'));
    const f = getFlow(req, 'oauth', 'oauth:' + name);
    if (!f || req.query.state !== f.raw) return fail('O pedido expirou ou veio de outro navegador. Tente de novo.');
    dropFlow(res, 'oauth', f);
    if (req.query.error || !req.query.code) return res.redirect(303, f.user_id ? '/painel/seguranca#entrar' : '/entrar');
    let p, token;
    try {
      const body = new URLSearchParams({client_id: P.id(), client_secret: P.secret(), grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri(name)});
      if (P.pkce) body.set('code_verifier', f.data.verifier);
      const t = await fetch(P.token, {method: 'POST', body, headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(15000)}).then(r => r.json());
      if (!t.access_token) throw new Error(t.error_description || t.error || 'sem token');
      token = t.access_token;
      p = P.profile(await fetch(P.me, {headers: {Authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(15000)}).then(r => r.json()));
      if (!p.subject) throw new Error('sem id');
    } catch (e) { return fail(`O ${P.name} não confirmou o login (${String(e.message).slice(0, 80)}). Tente de novo.`, 502); }
    if (name === 'discord') S.dcJoin(p.subject, token); // joins the Kukylink server so the bot can send DMs

    const known = db.prepare('SELECT user_id FROM identities WHERE provider=? AND subject=?').get(name, p.subject);
    // Linking from the Security page.
    if (f.user_id) {
      if (known && known.user_id !== f.user_id) return fail(`Essa conta do ${P.name} já está ligada a outra conta Kukylink.`, 409);
      linkIdentity(f.user_id, name, p);
      S.auditSec(f.user_id, name + '_ligado', p.email || p.username);
      S.notify(S.getUserSec(f.user_id), `Kukylink: ${P.name} ligado à sua conta`, `Agora dá para entrar na sua conta com o ${P.name} (${p.email || p.username}).\nSe não foi você, desligue em ${BASE}/painel/seguranca e troque sua senha.`);
      return res.redirect(303, `/painel/seguranca?m=${name}-ligado#entrar`);
    }
    let uid = known?.user_id, fresh = false;
    if (!uid) {
      if (!p.email || !p.verified) return fail(`Sua conta do ${P.name} não tem um e-mail confirmado. Confirme o e-mail lá ou entre com e-mail e senha.`);
      const byEmail = db.prepare('SELECT id FROM users WHERE email=?').get(p.email);
      if (byEmail) uid = byEmail.id; // same verified e-mail, same person
      else {
        if (signup !== 'open') return fail('O cadastro é só por convite. Crie a conta com o código de convite e depois ligue o ' + P.name + ' na página Segurança.', 403);
        uid = randomUUID(); fresh = true;
        db.prepare('INSERT INTO users(id,email,name,pass,is_admin,disabled,created_at) VALUES(?,?,?,?,0,0,?)')
          .run(uid, p.email, String(p.name || p.email.split('@')[0]).slice(0, 60), hashPassword(b64url(randomBytes(24))), now());
        db.prepare('UPDATE users SET has_password=0, email_verified=1 WHERE id=?').run(uid);
        audit(uid, null, 'conta_criada', 'com ' + P.name, 'ok');
      }
      linkIdentity(uid, name, p);
      if (!fresh) S.notify(S.getUserSec(uid), `Kukylink: ${P.name} ligado à sua conta`, `Sua conta foi ligada ao ${P.name} (${p.email}) porque o e-mail é o mesmo. Agora dá para entrar com ele.\nSe não foi você, desligue em ${BASE}/painel/seguranca e troque sua senha.`);
    } else linkIdentity(uid, name, p);
    if (db.prepare('SELECT disabled FROM users WHERE id=?').get(uid)?.disabled) return fail('Esta conta está desativada. Fale com o suporte.', 403);
    if (p.verified && p.email) db.prepare('UPDATE users SET email_verified=1 WHERE id=? AND email=?').run(uid, p.email);
    if (fresh) { startSession(res, uid); return res.redirect(303, f.data.next === '/painel' ? '/painel/seguranca?m=novo' : f.data.next); }
    loginAs(req, res, uid, f.data.next, 'com ' + P.name);
  });

  app.post('/painel/seguranca/desligar/:provider', requireUser, checkCsrf, (req, res) => {
    const name = req.params.provider, P = PROVIDERS[name];
    if (!P) return res.redirect(303, '/painel/seguranca');
    const m = loginMethods(req.user.id);
    if (!m[name]) return res.redirect(303, '/painel/seguranca#entrar');
    if (!Object.entries(m).some(([k, v]) => v && k !== name)) return res.redirect(303, '/painel/seguranca?m=ultimo-metodo#entrar');
    db.prepare('DELETE FROM identities WHERE user_id=? AND provider=?').run(req.user.id, name);
    if (name === 'discord') db.prepare('UPDATE users SET discord_id=NULL, discord_name=NULL, notify_discord=0 WHERE id=?').run(req.user.id);
    S.auditSec(req.user.id, name + '_desligado');
    S.notify(S.getUserSec(req.user.id), `Kukylink: ${P.name} desligado da sua conta`, `O login com ${P.name} foi desligado da sua conta.\nSe não foi você, troque sua senha agora em ${BASE}/painel/seguranca`);
    res.redirect(303, `/painel/seguranca?m=${name}-desligado#entrar`);
  });

  // ---------- one-time code by WhatsApp or Discord ----------
  const opts = () => ({whatsapp: S.waReady(), discord: S.dcReady()});
  app.get('/entrar/codigo', (req, res) => res.send(codeLoginPage({...opts(), next: safeNext(req.query.voltar)})));
  app.post('/entrar/codigo', async (req, res) => {
    const raw = String(req.body.contato || '').trim(), next = safeNext(req.body.voltar);
    const again = (error, status = 400) => res.status(status).send(codeLoginPage({...opts(), next, contato: raw, error}));
    if (limited('codelogin:' + req.ip, 10, 900e3) || limited('codelogin:' + raw.toLowerCase(), 4, 900e3)) return again('Muitos pedidos. Espere 15 minutos.', 429);
    const isPhone = /^[\d\s()+.-]{8,}$/.test(raw);
    let channel, target, u;
    if (isPhone) {
      const ph = S.normPhone(raw);
      if (!ph) return again('Número inválido. Use DDD + número, ex.: (11) 91234-5678.');
      if (!S.waReady()) return again('Entrar pelo WhatsApp está indisponível agora. Use outra forma de entrar.', 503);
      channel = 'phone'; target = ph;
      u = db.prepare('SELECT id FROM users WHERE phone=? AND phone_verified=1 AND disabled=0').get(ph);
    } else {
      const name = raw.replace(/^@/, '').toLowerCase();
      if (!/^[a-z0-9_.]{2,32}$/.test(name)) return again('Digite o número do WhatsApp com DDD ou o seu usuário do Discord.');
      if (!S.dcReady()) return again('Entrar pelo Discord está indisponível agora. Use outra forma de entrar.', 503);
      u = db.prepare('SELECT id, discord_id FROM users WHERE discord_name=? AND discord_id IS NOT NULL AND disabled=0').get(name);
      channel = 'discord'; target = u?.discord_id;
    }
    // Same answer whether or not the contact belongs to an account.
    if (u) { try { await S.sendOtp({userId: u.id, purpose: 'login_code', channel, target}); } catch (e) { return again(e.message, 502); } }
    newFlow(res, 'code', 'code', u?.id || null, {channel, next, how: channel === 'phone' ? 'com código pelo WhatsApp' : 'com código pelo Discord'});
    res.send(codeLoginPage({...opts(), next, sent: channel === 'phone' ? 'WhatsApp' : 'Discord'}));
  });
  app.post('/entrar/codigo/confirmar', (req, res) => {
    const f = getFlow(req, 'code', 'code');
    if (!f) return res.status(400).send(codeLoginPage({...opts(), error: 'O código expirou. Peça um novo.'}));
    const sent = f.data.channel === 'phone' ? 'WhatsApp' : 'Discord';
    db.prepare('UPDATE login_flows SET attempts=attempts+1 WHERE id=?').run(f.id);
    if (f.attempts >= 5) { dropFlow(res, 'code', f); return res.status(429).send(codeLoginPage({...opts(), error: 'Muitas tentativas. Peça um novo código.'})); }
    const r = f.user_id ? S.checkOtp({userId: f.user_id, purpose: 'login_code', channel: f.data.channel, code: req.body.codigo}) : {ok: false, error: 'Código incorreto.'};
    if (!r.ok) return res.status(401).send(codeLoginPage({...opts(), sent, error: r.error}));
    dropFlow(res, 'code', f);
    loginAs(req, res, f.user_id, safeNext(f.data.next), f.data.how);
  });
}
