// AbacatePay payment gateway (https://docs.abacatepay.com, API v2): customers, one-off Pix (transparent checkout), subscriptions
// with Pix Automático (hosted checkout), webhooks. Off unless the API key file exists (and `node admin.mjs abacatepay off` was not
// run): then the site keeps the manual Pix flow (src/pix.mjs + admin confirmation).
// Key, webhook secret and product ids live in files with mode 600 (see `node admin.mjs abacatepay`); key and secret are never
// logged or shown. The environment comes from the key itself: abc_dev_... is the Test Mode, abc_prod_... is production.
// billing.mjs only sees the normalized events from normalize(); provider event names stay in this file.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, createHmac, timingSafeEqual} from 'node:crypto';

export const DIR = process.env.KUKYLINK_ABACATEPAY_DIR || path.dirname(process.env.DRIPPY_DB || '/var/lib/drippy-mcp/v2.sqlite');
export const KEY_FILE = path.join(DIR, 'abacatepay.key');
export const SECRET_FILE = path.join(DIR, 'abacatepay.secret');
export const PRODUCTS_FILE = path.join(DIR, 'abacatepay.products.json');
export const OFF_FILE = path.join(DIR, 'abacatepay.off');
export const NAME = 'abacatepay'; // orders.gateway, orders.by
const base = () => (process.env.ABACATEPAY_BASE || 'https://api.abacatepay.com/v2').replace(/\/$/, '');

// AbacatePay's public key for the X-Webhook-Signature HMAC (public by design, from the official docs; not the webhook secret).
export const PUBLIC_KEY = 't9dXRhHHo3yDEj5pVDYz0frf7q6bMKyMRmxxCPIPp3RCplBfXRxqlC6ZpiWmOqj4L63qEaeUOtrCI8P0VMUgo6iIga2ri9ogaHFs0WIIywSMg0q7RmBfybe1E5XJcfC4IW3alNqym0tXoAKkzvfEjZxV6bE0oG2zJrNNYmUCKZyV0KZ3JS8Votf9EAWWYdiDkMkpbMdPggfh1EqHlVkMiTady6jOR3hyzGEHrIz2Ret0xHKMbiqkr9HS1JhNHDX9';

const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const key = () => read(KEY_FILE);
export const enabled = () => !!key() && !fs.existsSync(OFF_FILE);
export const modeOf = k => /^abc_dev_/.test(k) ? 'teste' : 'producao';
export const mode = () => modeOf(key());
export function products() { try { return JSON.parse(fs.readFileSync(PRODUCTS_FILE, 'utf8')); } catch { return {}; } }

export class GatewayError extends Error {
  constructor(status, msg) { super(msg || 'AbacatePay HTTP ' + status); this.status = status; }
}
// Every answer is {data, success, error}. Errors: 400/422 (validation), 401 (key), 429 (over 100 requests per second).
export async function api(method, p, body, k = key()) {
  if (!k) throw new GatewayError(0, 'gateway desligado');
  const r = await fetch(base() + p, {method, signal: AbortSignal.timeout(20000),
    headers: {Authorization: 'Bearer ' + k, 'Content-Type': 'application/json', 'User-Agent': 'Kukylink'}, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) throw new GatewayError(r.status, typeof j.error === 'string' ? j.error : null);
  return j.data;
}
// "Subscription is not available for this store" / "PIX Automático is not available for this store": the store has not been
// cleared for subscriptions yet, so the cycle plans are sold as a one-off Pix.
export const unavailable = e => e instanceof GatewayError && e.status > 0 && e.status < 500 && /not available for this store/i.test(e.message);

const CYCLE = {mensal: 'MONTHLY', semestral: 'SEMIANNUALLY', anual: 'ANNUALLY'};
export const recurring = plan => Object.hasOwn(CYCLE, plan);
export const cycle = plan => CYCLE[plan];
const meta = m => Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [k, String(v)])); // metadata takes strings only

// POST /customers/create: only the email is required; an existing customer (same email, tax id or phone) comes back as is.
export async function ensureCustomer({name, email, userId}) {
  const c = await api('POST', '/customers/create', {email, name, metadata: meta({userId})});
  return c.id;
}

// One-off Pix (Semanal, Infinito, and the cycle plans while subscriptions are not available). The same externalId with the
// same amount while the Pix is pending returns the same charge. Amount in centavos; brCodeBase64 is a data: URI (PNG).
export async function createPixCharge({cents, description, ref, metadata, expiresIn = 86400}) {
  const d = await api('POST', '/transparents/create', {method: 'PIX',
    data: {amount: cents, description: String(description).slice(0, 140), expiresIn, externalId: ref, metadata: meta(metadata)}});
  return {id: d.id, status: d.status, payload: d.brCode, image: d.brCodeBase64, expiresAt: Date.parse(d.expiresAt) || null, dev: !!d.devMode};
}
export const checkPix = id => api('GET', '/transparents/check?id=' + encodeURIComponent(id));
export const simulatePix = id => api('POST', '/transparents/simulate-payment?id=' + encodeURIComponent(id));
export const refundPix = id => api('POST', '/transparents/refund', {id}); // whole amount; the fee does not come back

