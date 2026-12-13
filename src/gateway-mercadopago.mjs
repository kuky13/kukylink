// Mercado Pago payment gateway (https://www.mercadopago.com.br/developers): one-off Pix (POST /v1/payments), subscriptions
// (POST /preapproval, card or Mercado Pago balance; there is no automatic Pix in Assinaturas), signed notifications.
// Off unless the access token file exists (and `node admin.mjs mercadopago off` was not run): then the site keeps the manual Pix
// flow (src/pix.mjs + admin confirmation). Token, webhook secret and mode live in files with mode 600 (see `node admin.mjs
// mercadopago`); token and secret are never logged or shown. The test token also starts with APP_USR, so the mode ('teste' or
// 'producao') is chosen by the person and saved in mercadopago.mode, never guessed from the token.
// billing.mjs only sees the normalized events from normalize(); provider event and field names stay in this file.
//
// Subscription model (chosen on purpose): POST /preapproval WITHOUT a plan, in the "pending" state, with our payment id as
// external_reference. The answer carries init_point, a page hosted by Mercado Pago where the customer types the card, so card data
// never touches this site (no PCI scope) and every subscription is tied to our user through external_reference. The alternative
// (POST /preapproval_plan, one plan per cycle, with its own init_point) ties worse to a user and is only a documented fallback.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, createHmac, randomUUID, timingSafeEqual} from 'node:crypto';

export const DIR = process.env.KUKYLINK_MERCADOPAGO_DIR || path.dirname(process.env.DRIPPY_DB || '/var/lib/drippy-mcp/v2.sqlite');
export const TOKEN_FILE = path.join(DIR, 'mercadopago.token');
export const SECRET_FILE = path.join(DIR, 'mercadopago.secret');
export const MODE_FILE = path.join(DIR, 'mercadopago.mode');
export const OFF_FILE = path.join(DIR, 'mercadopago.off');
export const NAME = 'mercadopago'; // orders.gateway, orders.by
const base = () => (process.env.MERCADOPAGO_BASE || 'https://api.mercadopago.com').replace(/\/$/, '');
const MOCK = process.env.KUKYLINK_MP_MOCK === '1'; // tests only: the mock offers a payment simulation, the real API has none

const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const token = () => read(TOKEN_FILE);
export const enabled = () => !!token() && !fs.existsSync(OFF_FILE);
export const mode = () => read(MODE_FILE) === 'teste' ? 'teste' : 'producao';
// "Simular pagamento" exists only against the local mock: with a real test account the person pays with the test user.
export const simulable = () => MOCK && mode() === 'teste';

export class GatewayError extends Error {
  constructor(status, msg, codes = []) { super(msg || 'Mercado Pago HTTP ' + status); this.status = status; this.codes = codes; }
}
// Never logs or keeps the request body (it can hold the email or a tax id); the error keeps only the provider's message and codes.
export async function api(method, p, body, {tok = token(), idem} = {}) {
  if (!tok) throw new GatewayError(0, 'gateway desligado');
  const headers = {Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', 'User-Agent': 'Kukylink'};
  if (idem) headers['X-Idempotency-Key'] = idem;
  const r = await fetch(base() + p, {method, signal: AbortSignal.timeout(20000), headers, body: body === undefined ? undefined : JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const causes = Array.isArray(j.cause) ? j.cause : [];
    const codes = causes.map(c => String(c?.code ?? '')).filter(Boolean);
    const text = [j.message, ...causes.map(c => c?.description)].filter(x => typeof x === 'string').join('; ').slice(0, 300);
    throw new GatewayError(r.status, text || null, codes);
  }
  return j;
}

// The API refuses to create the Pix without the payer's tax id: the site then asks for the CPF once (see billing.checkout).
export const needsDocument = e => e instanceof GatewayError && e.status === 400 && /identification|document|cpf/i.test([e.message, ...e.codes].join(' '));
// Subscriptions refused (account not verified for them, a cycle that is not accepted such as 6 months): the period is sold as a
// one-off Pix instead. Any 4xx on our own well-formed request means that, except rate limits.
export const unavailable = e => e instanceof GatewayError && e.status >= 400 && e.status < 500 && e.status !== 429;

const CYCLE = {mensal: 1, semestral: 6, anual: 12}; // months
export const recurring = plan => Object.hasOwn(CYCLE, plan);
export const cycle = plan => CYCLE[plan];

// No customer object on this gateway: the email goes in each request.
export const ensureCustomer = async () => null;

const reais = cents => Math.round(cents) / 100;
const cents = v => Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v) * 100) : null;
const brt = t => new Date(t - 3 * 3600e3).toISOString().replace('Z', '-03:00'); // ISO with the Brasília offset

