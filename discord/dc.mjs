// Kukylink Discord bot: a small local service that keeps the bot online and sends one-time codes and
// security notices by direct message. Same design as whatsapp/wa.mjs: listens only on 127.0.0.1 and
// requires a bearer token. The bot token comes from the main server (admin page) through POST /config.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ActivityType, Events} from 'discord.js';
import {community} from './community.mjs';

const DIR = process.env.DC_DIR || '/var/lib/kukylink-dc';
const PORT = Number(process.env.DC_PORT || 18791);
const TOKEN_FILE = path.join(DIR, 'token'), CONF_FILE = path.join(DIR, 'bot.json');
fs.mkdirSync(DIR, {recursive: true, mode: 0o700});
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, randomBytes(32).toString('base64url'), {mode: 0o600});
const TOKEN = Buffer.from(fs.readFileSync(TOKEN_FILE, 'utf8').trim());
const ORANGE = 0xff6a00;
// Drippy's look: avatar and banner change by themselves about every other day, at a random hour.
const LOOK = path.join(path.dirname(new URL(import.meta.url).pathname), 'look'), LOOK_FILE = path.join(DIR, 'look.json');
const readLook = () => { try { return JSON.parse(fs.readFileSync(LOOK_FILE, 'utf8')); } catch { return {}; } };

let client = null, state = 'unconfigured', lastError = null, conf = null, limitedIntents = false, siteBase = '';
const sentLog = [];
const readConf = () => { try { return JSON.parse(fs.readFileSync(CONF_FILE, 'utf8')); } catch { return null; } };

async function start() {
  await stop();
  conf = readConf();
  if (!conf?.token) { state = 'unconfigured'; return; }
  state = 'connecting'; lastError = null;
  // Message Content and Server Members are privileged: they must be switched on in the Developer Portal. Without them
  // the bot still runs (codes, notices, buttons, tickets) and Drippy answers when mentioned.
  const base = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages];
  const c = new Client({intents: limitedIntents ? base : [...base, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildMembers]});
  client = c;
  c.once('clientReady', () => {
    if (c !== client) return;
    state = 'open';
    c.user.setPresence({activities: [{name: 'Kukylink', type: ActivityType.Custom, state: '🧡 Drippy de plantão no Kukylink'}], status: 'online'});
    setTimeout(() => lookTick().catch(() => {}), 30e3);
  });
  c.on(Events.MessageCreate, m => com.onMessage(m).catch(e => console.error('message', e.message)));
  c.on(Events.InteractionCreate, i => com.onInteraction(i));
  c.on(Events.GuildMemberAdd, m => com.onMemberAdd(m).catch(() => {}));
  c.on('error', e => { lastError = String(e?.message || e); });
  c.on('shardDisconnect', () => { if (c === client) state = 'connecting'; });
  c.on('shardResume', () => { if (c === client) state = 'open'; });
  try { await c.login(conf.token); }
  catch (e) {
    if (!limitedIntents && /disallowed intents|4014/i.test(String(e?.message || e) + (e?.code || ''))) { limitedIntents = true; client = null; try { await c.destroy(); } catch {} return start(); }
    if (c === client) { state = 'error'; lastError = /TOKEN_INVALID|invalid token/i.test(String(e)) ? 'Token do bot inválido.' : String(e?.message || e); client = null; } }
}
async function stop() { const c = client; client = null; try { await c?.destroy(); } catch {} }

async function changeLook() {
  if (state !== 'open' || !client?.user) throw Object.assign(new Error('O bot do Discord não está online.'), {status: 503});
  const ls = d => { try { return fs.readdirSync(path.join(LOOK, d)).filter(f => /\.(jpe?g|png|webp)$/.test(f)); } catch { return []; } };
  const avatars = ls('avatar'), banners = ls('banner'), lk = readLook();
  if (!avatars.length) throw new Error('Sem imagens em discord/look/avatar.');
  const pool = avatars.filter(f => f !== lk.avatar), avatar = pool[Math.floor(Math.random() * pool.length)] || avatars[0];
  // the banner shows another pose and another background than the avatar, so the profile does not look copied
  const [pose, bg] = avatar.replace(/\.\w+$/, '').split('--'), BG = {'01-Selfie': '01', '04-Turquesa': '02', '03-Violeta': '03', '05-Laranja': '04', '02-Cobalto': '05', '09-Coral': '06', '10-Aurora': '07', '07-Lua': '08', '08-Nebulosa': '09', '06-Saturno': '10'};
  const other = banners.filter(f => !f.includes(pose) && !f.startsWith(BG[bg] + '-') && f !== lk.banner);
  const bpool = other.length ? other : banners.filter(f => !f.includes(pose));
  const banner = bpool[Math.floor(Math.random() * bpool.length)];
  await client.user.setAvatar(fs.readFileSync(path.join(LOOK, 'avatar', avatar)));
  if (banner) await new Promise(r => setTimeout(r, 3000)).then(() => client.user.setBanner(fs.readFileSync(path.join(LOOK, 'banner', banner)))).catch(e => console.error('banner', e.message));
  // next change: between 20 and 44 hours from now (some days yes, some days no)
  const next = Date.now() + (20 + Math.random() * 24) * 3600e3;
  fs.writeFileSync(LOOK_FILE, JSON.stringify({avatar, banner, at: Date.now(), next}), {mode: 0o600});
  return {avatar, banner, next};
}
async function lookTick() {
  const lk = readLook();
  if (lk.next && Date.now() < lk.next) return;
  try { await changeLook(); }
  catch (e) { console.error('look', e.message); fs.writeFileSync(LOOK_FILE, JSON.stringify({...lk, next: Date.now() + 3600e3}), {mode: 0o600}); }
}
setInterval(() => lookTick().catch(() => {}), 1800e3).unref();