// Hosted checkout for a subscription (Mensal, Semestral, Anual): the person pays the first charge and authorizes Pix Automático
// on AbacatePay's page; after that it becomes a subscription (subs_...). Product ids come from `node admin.mjs abacatepay`.
const okUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' && (x.hostname === 'abacatepay.com' || x.hostname.endsWith('.abacatepay.com')); } catch { return false; } };
export async function createSubscriptionCheckout({plan, customer, ref, metadata, siteUrl}) {
  const prod = products().products?.[plan];
  if (!prod) throw new GatewayError(0, 'produto do plano não configurado');
  const d = await api('POST', '/subscriptions/create', {items: [{id: prod, quantity: 1}], customerId: customer, externalId: ref,
    returnUrl: siteUrl + '/planos', completionUrl: siteUrl + '/pagamentos/obrigado', methods: ['PIX'], retryPolicy: {maxRetry: 3, retryEvery: 2}, metadata: meta(metadata)});
  if (!okUrl(d.url)) throw new GatewayError(0, 'endereço do checkout inesperado');
  return {id: d.id, url: d.url, status: d.status};
}
// POST /subscriptions/cancel {id: "subs_..."}. "Subscription not found" or already canceled count as done.
export async function cancelSubscription(id) {
  if (!id) return;
  try { await api('POST', '/subscriptions/cancel', {id}); }
  catch (e) { if (!(e.status === 404 || (e.status === 400 && /not found|already|cancel/i.test(e.message)))) throw e; }
}

// Both proofs: (1) our secret, in ?webhookSecret= and/or the X-Webhook-Secret header (every one present must match; the file may
// hold more than one line while the admin command swaps webhooks); (2) X-Webhook-Signature = base64 HMAC-SHA256 of the raw body
// with AbacatePay's public key. Compared through sha256 so lengths match and the time does not depend on the content.
const h = s => createHash('sha256').update(String(s)).digest();
const same = (a, b) => timingSafeEqual(h(a), h(b));
export function verifyWebhook(raw, headers, query) {
  const secrets = read(SECRET_FILE).split('\n').map(s => s.trim()).filter(Boolean);
  if (!secrets.length || !Buffer.isBuffer(raw)) return {ok: false, why: 'desligado'};
  const got = [query?.webhookSecret, headers['x-webhook-secret']].filter(v => v !== undefined);
  if (!got.length || got.some(v => typeof v !== 'string' || !secrets.some(s => same(v, s)))) return {ok: false, why: 'segredo'};
  const sig = headers['x-webhook-signature'];
  const want = createHmac('sha256', PUBLIC_KEY).update(raw).digest('base64');
  if (typeof sig !== 'string' || !same(sig, want)) return {ok: false, why: 'assinatura'};
  return {ok: true};
}

// Provider event -> generic action for billing.mjs. Fields may be added by the provider, so nothing is validated strictly.
// kind: paid | failed | canceled | refunded | disputed | ignore. ref: our externalId (billing_payments.id).
export function normalize(env) {
  const d = env?.data || {}, t = String(env?.event || '');
  const out = {id: String(env?.id || ''), type: t, kind: 'ignore', ref: null, gwPayment: null, gwSub: null, amount: null, dev: !!env?.devMode};
  const tr = d.transparent || {}, sub = d.subscription || {}, ck = d.checkout || {}, pay = d.payment || {};
  const cents = v => Number.isFinite(Number(v)) && v !== null ? Math.round(Number(v)) : null;
  if (t.startsWith('transparent.')) {
    Object.assign(out, {ref: tr.externalId || null, gwPayment: tr.id || null, amount: cents(tr.paidAmount ?? tr.amount)});
    out.kind = {'transparent.completed': 'paid', 'transparent.refunded': 'refunded', 'transparent.disputed': 'disputed', 'transparent.lost': 'disputed'}[t] || 'ignore';
    if (t === 'transparent.lost') out.lost = true;
  } else if (t.startsWith('subscription.')) {
    // completed = first charge paid; renewed = every paid charge (it may also come for the first one: billing dedups by payment id).
    Object.assign(out, {ref: ck.externalId || null, gwSub: sub.id || null, gwPayment: pay.id || null, amount: cents(pay.paidAmount ?? pay.amount ?? sub.amount)});
    if (t === 'subscription.completed' || t === 'subscription.renewed') out.kind = out.gwPayment || out.ref ? 'paid' : 'ignore';
    else if (t === 'subscription.payment_failed') Object.assign(out, {kind: 'failed', retry: d.retryNumber ?? null, code: d.rejectCode ?? null});
    else if (t === 'subscription.cancelled') Object.assign(out, {kind: 'canceled', reason: String(sub.cancelledDueTo || d.cancelledDueTo || '').slice(0, 200)});
  } else if (t.startsWith('checkout.')) {
    // Each paid subscription charge also fires checkout.completed with frequency SUBSCRIPTION: the subscription.* event covers it.
    if (t === 'checkout.completed' && ck.frequency === 'SUBSCRIPTION') return out;
    Object.assign(out, {ref: ck.externalId || null, gwPayment: pay.id || ck.id || null, gwSub: sub.id || null, amount: cents(ck.paidAmount ?? ck.amount)});
    out.kind = {'checkout.completed': 'paid', 'checkout.refunded': 'refunded'}[t] || 'ignore';
  }
  return out;
}

// For `node admin.mjs abacatepay`.
export const EVENTS = ['transparent.completed', 'transparent.refunded', 'transparent.disputed', 'transparent.lost', 'subscription.completed',
  'subscription.renewed', 'subscription.payment_failed', 'subscription.cancelled', 'checkout.completed', 'checkout.refunded'];