// One-off Pix (Semanal, Infinito, and the cycle plans when subscriptions are refused). Our payment id is the idempotency key and
// the external_reference. doc (CPF, digits) is sent to Mercado Pago only when the API asked for it, and never stored by us.
// qr_code_base64 comes without the data: prefix.
export async function createPixCharge({cents: c, description, ref, email, doc, notifyUrl, expiresIn = 86400}) {
  const expires = Date.now() + expiresIn * 1000;
  const payer = {email};
  if (doc) payer.identification = {type: 'CPF', number: String(doc).replace(/\D/g, '')};
  const body = {transaction_amount: reais(c), description: String(description).replace(/[^\x20-\x7EÀ-ÿ]/g, '').slice(0, 140),
    payment_method_id: 'pix', external_reference: ref, date_of_expiration: brt(expires), payer};
  if (notifyUrl) body.notification_url = notifyUrl;
  const d = await api('POST', '/v1/payments', body, {idem: ref});
  const t = d.point_of_interaction?.transaction_data || {};
  return {id: String(d.id), status: d.status, payload: t.qr_code || null, image: t.qr_code_base64 ? 'data:image/png;base64,' + t.qr_code_base64 : null,
    expiresAt: Date.parse(d.date_of_expiration) || expires, dev: mode() === 'teste'};
}
const PAY_STATE = {approved: 'paid', authorized: 'paid', pending: 'pending', in_process: 'pending', cancelled: 'canceled', refunded: 'refunded', charged_back: 'disputed', in_mediation: 'disputed', rejected: 'canceled'};
export async function checkPix(id) {
  const d = await api('GET', '/v1/payments/' + encodeURIComponent(id));
  return {status: PAY_STATE[d.status] || 'pending', amount: cents(d.transaction_amount)};
}
// Tests only: marks the Pix as paid in the mock, which then sends the normal notification.
export async function simulatePix(id) {
  if (!simulable()) throw new GatewayError(0, 'simulação só existe no mock');
  await api('POST', '/_simulate/' + encodeURIComponent(id), {});
}
// Whole amount: empty body first (total refund); if the API wants the amount, it is sent in reais.
export async function refundPix(id, total) {
  const idem = randomUUID(), p = `/v1/payments/${encodeURIComponent(id)}/refunds`;
  try { await api('POST', p, {}, {idem}); }
  catch (e) { if (e.status === 400 && total && /amount/i.test(e.message)) await api('POST', p, {amount: reais(total)}, {idem: randomUUID()}); else throw e; }
}

// init_point must be an https page of Mercado Pago before anyone is sent there.
export const checkoutUrlOk = u => { try { const x = new URL(u); return x.protocol === 'https:' && ['mercadopago.com.br', 'mercadopago.com'].some(h => x.hostname === h || x.hostname.endsWith('.' + h)); } catch { return false; } };
export async function createSubscriptionCheckout({plan, ref, email, reason, siteUrl, notifyUrl, price}) {
  const body = {reason, external_reference: ref, payer_email: email, back_url: siteUrl + '/pagamentos/obrigado', status: 'pending',
    auto_recurring: {frequency: cycle(plan), frequency_type: 'months', transaction_amount: reais(price), currency_id: 'BRL'}};
  if (notifyUrl) body.notification_url = notifyUrl; // not documented for preapproval: ignored if unknown; the panel webhook is the real source
  const d = await api('POST', '/preapproval', body, {idem: ref});
  if (!checkoutUrlOk(d.init_point)) throw new GatewayError(0, 'endereço do checkout inesperado');
  return {id: String(d.id), url: d.init_point, status: d.status};
}
// PUT /preapproval/{id} {status: "cancelled"} (body not confirmed). Not found or already canceled count as done.
export async function cancelSubscription(id) {
  if (!id) return;
  try { await api('PUT', '/preapproval/' + encodeURIComponent(id), {status: 'cancelled'}); }
  catch (e) { if (!(e.status === 404 || (e.status === 400 && /cancel/i.test(e.message)))) throw e; }
}