function guild() { return conf?.guild ? client?.guilds.cache.get(conf.guild) : null; }
const com = community({dir: DIR, getClient: () => client, getGuild: guild, base: () => siteBase});

async function send(b) {
  if (state !== 'open' || !client) throw Object.assign(new Error('O bot do Discord não está online.'), {status: 503});
  const now = Date.now();
  while (sentLog.length && sentLog[0] < now - 60e3) sentLog.shift();
  if (sentLog.length >= 30) throw Object.assign(new Error('Limite de envios por minuto atingido.'), {status: 429});
  if (!/^\d{15,22}$/.test(String(b.user))) throw Object.assign(new Error('Usuário inválido.'), {status: 400});
  const user = await client.users.fetch(String(b.user)).catch(() => null);
  if (!user) throw Object.assign(new Error('Usuário do Discord não encontrado.'), {status: 404});
  const base = /^https?:\/\/[^\s]+$/.test(String(b.base || '')) ? String(b.base).replace(/\/$/, '') : null;
  const footer = {text: `Kukylink${/^\d+\.\d+\.\d+$/.test(String(b.version)) ? ' v' + b.version : ''} · mensagem automática de segurança`};
  const e = new EmbedBuilder().setColor(ORANGE).setFooter(footer).setTimestamp();
  if (base) e.setAuthor({name: 'Kukylink', iconURL: base + '/static/icon.png', url: base}).setThumbnail(base + '/static/icon.png');
  const title = String(b.title || '').slice(0, 200), text = String(b.text || '').slice(0, 1500);
  const link = (label, url, emoji) => { const x = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url); if (emoji) x.setEmoji(emoji); return x; };
  const unix = Math.floor(now / 1000);
  try {
    if (b.kind === 'code' && /^\d{4,8}$/.test(String(b.code))) {
      // The message text is the code alone: the phone notification shows it and "Copiar texto" copies exactly the code.
      const ttl = Math.min(Math.max(Number(b.ttlMin) || 10, 1), 60), exp = unix + ttl * 60;
      e.setTitle('🔐 ' + (title || 'Seu código de verificação'))
        .setDescription(`## \`${b.code}\`\n**Como copiar:** no celular, toque e segure a mensagem de cima e escolha **Copiar texto**. No computador, dê dois cliques no código.`)
        .addFields({name: '⏱️ Vale até', value: `<t:${exp}:t> (<t:${exp}:R>)`, inline: true}, {name: '🛡️ Segurança', value: 'Ninguém do Kukylink pede este código.', inline: true});
      await user.send({content: String(b.code), embeds: [e], components: base ? [new ActionRowBuilder().addComponents(link('Abrir o Kukylink', base + '/painel', '🔗'))] : []});
    } else {
      // Notices: red for risky changes, orange for the rest; "when" in the reader's own time zone.
      const risky = /senha|desligad|removid|tudo|admin|recupera|desativ/i.test(title + ' ' + text);
      const icon = /entrou|login|entrada/i.test(title) ? '🔑' : /computador/i.test(title) ? '💻' : /chave|token/i.test(title) ? '🗝️' : /ia |app de ia|conex/i.test(title) ? '🤖' : risky ? '⚠️' : '🔔';
      e.setColor(risky ? 0xe5484d : ORANGE).setTitle(`${icon} ${title || 'Aviso de segurança'}`).setDescription(text)
        .addFields({name: '🕒 Quando', value: `<t:${unix}:f>`, inline: true}, {name: '❓ Não foi você?', value: 'Troque a senha e encerre as sessões agora.', inline: true});
      const url = /^https?:\/\/[^\s]+$/.test(String(b.url || '')) ? String(b.url) : null;
      const row = new ActionRowBuilder();
      if (url) row.addComponents(link('Revisar a conta', url, '🛡️'));
      if (base) row.addComponents(link('Não fui eu', base + '/painel/seguranca#sessoes', '🚨'));
      await user.send({embeds: [e], components: row.components.length ? [row] : []});
    }
  } catch (err) {
    // 50007: the user blocks DMs or shares no server with the bot.
    throw Object.assign(new Error(err?.code === 50007 ? 'Não dá para mandar mensagem para esse usuário (sem servidor em comum ou DMs fechadas).' : String(err?.message || err)), {status: 502});
  }
  sentLog.push(now);
}

