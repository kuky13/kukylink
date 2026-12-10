// Kukylink WhatsApp sender: a small local service that keeps one WhatsApp session (linked device)
// and sends one-time codes. Listens only on 127.0.0.1 and requires a bearer token.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import makeWASocket, {useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers, proto, prepareWAMessageMedia, generateWAMessageFromContent} from 'baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import {codeCard} from './card.mjs';

const DIR = process.env.WA_DIR || '/var/lib/kukylink-wa';
const PORT = Number(process.env.WA_PORT || 18790);
const AUTH = path.join(DIR, 'auth');
const TOKEN_FILE = path.join(DIR, 'token');
fs.mkdirSync(DIR, {recursive: true, mode: 0o700});
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, randomBytes(32).toString('base64url'), {mode: 0o600});
const TOKEN = Buffer.from(fs.readFileSync(TOKEN_FILE, 'utf8').trim());
const logger = pino({level: process.env.WA_LOG || 'warn'});

let sock = null, state = 'idle', me = null, qr = null, pairCode = null, lastError = null, pairPhone = null, until = 0, retryTimer = null;
const sentLog = []; // timestamps, for the global rate cap

async function start({phone} = {}) {
  stop();
  pairPhone = phone || null; pairCode = null; qr = null; lastError = null;
  const registered = fs.existsSync(path.join(AUTH, 'creds.json'));
  if (!registered) until = Date.now() + 5 * 60e3; // pairing window
  state = 'connecting';
  const {state: auth, saveCreds} = await useMultiFileAuthState(AUTH);
  let version;
  try { ({version} = await fetchLatestBaileysVersion()); } catch {}
  const s = makeWASocket({auth, logger, browser: Browsers.ubuntu('Kukylink'), syncFullHistory: false, markOnlineOnConnect: false, ...(version ? {version} : {})});
  sock = s;
  s.ev.on('creds.update', saveCreds);
  s.ev.on('connection.update', async u => {
    if (s !== sock) return;
    if (u.qr && !s.authState.creds.registered) {
      if (Date.now() > until) { lastError = 'Tempo para conectar esgotado. Clique em conectar de novo.'; stop('idle'); return; }
      if (pairPhone) {
        if (!pairCode) {
          try { pairCode = await s.requestPairingCode(pairPhone); state = 'pairing'; }
          catch (e) { lastError = 'O WhatsApp recusou o pedido de código: ' + (e?.message || e); stop('idle'); }
        }
      } else { qr = await QRCode.toDataURL(u.qr, {margin: 1, width: 280}); state = 'qr'; }
    }
    if (u.connection === 'open') {
      state = 'open'; qr = null; pairCode = null; lastError = null;
      me = (s.user?.id || '').split(':')[0].split('@')[0] || null;
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) { lastError = 'O aparelho foi desconectado no celular.'; wipe(); stop('logged_out'); return; }
      if (code === DisconnectReason.connectionReplaced) { lastError = 'Outra sessão assumiu esta conexão.'; stop('idle'); return; }
      const keep = s.authState.creds.registered || Date.now() < until;
      if (!keep) { stop('idle'); return; }
      state = 'connecting';
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => start({phone: s.authState.creds.registered ? null : pairPhone}).catch(e => { lastError = String(e); }), code === DisconnectReason.restartRequired ? 200 : 3000);
    }
  });
}
function stop(next = 'idle') {
  clearTimeout(retryTimer);
  const s = sock; sock = null;
  try { s?.end?.(undefined); } catch {}
  try { s?.ws?.close?.(); } catch {}
  state = next; qr = null; pairCode = null;
}
function wipe() { fs.rmSync(AUTH, {recursive: true, force: true}); me = null; }

async function send(to, {text, card}) {
  if (state !== 'open' || !sock) throw Object.assign(new Error('WhatsApp não está conectado.'), {status: 503});
  const now = Date.now();
  while (sentLog.length && sentLog[0] < now - 60e3) sentLog.shift();
  if (sentLog.length >= 20) throw Object.assign(new Error('Limite de envios por minuto atingido.'), {status: 429});
  const digits = String(to).replace(/\D/g, '');
  if (!/^\d{10,15}$/.test(digits)) throw Object.assign(new Error('Número inválido.'), {status: 400});
  // Brazilian mobiles may be registered with or without the 9th digit; ask WhatsApp which one exists.
  const candidates = [digits];
  if (digits.startsWith('55') && digits.length === 13 && digits[4] === '9') candidates.push(digits.slice(0, 4) + digits.slice(5));
  let jid = null;
  for (const c of candidates) {
    const [r] = await sock.onWhatsApp(c + '@s.whatsapp.net').catch(() => []);
    if (r?.exists) { jid = r.jid; break; }
  }
  if (!jid) throw Object.assign(new Error('Este número não tem WhatsApp.'), {status: 404});
  if (card?.code && /^\d{4,8}$/.test(String(card.code))) {
    // Branded card with the code, then the code alone so it can be copied with one tap.
    const caption = `🔐 *Kukylink · Código de verificação*\n\n${card.purpose || 'Seu código'}.\n\n⏱️ Válido por ${card.ttlMin || 10} minutos\n🚫 Não compartilhe com ninguém\n\n👇 *Toque e segure o código abaixo para copiar*`;
    if ((card.mode || process.env.WA_CARD_MODE || 'button') === 'button') await sendButtonCard(jid, card);
    else {
      await sock.sendMessage(jid, {text: caption.replace('👇 *Toque e segure o código abaixo para copiar*', (card.pix ? `Que tal agradecer a equipe com um cafezinho? Pix: ${card.pix.key}\n\n` : '') + '👇 *Código (toque e segure para copiar):*')});
      await sock.sendMessage(jid, {text: String(card.code)});
    }
  } else await sock.sendMessage(jid, {text});
  sentLog.push(now);
}

