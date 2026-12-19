// OAuth 2.1 authorization server for MCP clients (claude.ai, ChatGPT, Claude Code...).
// RFC 8414 metadata, RFC 9728 protected-resource metadata, RFC 7591 dynamic registration, PKCE S256 only.
import {createHash, timingSafeEqual} from 'node:crypto';
import {db, hash, secret, now, randomUUID, audit} from './db.mjs';
import {BASE, limited} from './session.mjs';
import {consentPage, loginPage, errorPage} from './views.mjs';
import {notify, getUserSec} from './security.mjs';

const ACCESS_TTL = 3600e3, REFRESH_TTL = 60 * 864e5, CODE_TTL = 120e3;
export const RESOURCE = BASE + '/mcp';
const RESOURCES = [RESOURCE, BASE + '/mcp/avancado'];
export const metadataUrlFor = path => BASE + '/.well-known/oauth-protected-resource' + (path === '/mcp/avancado' ? '/mcp/avancado' : '/mcp');
// RFC 8707: a client may name the resource it wants a token for; it must be one of ours.
const okResource = r => !r || r === BASE || r === BASE + '/' || RESOURCES.includes(r.replace(/\/$/, ''));

const asMeta = () => ({
  issuer: BASE,
  authorization_endpoint: BASE + '/oauth/authorize',
  token_endpoint: BASE + '/oauth/token',
  registration_endpoint: BASE + '/oauth/register',
  revocation_endpoint: BASE + '/oauth/revoke',
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
  scopes_supported: ['mcp'],
  authorization_response_iss_parameter_supported: true,
  service_documentation: BASE + '/',
  op_policy_uri: BASE + '/privacidade',
  op_tos_uri: BASE + '/termos'
});
const prMeta = resource => ({resource, authorization_servers: [BASE], scopes_supported: ['mcp'], bearer_methods_supported: ['header'],
  resource_name: 'Kukylink', resource_documentation: BASE + '/', resource_policy_uri: BASE + '/privacidade', resource_tos_uri: BASE + '/termos'});

function okRedirect(u) {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.protocol === 'https:') return true;
    if (x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname)) return true;
    // Native apps (custom schemes such as cursor://)
    return /^[a-z][a-z0-9+.-]*:$/.test(x.protocol) && !['javascript:', 'data:', 'file:', 'http:', 'vbscript:'].includes(x.protocol);
  } catch { return false; }
}
// Loopback redirects may use any port (RFC 8252 §7.3).
function redirectMatches(registered, given) {
  if (registered.includes(given)) return true;
  try {
    const g = new URL(given);
    if (g.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(g.hostname)) return false;
    return registered.some(r => { const x = new URL(r); return x.protocol === 'http:' && x.hostname === g.hostname && x.pathname === g.pathname; });
  } catch { return false; }
}

const oauthErr = (res, status, error, description) => res.status(status).json({error, error_description: description});
const client = id => {
  const c = id && db.prepare('SELECT * FROM oauth_clients WHERE id=?').get(String(id));
  return c ? {...c, redirect_uris: JSON.parse(c.redirect_uris)} : null;
};

function issueTokens(clientId, userId, scope) {
  const access = 'dra_' + secret(), refresh = 'drr_' + secret();
  const ins = db.prepare('INSERT INTO oauth_tokens VALUES(?,?,?,?,?,?,?)');
  ins.run(hash(access), 'access', clientId, userId, scope, now(), now() + ACCESS_TTL);
  ins.run(hash(refresh), 'refresh', clientId, userId, scope, now(), now() + REFRESH_TTL);
  return {access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: scope || 'mcp'};
}

// Resolves a Bearer token (OAuth access token or personal API token) to a user.
// last_used is shown with minute precision: write it at most once a minute per key instead of on every request.
const lastUsedWritten = new Map();
export function bearerUser(req) {
  const m = /^Bearer\s+(\S{20,200})$/i.exec(req.get('authorization') || '');
  if (!m) return null;
  const h = hash(m[1]);
  let row = db.prepare(`SELECT u.id, u.email, u.name, u.is_admin FROM oauth_tokens t JOIN users u ON u.id=t.user_id
    WHERE t.token=? AND t.kind='access' AND t.expires_at>? AND u.disabled=0 AND u.minor=0`).get(h, now());
  if (!row) {
    row = db.prepare('SELECT u.id, u.email, u.name, u.is_admin, t.id tid, t.full FROM api_tokens t JOIN users u ON u.id=t.user_id WHERE t.token=? AND u.disabled=0 AND u.minor=0').get(h);
    if (row && now() - (lastUsedWritten.get(row.tid) || 0) > 60e3) { lastUsedWritten.set(row.tid, now()); db.prepare('UPDATE api_tokens SET last_used=? WHERE id=?').run(now(), row.tid); }
  }
  return row ? {id: row.id, email: row.email, name: row.name, admin: !!row.is_admin, full: !!row.full} : null;
}