// Adds a user (who just authorized with the guilds.join scope) to the Kukylink server.
async function join(b) {
  const g = guild();
  if (!g) throw Object.assign(new Error('Servidor do Discord não configurado ou o bot não está nele.'), {status: 409});
  await g.members.add(String(b.user), {accessToken: String(b.access_token)});
}

const body = req => new Promise((ok, bad) => {
  let s = ''; req.on('data', c => { s += c; if (s.length > 2e4) { bad(new Error('grande demais')); req.destroy(); } });
  req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { bad(e); } });
});
const authed = req => {
  const t = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''));
  return t.length === TOKEN.length && timingSafeEqual(t, TOKEN);
};
http.createServer(async (req, res) => {
  const out = (code, obj) => { res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(obj)); };
  if (!authed(req)) return out(401, {error: 'unauthorized'});
  try {
    if (req.method === 'GET' && req.url === '/status') {
      const g = guild();
      return out(200, {state, error: lastError, tag: client?.user?.tag || null, id: client?.user?.id || null, guild: conf?.guild || null, guildName: g?.name || null,
        inGuild: conf?.guild ? !!g : null, limitedIntents, community: com.info()});
    }
    if (req.method === 'POST' && req.url === '/config') {
      const b = await body(req), token = String(b.token || '').trim(), g = String(b.guild || '').trim();
      if (/^https?:\/\/[^\s]+$/.test(String(b.base || ''))) siteBase = String(b.base).replace(/\/$/, '');
      if (!/^[\w.-]{50,100}$/.test(token)) return out(400, {error: 'Token do bot inválido.'});
      if (g && !/^\d{15,22}$/.test(g)) return out(400, {error: 'ID do servidor inválido.'});
      const old = readConf();
      fs.writeFileSync(CONF_FILE, JSON.stringify({token, guild: g}), {mode: 0o600});
      if (old?.token !== token || state !== 'open') start().catch(e => { lastError = String(e); });
      else conf = {token, guild: g};
      return out(200, {ok: true});
    }
    if (req.method === 'POST' && req.url === '/send') { await send(await body(req)); return out(200, {ok: true}); }
    const ready = () => { if (state !== 'open' || !guild()) throw Object.assign(new Error('O bot do Discord não está online ou não está no servidor.'), {status: 503}); };
    if (req.method === 'POST' && req.url === '/setup') { ready(); const b = await body(req); siteBase = b.base || siteBase; return out(200, await com.setup()); }
    if (req.method === 'POST' && req.url === '/announce') { ready(); const b = await body(req); siteBase = b.base || siteBase; return out(200, await com.announce(b)); }
    if (req.method === 'POST' && req.url === '/version') { ready(); return out(200, await com.versionChannel((await body(req)).version)); }
    if (req.method === 'POST' && req.url === '/look') return out(200, await changeLook());
    if (req.method === 'GET' && req.url === '/look') return out(200, readLook());
    if (req.method === 'POST' && req.url === '/roles') { ready(); return out(200, await com.roles(await body(req))); }
    if (req.method === 'GET' && req.url === '/tickets') return out(200, {tickets: com.tickets()});
    let m;
    if (req.method === 'POST' && (m = /^\/tickets\/(\d{15,22})$/.exec(req.url))) { ready(); return out(200, await com.reply(m[1], await body(req))); }
    if (req.method === 'POST' && req.url === '/join') { await join(await body(req)); return out(200, {ok: true}); }
    out(404, {error: 'not found'});
  } catch (e) { out(e.status || 500, {error: e.message || String(e)}); }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`kukylink-discord em 127.0.0.1:${PORT}`);
  start().catch(e => { lastError = String(e); });
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { await stop(); process.exit(0); });