// Card like business bots send: image (Pix "coffee" QR) on top, text, and native copy buttons.
async function sendButtonCard(jid, card) {
  const code = String(card.code);
  const media = card.pix?.code ? await prepareWAMessageMedia({image: codeCard(card)}, {upload: sock.waUploadToServer}) : null;
  const I = proto.Message.InteractiveMessage;
  const buttons = [{name: 'cta_copy', buttonParamsJson: JSON.stringify({display_text: 'Copiar código', id: 'copy_code', copy_code: code})}];
  if (card.pix?.code) buttons.push({name: 'cta_copy', buttonParamsJson: JSON.stringify({display_text: 'Copiar Pix (cafezinho)', id: 'copy_pix', copy_code: card.pix.code})});
  const content = {interactiveMessage: I.create({
    header: I.Header.create({title: '🔐 Kukylink · Código de verificação', hasMediaAttachment: !!media, ...(media ? {imageMessage: media.imageMessage} : {})}),
    body: I.Body.create({text: `*${card.purpose || 'Seu código'}*\n\nSeu código é *${code}*. Ele vale por ${card.ttlMin || 10} minutos.\nNão compartilhe com ninguém.${card.pix ? `\n\n*Que tal agradecer a equipe com um cafezinho?* O Kukylink é grátis: um Pix de qualquer valor (até 1 real pro pãozinho 🥖) ajuda a manter tudo no ar.\nChave Pix: ${card.pix.key} · ${card.pix.name}` : ''}`}),
    footer: I.Footer.create({text: `Kukylink${card.version ? ' v' + card.version : ''} · mensagem automática de segurança`}),
    nativeFlowMessage: I.NativeFlowMessage.create({buttons, messageVersion: 1})
  })};
  const msg = generateWAMessageFromContent(jid, content, {userJid: sock.user.id});
  await sock.relayMessage(jid, msg.message, {messageId: msg.key.id, additionalNodes: [{tag: 'biz', attrs: {}, content: [{tag: 'interactive', attrs: {type: 'native_flow', v: '1'}, content: [{tag: 'native_flow', attrs: {v: '9', name: 'mixed'}}]}]}]});
}

const body = req => new Promise((ok, bad) => {
  let b = ''; req.on('data', c => { b += c; if (b.length > 1e4) { bad(new Error('grande demais')); req.destroy(); } });
  req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { bad(e); } });
});
const authed = req => {
  const t = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''));
  return t.length === TOKEN.length && timingSafeEqual(t, TOKEN);
};
http.createServer(async (req, res) => {
  const out = (code, obj) => { res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(obj)); };
  if (!authed(req)) return out(401, {error: 'unauthorized'});
  try {
    if (req.method === 'GET' && req.url === '/status') return out(200, {state, me, qr, pairCode, error: lastError, registered: fs.existsSync(path.join(AUTH, 'creds.json'))});
    if (req.method === 'POST' && req.url === '/start') {
      const b = await body(req), phone = b.phone ? String(b.phone).replace(/\D/g, '') : null;
      if (phone && !/^\d{10,15}$/.test(phone)) return out(400, {error: 'Número inválido.'});
      await start({phone}); return out(200, {ok: true});
    }
    if (req.method === 'POST' && req.url === '/send') { const b = await body(req); await send(b.to, {text: String(b.text || '').slice(0, 1000), card: b.card ? {code: String(b.card.code), purpose: String(b.card.purpose || '').slice(0, 60), ttlMin: Number(b.card.ttlMin) || 10, pix: b.card.pix && /^[0-9A-Za-z .@*-]{20,300}$/.test(String(b.card.pix.code)) ? {key: String(b.card.pix.key).slice(0, 80), name: String(b.card.pix.name).slice(0, 60), code: String(b.card.pix.code)} : null, mode: ['button', 'text'].includes(b.card.mode) ? b.card.mode : undefined, version: /^\d+\.\d+\.\d+$/.test(String(b.card.version)) ? String(b.card.version) : undefined} : null}); return out(200, {ok: true}); }
    if (req.method === 'POST' && req.url === '/logout') { try { await sock?.logout?.(); } catch {} wipe(); stop('idle'); lastError = null; return out(200, {ok: true}); }
    out(404, {error: 'not found'});
  } catch (e) { out(e.status || 500, {error: e.message || String(e)}); }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`kukylink-whatsapp em 127.0.0.1:${PORT}`);
  if (fs.existsSync(path.join(AUTH, 'creds.json'))) start().catch(e => { lastError = String(e); });
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stop(); process.exit(0); });
