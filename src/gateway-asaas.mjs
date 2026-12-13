// Asaas payment gateway (https://docs.asaas.com): customers, Pix charges, subscriptions and Pix Automático.
// Off unless the API key file exists: then the site keeps the manual Pix flow (src/pix.mjs + admin confirmation).
// Key and webhook token live in files with mode 600 (see `node admin.mjs asaas`); they are never logged or shown.
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.dirname(process.env.DRIPPY_DB || '/var/lib/drippy-mcp/v2.sqlite');
export const KEY_FILE = process.env.KUKYLINK_ASAAS_KEY_FILE || path.join(DIR, 'asaas.key');
export const WEBHOOK_FILE = process.env.KUKYLINK_ASAAS_WEBHOOK_FILE || path.join(DIR, 'asaas.webhook');
export const MODE_FILE = process.env.KUKYLINK_ASAAS_MODE_FILE || path.join(DIR, 'asaas.mode');
const URLS = {sandbox: 'https://api-sandbox.asaas.com/v3', producao: 'https://api.asaas.com/v3'};

const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const key = () => read(KEY_FILE);
export const webhookToken = () => read(WEBHOOK_FILE);
// Environment: the mode file wins; otherwise production keys carry "_prod_" in the prefix (not confirmed in the docs, so the
// admin command always writes the mode file).
export function mode() {
  const m = read(MODE_FILE);
  if (m === 'producao' || m === 'sandbox') return m;
  return /_prod_/.test(key()) ? 'producao' : 'sandbox';
}
export const enabled = () => !!key();
const base = () => (process.env.KUKYLINK_ASAAS_URL || URLS[mode()]).replace(/\/$/, '');

export class AsaasError extends Error {
  constructor(status, errors) { super(errors?.[0]?.description || 'Asaas HTTP ' + status); this.status = status; this.errors = errors || []; }
}
async function call(method, p, body) {
  const k = key();
  if (!k) throw new AsaasError(0, [{description: 'gateway desligado'}]);
  const r = await fetch(base() + p, {method, signal: AbortSignal.timeout(20000),
    headers: {access_token: k, 'Content-Type': 'application/json', 'User-Agent': 'Kukylink'}, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new AsaasError(r.status, j.errors);
  return j;
}
const day = t => new Date(t - 3 * 3600e3).toISOString().slice(0, 10); // YYYY-MM-DD in Brasília (UTC-3, no daylight saving)
const reais = c => Math.round(c) / 100;

// POST /v3/customers (confirmed). notificationDisabled: the Drippy sends the reminders, not Asaas.
export async function ensureCustomer({gwCustomer, name, cpf, email, userId}) {
  if (gwCustomer) return gwCustomer;
  const c = await call('POST', '/customers', {name, cpfCnpj: cpf, email, externalReference: userId, notificationDisabled: true});
  return c.id;
}

// GET /v3/payments/{id}/pixQrCode (confirmed): {encodedImage, payload, expirationDate}.
export async function pixQr(paymentId) {
  const q = await call('GET', `/payments/${encodeURIComponent(paymentId)}/pixQrCode`);
  return {payload: q.payload, image: q.encodedImage, expires: q.expirationDate};
}

// One-off Pix charge with a dynamic QR (Semanal, Infinito and renewals of plans without automatic debit).
// POST /v3/payments (confirmed): billingType PIX, value in reais, dueDate YYYY-MM-DD, externalReference free text.
export async function createPayment({customer, cents, description, ref, now = Date.now()}) {
  const p = await call('POST', '/payments', {customer, billingType: 'PIX', value: reais(cents), dueDate: day(now + 864e5), description, externalReference: ref});
  try { return {id: p.id, status: p.status, dueDate: p.dueDate, invoiceUrl: p.invoiceUrl, ...(await pixQr(p.id))}; }
  catch (e) { await deletePayment(p.id).catch(() => {}); throw e; } // no QR: the charge would be an orphan nobody can pay
}
// DELETE /v3/payments/{id} (confirmed: "Excluir cobrança").
export async function deletePayment(id) {
  await call('DELETE', `/payments/${encodeURIComponent(id)}`).catch(e => { if (e.status !== 404) throw e; });
}

const FREQ = {mensal: 'MONTHLY', semestral: 'SEMIANNUALLY', anual: 'ANNUALLY'}; // Pix Automático frequency (confirmed enum)
const CYCLE = {mensal: 'MONTHLY', semestral: 'SEMIANNUALLY', anual: 'YEARLY'}; // subscription cycle (confirmed enum)
export const recurring = plan => plan in FREQ;

// Mensal, Semestral and Anual. First tries Pix Automático "Jornada 3": one QR pays the first cycle and authorizes the next ones
// (POST /v3/pix/automatic/authorizations, confirmed fields; paymentCreationMode SUBSCRIPTION makes Asaas create each cycle's charge
// and return subscriptionId). If the account does not have Pix Automático yet, falls back to a subscription with one Pix per cycle
// (POST /v3/subscriptions + GET /v3/subscriptions/{id}/payments, confirmed) and the QR of its first charge.
export async function createSubscription({customer, plan, cents, description, ref, now = Date.now()}) {
  try {
    const a = await call('POST', '/pix/automatic/authorizations', {
      frequency: FREQ[plan], contractId: String(ref).slice(0, 35), startDate: day(now), customerId: customer, value: reais(cents),
      description: description.slice(0, 35), paymentCreationMode: 'SUBSCRIPTION', retryPolicy: 'ALLOW_THREE_IN_SEVEN_DAYS',
      immediateQrCode: {expirationSeconds: 86400, originalValue: reais(cents), description: description.slice(0, 35)}});
    // payload/encodedImage at the top level per the reference page; immediateQrCode.* kept as a fallback (not confirmed which one is filled).
    return {mode: 'pix_auto', auth: a.id, sub: a.subscriptionId || null, status: a.status,
      payload: a.payload || a.immediateQrCode?.payload, image: a.encodedImage || a.immediateQrCode?.encodedImage, payment: null};
  } catch (e) {
    if (!(e instanceof AsaasError) || e.status >= 500 || e.status === 0) throw e;
  }
  const s = await call('POST', '/subscriptions', {customer, billingType: 'PIX', value: reais(cents), nextDueDate: day(now + 864e5),
    cycle: CYCLE[plan], description, externalReference: ref});
  try {
    const list = await call('GET', `/subscriptions/${encodeURIComponent(s.id)}/payments`);
    const first = (list.data || [])[0];
    const qr = first ? await pixQr(first.id) : {};
    return {mode: 'pix_cycle', auth: null, sub: s.id, status: s.status, payment: first?.id || null, ...qr};
  } catch (e) { await cancelSubscription({sub: s.id}).catch(() => {}); throw e; }
}

// DELETE /v3/pix/automatic/authorizations/{id} and DELETE /v3/subscriptions/{id} (both confirmed).
export async function cancelSubscription({auth, sub}) {
  if (auth) await call('DELETE', `/pix/automatic/authorizations/${encodeURIComponent(auth)}`).catch(e => { if (e.status !== 404) throw e; });
  if (sub) await call('DELETE', `/subscriptions/${encodeURIComponent(sub)}`).catch(e => { if (e.status !== 404) throw e; });
}

// GET /v3/payments/{id} and GET /v3/payments?subscription=&status= (reconciliation).
export const getPayment = id => call('GET', `/payments/${encodeURIComponent(id)}`);
export async function listPayments(q = {}) {
  const qs = new URLSearchParams(Object.entries({limit: 100, ...q}).filter(([, v]) => v != null)).toString();
  return (await call('GET', '/payments?' + qs)).data || [];
}