// x-signature: "ts=<ts>,v1=<hex>". Manifest "id:<data.id lowercase>;request-id:<x-request-id>;ts:<ts>;" (parts that are absent are
// left out), v1 = HMAC-SHA256 hex with the webhook's secret signature. data.id comes from the query of the notification URL.
// Compared through sha256 + timingSafeEqual; a ts older than 10 minutes is a replay. The secret file may hold more than one line.
const h = s => createHash('sha256').update(String(s)).digest();
const same = (a, b) => timingSafeEqual(h(a), h(b));
export function verifyWebhook(_raw, headers, query) {
  const secrets = read(SECRET_FILE).split('\n').map(s => s.trim()).filter(Boolean);
  if (!secrets.length) return {ok: false, why: 'desligado'};
  const sig = headers['x-signature'], rid = headers['x-request-id'], did = query?.['data.id'];
  if (typeof sig !== 'string' || typeof did !== 'string' || !did || did.length > 100) return {ok: false, why: 'assinatura'};
  const parts = Object.fromEntries(sig.split(',').map(s => s.trim().split(/=(.*)/s).slice(0, 2)));
  const ts = String(parts.ts || ''), v1 = String(parts.v1 || '');
  if (!/^\d{9,14}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(v1)) return {ok: false, why: 'assinatura'};
  const ms = ts.length <= 10 ? Number(ts) * 1000 : Number(ts);
  // Mercado Pago resends the same signed notice for hours; a replay is harmless (state is re-read from the API and events are idempotent), so only reject absurdly old or future stamps.
  const age = Date.now() - ms;
  if (age > 48 * 3600e3 || age < -5 * 60e3) return {ok: false, why: 'antigo'};
  const id = /^[a-z0-9]+$/i.test(did) ? did.toLowerCase() : did;
  const manifest = `id:${id};${typeof rid === 'string' && rid ? `request-id:${rid};` : ''}ts:${ts};`;
  const good = secrets.some(s => same(createHmac('sha256', s).update(manifest).digest('hex'), v1.toLowerCase()));
  return good ? {ok: true} : {ok: false, why: 'assinatura'};
}

// The notice carries only the id of a resource (never trust its body): this asks the API for the real state and returns the
// envelope billing.handleWebhook() takes, or null when Mercado Pago does not know that id (404/400: answer 200 and move on).
// Only the fields billing needs are kept (they are stored for held events, so no personal data goes in).
export const TYPES = ['payment', 'subscription_preapproval', 'subscription_authorized_payment'];
const get = async p => { try { return await api('GET', p); } catch (e) { if (e.status === 404 || e.status === 400) return null; throw e; } };
export async function fetchEvent(type, rid) {
  const id = encodeURIComponent(String(rid).slice(0, 100));
  if (type === 'payment') {
    const d = await get('/v1/payments/' + id);
    if (!d) return null;
    return {id: `payment:${rid}:${d.status}`, type, r: {id: String(d.id), status: d.status, ref: d.external_reference || null, amount: d.transaction_amount, refunded: d.transaction_amount_refunded || 0}};
  }
  if (type === 'subscription_preapproval') {
    const d = await get('/preapproval/' + id);
    if (!d) return null;
    return {id: `subscription_preapproval:${rid}:${d.status}`, type, r: {id: String(d.id), status: d.status, ref: d.external_reference || null}};
  }
  if (type === 'subscription_authorized_payment') {
    const d = await get('/authorized_payments/' + id);
    if (!d) return null;
    const pre = d.preapproval_id ? await get('/preapproval/' + encodeURIComponent(d.preapproval_id)) : null;
    const pay = d.payment || {};
    return {id: `subscription_authorized_payment:${rid}:${d.status}:${pay.status || '-'}`, type,
      r: {id: String(d.id), status: d.status, amount: d.transaction_amount ?? pay.transaction_amount, pay: pay.id ? String(pay.id) : null, payStatus: pay.status || null,
        sub: d.preapproval_id ? String(d.preapproval_id) : null, ref: pre?.external_reference || null, retry: d.retry_attempt ?? null}};
  }
  return null;
}

// Fetched resource -> generic action for billing.mjs. kind: paid | failed | canceled | refunded | disputed | ignore.
// ref: our external_reference (billing_payments.id). Amounts in centavos.
export function normalize(env) {
  const r = env?.r || {}, t = String(env?.type || '');
  const out = {id: String(env?.id || ''), type: t, kind: 'ignore', ref: r.ref || null, gwPayment: null, gwSub: null, amount: null};
  if (t === 'payment') {
    out.gwPayment = r.id || null; out.amount = cents(r.amount);
    // Rejected charges of a subscription come through the authorized payment (one stable id per cycle), not here.
    out.kind = {approved: 'paid', refunded: 'refunded', in_mediation: 'disputed', charged_back: 'disputed'}[r.status] || 'ignore';
    if (r.status === 'charged_back') out.lost = true;
  } else if (t === 'subscription_authorized_payment') {
    out.gwSub = r.sub || null; out.amount = cents(r.amount);
    if (r.status === 'processed' && r.payStatus === 'approved') Object.assign(out, {kind: 'paid', gwPayment: r.pay || null});
    // 'recycling' = declined and retried by Mercado Pago (up to 4 times in 10 days; after 3 declined installments it cancels the subscription,
    // which arrives as subscription_preapproval cancelled). Each decline is reported as failed; billing keeps one grace period for them all.
    else if (r.payStatus === 'rejected' || r.payStatus === 'cancelled' || r.status === 'recycling') Object.assign(out, {kind: 'failed', gwPayment: 'ap:' + r.id, retry: r.retry});
  } else if (t === 'subscription_preapproval') {
    out.gwSub = r.id || null;
    if (r.status === 'cancelled') out.kind = 'canceled';
  }
  return out;
}