export function mountOAuth(app) {
  app.get(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration'], (_q, r) => r.json(asMeta()));
  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_q, r) => r.json(prMeta(RESOURCE)));
  app.get('/.well-known/oauth-protected-resource/mcp/avancado', (_q, r) => r.json(prMeta(BASE + '/mcp/avancado')));

  app.post('/oauth/register', (req, res) => {
    if (limited('reg:' + req.ip, 30, 3600e3)) return oauthErr(res, 429, 'slow_down', 'Muitos registros.');
    const b = req.body || {};
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
    if (!uris.length || uris.length > 10 || !uris.every(okRedirect)) return oauthErr(res, 400, 'invalid_redirect_uri', 'redirect_uris inválidos.');
    const method = b.token_endpoint_auth_method || 'none';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) return oauthErr(res, 400, 'invalid_client_metadata', 'Método de autenticação não suportado.');
    const id = 'drc_' + randomUUID().replaceAll('-', ''), sec = method === 'none' ? null : secret();
    const name = String(b.client_name || new URL(uris[0]).hostname || 'Cliente MCP').slice(0, 80);
    db.prepare('INSERT INTO oauth_clients VALUES(?,?,?,?,?)').run(id, sec ? hash(sec) : null, name, JSON.stringify(uris), now());
    res.status(201).json({
      client_id: id, ...(sec ? {client_secret: sec, client_secret_expires_at: 0} : {}), client_id_issued_at: Math.floor(now() / 1000),
      client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      token_endpoint_auth_method: method
    });
  });

  // Validates the authorization request; returns {c, p} or sends an error.
  function validate(req, res, p) {
    const c = client(p.client_id);
    if (!c) { res.status(400).send(errorPage('Aplicativo desconhecido', 'Esse aplicativo não está registrado. Tente conectar de novo a partir dele.')); return null; }
    if (!p.redirect_uri || !redirectMatches(c.redirect_uris, p.redirect_uri)) { res.status(400).send(errorPage('Endereço de retorno inválido', 'O aplicativo enviou um endereço de retorno que não foi registrado.')); return null; }
    const back = (error, d) => { const u = new URL(p.redirect_uri); u.searchParams.set('error', error); if (d) u.searchParams.set('error_description', d); if (p.state) u.searchParams.set('state', p.state); u.searchParams.set('iss', BASE); res.redirect(303, u.href); return null; };
    if (p.response_type !== 'code') return back('unsupported_response_type');
    if (!okResource(p.resource)) return back('invalid_target', 'resource desconhecido');
    if (!p.code_challenge || p.code_challenge_method !== 'S256') return back('invalid_request', 'PKCE S256 obrigatório');
    return {c};
  }
  const params = src => Object.fromEntries(['client_id', 'redirect_uri', 'response_type', 'state', 'scope', 'code_challenge', 'code_challenge_method', 'resource']
    .map(k => [k, typeof src[k] === 'string' ? src[k] : '']));

  app.get('/oauth/authorize', (req, res) => {
    const p = params(req.query), v = validate(req, res, p);
    if (!v) return;
    if (!req.user) return res.send(loginPage({next: req.originalUrl, note: `Entre para conectar <b>${esc(v.c.name)}</b> aos seus computadores.`}));
    if (req.user.age !== 'ok') return res.redirect(303, '/idade?voltar=' + encodeURIComponent(req.originalUrl));
    res.send(consentPage({user: req.user, csrf: req.csrf, client: v.c, params: p, redirectHost: safeHost(p.redirect_uri)}));
  });

  app.post('/oauth/authorize', (req, res) => {
    if (!req.user || req.user.age !== 'ok' || req.body?._csrf !== req.csrf) return res.status(403).send(errorPage('Sessão expirada', 'Volte ao aplicativo e tente conectar de novo.'));
    const p = params(req.body), v = validate(req, res, p);
    if (!v) return;
    const u = new URL(p.redirect_uri);
    if (req.body.decision !== 'allow') {
      u.searchParams.set('error', 'access_denied'); if (p.state) u.searchParams.set('state', p.state); u.searchParams.set('iss', BASE);
      return res.redirect(303, u.href);
    }
    const code = secret();
    db.prepare('INSERT INTO oauth_codes VALUES(?,?,?,?,?,?,?)').run(hash(code), v.c.id, req.user.id, p.redirect_uri, p.code_challenge, p.scope || 'mcp', now() + CODE_TTL);
    audit(req.user.id, null, 'conexao_autorizada', v.c.name, 'ok');
    notify(getUserSec(req.user.id), 'Kukylink: nova IA conectada', `O aplicativo "${v.c.name}" recebeu acesso aos computadores da sua conta.\nSe não foi você, revogue a conexão no painel (${BASE}/painel) e troque sua senha.`);
    u.searchParams.set('code', code); if (p.state) u.searchParams.set('state', p.state);
    u.searchParams.set('iss', BASE);
    res.redirect(303, u.href);
  });

  function authClient(req) {
    let id = req.body?.client_id, sec = req.body?.client_secret;
    const basic = /^Basic\s+(.+)$/i.exec(req.get('authorization') || '');
    if (basic) { const [a, b] = Buffer.from(basic[1], 'base64').toString().split(':'); id = decodeURIComponent(a || ''); sec = decodeURIComponent(b || ''); }
    const c = client(id);
    if (!c) return null;
    if (c.secret) {
      if (!sec) return null;
      const a = Buffer.from(c.secret), b = Buffer.from(hash(String(sec)));
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    }
    return c;
  }

  app.post('/oauth/token', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (limited('tok:' + req.ip, 120, 60e3)) return oauthErr(res, 429, 'slow_down', 'Muitas requisições.');
    const c = authClient(req);
    if (!c) return oauthErr(res, 401, 'invalid_client', 'Cliente inválido.');
    const b = req.body || {};
    if (!okResource(typeof b.resource === 'string' ? b.resource : '')) return oauthErr(res, 400, 'invalid_target', 'resource desconhecido.');
    if (b.grant_type === 'authorization_code') {
      const row = db.prepare('SELECT * FROM oauth_codes WHERE code=?').get(hash(String(b.code || '')));
      if (row) db.prepare('DELETE FROM oauth_codes WHERE code=?').run(row.code);
      if (!row || row.client_id !== c.id || row.expires_at < now()) return oauthErr(res, 400, 'invalid_grant', 'Código inválido ou expirado.');
      if (b.redirect_uri && b.redirect_uri !== row.redirect_uri) return oauthErr(res, 400, 'invalid_grant', 'redirect_uri diferente.');
      const verifier = String(b.code_verifier || '');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (verifier.length < 43 || challenge !== row.challenge) return oauthErr(res, 400, 'invalid_grant', 'PKCE inválido.');
      return res.json(issueTokens(c.id, row.user_id, row.scope));
    }
    if (b.grant_type === 'refresh_token') {
      const h = hash(String(b.refresh_token || ''));
      const row = db.prepare(`SELECT t.* FROM oauth_tokens t JOIN users u ON u.id=t.user_id WHERE t.token=? AND t.kind='refresh' AND u.disabled=0 AND u.minor=0`).get(h);
      if (!row || row.client_id !== c.id || row.expires_at < now()) return oauthErr(res, 400, 'invalid_grant', 'Refresh token inválido.');
      db.prepare('DELETE FROM oauth_tokens WHERE token=?').run(h); // rotation
      return res.json(issueTokens(c.id, row.user_id, row.scope));
    }
    oauthErr(res, 400, 'unsupported_grant_type', 'grant_type não suportado.');
  });

  app.post('/oauth/revoke', (req, res) => {
    const c = authClient(req);
    if (c) db.prepare('DELETE FROM oauth_tokens WHERE token=? AND client_id=?').run(hash(String(req.body?.token || '')), c.id);
    res.sendStatus(200);
  });
}

const safeHost = u => { try { return new URL(u).host || new URL(u).protocol; } catch { return '?'; } };
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
