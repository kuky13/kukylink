// Site side of Drippy: the admin panel /drippy, /comunidade, /novidades, the knowledge base the AI answers from,
// the update card posted on Discord after each important release and the Pro/Infinito roles.
// Talks to drippy/brain.mjs (AI) and discord/dc.mjs (bot), both local services with their own tokens.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {db, audit} from './db.mjs';
import {requireUser, requireAdmin, checkCsrf, BASE} from './session.mjs';
import {dcCall, dcStatus} from './security.mjs';
import {getSetting, setSetting} from './traffic.mjs';
import {VERSION} from './version.mjs';
import * as P from './plans.mjs';
import * as V from './views.mjs';
import * as D from './views-drippy.mjs';

const BRAIN = (process.env.DRIPPY_URL || 'http://127.0.0.1:18792').replace(/\/$/, '');
const BRAIN_TOKEN = process.env.DRIPPY_TOKEN_FILE || '/var/lib/drippybot/token';
const brainToken = () => { try { return fs.readFileSync(BRAIN_TOKEN, 'utf8').trim(); } catch { return null; } };
export async function brain(method, p, body, timeout = 8000) {
  const t = brainToken();
  if (!t) throw new Error('O cérebro da Drippy (drippybot) não está instalado neste servidor.');
  const r = await fetch(BRAIN + p, {method, signal: AbortSignal.timeout(timeout), headers: {Authorization: 'Bearer ' + t, 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'drippybot HTTP ' + r.status);
  return j;
}

// ---------- CHANGELOG ----------
const CHANGELOG = fileURLToPath(new URL('../CHANGELOG.md', import.meta.url));
const vnum = v => v.split('.').map(Number);
const cmp = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
export function changelog() {
  let txt = ''; try { txt = fs.readFileSync(CHANGELOG, 'utf8'); } catch { return []; }
  const out = [];
  for (const block of txt.split(/^## /m).slice(1)) {
    const lines = block.split('\n'), head = lines[0];
    const m = /^(\d+\.\d+\.\d+)(.*)$/.exec(head.trim()); if (!m) continue;
    const e = {version: m[1], important: /importante/i.test(m[2]), date: (/(\d{2}\/\d{2}\/\d{4})/.exec(m[2]) || [])[1] || '', title: '', items: [], forWho: ''};
    for (const l of lines.slice(1)) {
      if (l.startsWith('### ')) e.title = l.slice(4).trim();
      else if (/^[-*] /.test(l)) e.items.push(l.slice(2).trim());
      else if (/^Para quem usa:/i.test(l)) e.forWho = l.replace(/^Para quem usa:\s*/i, '').trim();
    }
    out.push(e);
  }
  return out.sort((a, b) => cmp(b.version, a.version));
}
const isBig = (v, last) => !last || vnum(v)[0] !== vnum(last)[0] || vnum(v)[1] !== vnum(last)[1];

// Posts the card for this version if it is important and was not posted yet. Small fixes wait for the next card.
export async function announceIfNeeded({force = false} = {}) {
  const all = changelog(), cur = all.find(e => e.version === VERSION);
  if (!cur) return {skipped: 'sem nota no CHANGELOG'};
  const last = getSetting('announced_version');
  if (last === VERSION && !force) return {skipped: 'já postado'};
  if (!force && !cur.important && !isBig(VERSION, last)) return {skipped: 'correção pequena'};
  const fixes = all.filter(e => e.version !== VERSION && cmp(e.version, VERSION) < 0 && (!last || cmp(e.version, last) > 0)).flatMap(e => e.items);
  let phrase = '';
  try { phrase = (await brain('POST', '/chat', {kind: 'update', user: {id: 'sys', name: 'sistema'}, text: `${cur.title}\n${cur.items.join('\n')}`}, 150e3)).reply || ''; } catch {}
  const r = await dcCall('POST', '/announce', {version: VERSION, title: cur.title, items: cur.items, fixes, forWho: cur.forWho, phrase, base: BASE,
    url: 'https://github.com/kuky13/kukylink/blob/main/CHANGELOG.md'}, 30000);
  setSetting('announced_version', VERSION);
  return r;
}

// ---------- knowledge base: what Drippy knows about Kukylink ----------
const text = html => String(html).replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<(br|\/p|\/li|\/h[1-6]|\/tr|\/div)[^>]*>/gi, '\n').replace(/<li[^>]*>/gi, '• ')
  .replace(/<[^>]+>/g, '').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
const main = html => (/<main[^>]*>([\s\S]*?)<\/main>/.exec(html) || [, html])[1];
export function knowledge() {
  const parts = [
    ['O Kukylink', `Site: ${BASE}. Versão atual: ${VERSION}. Comunidade no Discord: ${getSetting('discord_invite') || BASE + '/comunidade'}. Suporte pelo site: ${BASE}/suporte. Planos: ${BASE}/planos. Guia: ${BASE}/guia. Baixar o app: ${BASE}/baixar.`],
    ['Guia para iniciantes', text(main(V.guidePage(null)))],
    ['Planos e preços', text(main(V.plansPage({user: null, t: null, used: 0, left: P.infinitoLeft()})))],
    ['Novidades recentes', changelog().slice(0, 5).map(e => `v${e.version} ${e.title}: ${e.items.join('; ')}`).join('\n')],
    ['Termos de uso (resumo do texto oficial)', text(main(V.termsPage(null))).split('Terms of use (English)')[0]],
    ['Privacidade (texto oficial)', text(main(V.privacyPage(null))).split('Privacy policy (English)')[0]]
  ];
  return parts.map(([t, b]) => `## ${t}\n${b}`).join('\n\n');
}
export async function pushKnowledge() { await brain('POST', '/conhecimento', {text: knowledge()}); }

// ---------- Discord roles for paid plans ----------
export async function syncRoles(uid) {
  const u = db.prepare('SELECT discord_id FROM users WHERE id=?').get(uid);
  if (!u?.discord_id) return;
  const t = P.tier(uid);
  try { await dcCall('POST', '/roles', {user: u.discord_id, pro: t.pro && t.kind !== 'admin', infinito: t.kind === 'infinito'}); } catch {}
}

export function startDrippy() {
  const tick = async () => {
    try { await pushKnowledge(); } catch {}
    try { await announceIfNeeded(); } catch {}
    // version number in the name of #atualizações (every release, small ones too)
    if (getSetting('channel_version') !== VERSION) {
      try { const r = await dcCall('POST', '/version', {version: VERSION}); if (r?.ok) setSetting('channel_version', VERSION); } catch {}
    }
  };
  setTimeout(tick, 20e3).unref();
  setInterval(tick, 600e3).unref();
  // once after start: roles of everyone with Discord connected (plans may have expired meanwhile)
  setTimeout(async () => { for (const u of db.prepare('SELECT id FROM users WHERE discord_id IS NOT NULL').all()) await syncRoles(u.id); }, 60e3).unref();
  setInterval(async () => { for (const u of db.prepare('SELECT id FROM users WHERE discord_id IS NOT NULL').all()) await syncRoles(u.id); }, 6 * 3600e3).unref();
}

// ---------- routes ----------
export function mountDrippy(app) {
  const flashes = new Map();
  const back = (req, res, msg, ok = true) => { flashes.set(req.csrf, {msg, ok}); res.redirect(303, '/drippy'); };
  app.get('/drippy', requireUser, requireAdmin, async (req, res) => {
    const f = flashes.get(req.csrf); flashes.delete(req.csrf);
    let b = null, bErr = null, bible = '', tickets = [];
    try { b = await brain('GET', '/status'); bible = (await brain('GET', '/biblia')).text; } catch (e) { bErr = e.message; }
    const dc = await dcStatus();
    try { tickets = (await dcCall('GET', '/tickets')).tickets; } catch {}
    if (dc.community?.invite && dc.community.invite !== getSetting('discord_invite')) setSetting('discord_invite', dc.community.invite);
    res.send(D.drippyPage({user: req.user, csrf: req.csrf, b, bErr, bible, dc, tickets, flash: f, announced: getSetting('announced_version'), version: VERSION, cl: changelog()[0]}));
  });
  app.post('/drippy/config', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    const x = req.body, n = v => Number(String(v ?? '').trim() || 0);
    try {
      await brain('POST', '/config', {backend: x.backend, model: x.model_custom?.trim() || x.model || '', effort: x.effort, channel: x.channel, paused: x.paused === '1',
        concurrency: n(x.concurrency), limits: {perUserHour: n(x.perUserHour), perUserDay: n(x.perUserDay), totalDay: n(x.totalDay), maxChars: n(x.maxChars)},
        api: {url: x.api_url || '', model: x.api_model || ''}});
      if (x.api_key?.trim()) await brain('POST', '/api-key', {key: x.api_key.trim()});
      audit(req.user.id, null, 'drippy_config', x.backend + ' ' + (x.model_custom || x.model || ''), 'ok');
      back(req, res, 'Configurações da Drippy salvas.');
    } catch (e) { back(req, res, e.message, false); }
  });
  app.post('/drippy/biblia', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try { await brain('POST', '/biblia', {text: String(req.body.biblia || '')}); audit(req.user.id, null, 'drippy_biblia', '', 'ok'); back(req, res, 'Bíblia da Drippy salva. Ela já fala assim na próxima mensagem.'); }
    catch (e) { back(req, res, e.message, false); }
  });
  app.post('/drippy/testar', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try {
      const r = await brain('POST', '/chat', {kind: 'test', user: {id: 'admin', name: req.user.name}, text: String(req.body.texto || 'Oi Drippy!').slice(0, 1500)}, 150e3);
      back(req, res, `Drippy (${Math.round((r.ms || 0) / 100) / 10}s): ${r.reply}`);
    } catch (e) { back(req, res, 'Falhou: ' + e.message, false); }
  });
  app.post('/drippy/montar', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try {
      const r = await dcCall('POST', '/setup', {base: BASE}, 180e3);
      if (r.invite) setSetting('discord_invite', r.invite);
      audit(req.user.id, null, 'drippy_montar_servidor', '', 'ok');
      back(req, res, r.log?.length ? 'Servidor pronto. Feito agora: ' + r.log.join(', ') + '.' : 'Servidor já estava completo. Nada mudou.');
    } catch (e) { back(req, res, 'Não deu para montar: ' + e.message, false); }
  });
  app.post('/drippy/anunciar', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try { const r = await announceIfNeeded({force: true}); back(req, res, r.skipped ? 'Nada postado: ' + r.skipped : `Card da versão ${VERSION} postado em #atualizações.`); }
    catch (e) { back(req, res, 'Não deu para postar: ' + e.message, false); }
  });
  app.post('/drippy/tickets/:id', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    try { await dcCall('POST', '/tickets/' + req.params.id, {action: req.body.acao, text: req.body.texto}); back(req, res, 'Feito no ticket.'); }
    catch (e) { back(req, res, e.message, false); }
  });
  app.get('/comunidade', (req, res) => res.send(D.communityPage({user: req.user && req.user.age === 'ok' ? req.user : null, invite: getSetting('discord_invite')})));
  app.get('/novidades', (req, res) => res.send(D.newsPage({user: req.user && req.user.age === 'ok' ? req.user : null, list: changelog(), invite: getSetting('discord_invite')})));
}
