// Automatic billing through Asaas (src/gateway-asaas.mjs): Pix charges with a dynamic QR, Pix Automático subscriptions,
// the payment webhook, daily reconciliation, NFS-e links, and the Drippy reminders (renewal, failed Pix, yearly "cafezinho").
// With the gateway off (no key file) nothing here changes the manual Pix flow; only the reminders run.
import {createHash, randomInt, timingSafeEqual} from 'node:crypto';
import {db, now, randomUUID} from './db.mjs';
import {getSetting, setSetting} from './traffic.mjs';
import {BASE} from './session.mjs';
import * as S from './security.mjs';
const {seal, unseal, notify, getUserSec} = S;
import * as P from './plans.mjs';
import * as G from './gateway-asaas.mjs';

// ---------- schema ----------
db.exec(`
CREATE TABLE IF NOT EXISTS subscriptions(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan TEXT NOT NULL, gateway TEXT NOT NULL DEFAULT 'asaas',
  gw_customer TEXT, gw_sub TEXT, gw_auth TEXT, mode TEXT, status TEXT NOT NULL DEFAULT 'pending', next_due INTEGER, overdue_at INTEGER, overdue_ref TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS subscriptions_user ON subscriptions(user_id);
CREATE TABLE IF NOT EXISTS billing_payments(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan TEXT NOT NULL, order_id TEXT, sub_id TEXT,
  gw_payment TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'pending', cents INTEGER NOT NULL, qr_payload TEXT, qr_image TEXT, nfse_url TEXT,
  created_at INTEGER NOT NULL, paid_at INTEGER);
CREATE INDEX IF NOT EXISTS billing_payments_user ON billing_payments(user_id, created_at);
CREATE TABLE IF NOT EXISTS billing_events(event_id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, payload_hash TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS billing_customers(user_id TEXT PRIMARY KEY, name TEXT NOT NULL, cpf_sealed TEXT NOT NULL, gw_customer TEXT,
  last_paid_at INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reminders(user_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS reminders_user ON reminders(user_id, at);
CREATE TABLE IF NOT EXISTS billing_pending(event_id TEXT PRIMARY KEY, body TEXT NOT NULL, at INTEGER NOT NULL);
`);
// gw_canceled: the gateway already confirmed the cancellation (otherwise the daily job tries again).
if (!new Set(db.prepare('PRAGMA table_info(subscriptions)').all().map(c => c.name)).has('gw_canceled'))
  db.exec('ALTER TABLE subscriptions ADD COLUMN gw_canceled INTEGER NOT NULL DEFAULT 0');
{
  const have = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
  // cafe_at: when the yearly "cafezinho" message goes out (drawn at random); no_cafe: the person opted out; cafe_hide_at: banner dismissed.
  for (const [c, t] of [['cafe_at', 'INTEGER'], ['no_cafe', 'INTEGER NOT NULL DEFAULT 0'], ['cafe_hide_at', 'INTEGER']])
    if (!have.has(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${t}`);
}

export const enabled = G.enabled;
export const gatewayMode = G.mode;

// ---------- clock (tests can move it: KUKYLINK_TEST_CLOCK=1 reads the "test_clock" setting) ----------
const TEST = process.env.KUKYLINK_TEST_CLOCK === '1';
export const testMode = TEST;
export const clock = () => (TEST && Number(getSetting('test_clock'))) || now();
const BRT = t => new Date(t - 3 * 3600e3); // Brasília is UTC-3 all year
const brDay = t => BRT(t).toISOString().slice(0, 10);
const ddmm = t => BRT(t).toISOString().slice(5, 10).split('-').reverse().join('/');
export const inHours = (t = clock()) => { const h = BRT(t).getUTCHours(); return h >= 9 && h < 21; };
const YEAR = 365 * 864e5, DAY = 864e5, GRACE = 7 * DAY;

// ---------- CPF ----------
export function validCpf(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return null;
  for (const n of [9, 10]) {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
    if ((s * 10 % 11) % 10 !== Number(d[n])) return null;
  }
  return d;
}
export const maskCpf = d => d ? `•••.${d.slice(3, 6)}.•••-${d.slice(9)}` : '';

// The CPF is sealed with the same key as the SMTP password and TOTP secrets, and never logged.
export function getCustomer(uid) {
  const c = db.prepare('SELECT * FROM billing_customers WHERE user_id=?').get(uid);
  if (!c) return null;
  let cpf = null; try { cpf = unseal(c.cpf_sealed); } catch {}
  return {name: c.name, cpf, gw_customer: c.gw_customer};
}
function saveCustomer(uid, name, cpf) {
  const old = getCustomer(uid);
  const keepGw = old && old.cpf === cpf && old.name === name ? old.gw_customer : null; // new data: new customer at the gateway
  db.prepare(`INSERT INTO billing_customers(user_id,name,cpf_sealed,gw_customer,created_at) VALUES(?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET name=excluded.name, cpf_sealed=excluded.cpf_sealed, gw_customer=excluded.gw_customer`).run(uid, name, seal(cpf), keepGw, now());
  return keepGw;
}

// ---------- notices ----------
// Drippy-voice notice (frente B): notify(u, subject, text, {kind: 'drippy', button, image}). The template adds the greeting and the
// signature, so texts here have neither. Until security.mjs has it (no DRIPPY_IMG export), the button link goes in the text.
async function drippyNotify(u, subject, text, button, img = 'sorriso') {
  if (S.DRIPPY_IMG) return notify(u, subject, text, {kind: 'drippy', button, image: S.DRIPPY_IMG[img]});
  return notify(u, subject, text + (button ? `\n\n${button.label}: ${button.url}` : '')); // TODO frente B: goes away at the merge
}
let hooks = {planDone: () => {}, paidError: () => {}};
export const setHooks = h => { hooks = {...hooks, ...h}; };

// ---------- checkout ----------
const payRow = id => db.prepare('SELECT * FROM billing_payments WHERE id=?').get(id);
export const myPayment = (id, uid) => db.prepare('SELECT * FROM billing_payments WHERE id=? AND user_id=?').get(id, uid);
export const myPayments = uid => db.prepare('SELECT * FROM billing_payments WHERE user_id=? ORDER BY created_at DESC LIMIT 30').all(uid);
export const activeSub = uid => db.prepare("SELECT * FROM subscriptions WHERE user_id=? AND status IN ('pending','active','overdue') ORDER BY created_at DESC").get(uid);
export const paymentForOrder = (oid, uid) => db.prepare('SELECT id FROM billing_payments WHERE order_id=? AND user_id=?').get(oid, uid)?.id;

export async function checkout(user, plan, name, cpfIn) {
  if (!G.enabled()) return {error: 'O pagamento automático está desligado agora.'};
  if (!Object.hasOwn(P.PLANS, plan)) return {error: 'Plano não encontrado.'};
  name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const cpf = validCpf(cpfIn);
  if (name.length < 3 || !/\s/.test(name)) return {error: 'Escreva seu nome completo, como no documento.', field: 'nome'};
  if (!cpf) return {error: 'Esse CPF não é válido. Confira os números.', field: 'cpf'};
  const r = P.createOrder(user.id, plan);
  if (r.error) return {error: r.error};
  const open = db.prepare("SELECT id FROM billing_payments WHERE order_id=? AND status='pending'").get(r.order.id);
  if (open) return {payId: open.id};
  const sub = activeSub(user.id);
  if (G.recurring(plan) && sub && sub.status !== 'pending') return {error: 'Você já tem uma assinatura ativa. Para trocar de plano, cancele a atual em Meus pagamentos primeiro.'};
  // A manual order the person already said was paid stays for the admin; the gateway gets its own order.
  const order = r.order.status === 'claimed' && !r.order.gateway ? P.newGatewayOrder(user.id, plan) : r.order;
  let gwCustomer = saveCustomer(user.id, name, cpf), created = null;
  try {
    if (G.recurring(plan) && sub) { // an unpaid earlier attempt: cancel it at the gateway first, so its QR can't be paid later
      try { await gwCancel(sub); } catch (e) { console.error('asaas cancel anterior', e.status || '', e.message); return {error: 'Não consegui cancelar a tentativa anterior de pagamento. Tente de novo em alguns minutos.'}; }
      db.prepare("UPDATE billing_payments SET status='canceled' WHERE sub_id=? AND status='pending'").run(sub.id);
    }
    gwCustomer = await G.ensureCustomer({gwCustomer, name, cpf, email: user.email, userId: user.id});
    db.prepare('UPDATE billing_customers SET gw_customer=? WHERE user_id=?').run(gwCustomer, user.id);
    const id = randomUUID(), p = P.PLANS[plan], desc = plan === 'infinito' ? 'Kukylink Infinito' : `Kukylink Pro ${p.name}`;
    if (G.recurring(plan)) {
      const s = await G.createSubscription({customer: gwCustomer, plan, cents: p.price, description: desc, ref: id});
      created = {auth: s.auth, sub: s.sub};
      const sid = randomUUID();
      db.prepare('INSERT INTO subscriptions(id,user_id,plan,gw_customer,gw_sub,gw_auth,mode,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(sid, user.id, plan, gwCustomer, s.sub, s.auth, s.mode, 'pending', now(), now());
      db.prepare('INSERT INTO billing_payments(id,user_id,plan,order_id,sub_id,gw_payment,cents,qr_payload,qr_image,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(id, user.id, plan, order.id, sid, s.payment, p.price, s.payload || null, s.image || null, now());
    } else {
      const c = await G.createPayment({customer: gwCustomer, cents: p.price, description: desc, ref: id});
      created = {payment: c.id};
      db.prepare('INSERT INTO billing_payments(id,user_id,plan,order_id,gw_payment,cents,qr_payload,qr_image,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(id, user.id, plan, order.id, c.id, p.price, c.payload || null, c.image || null, now());
    }
    db.prepare("UPDATE orders SET gateway='asaas' WHERE id=?").run(order.id);
    return {payId: id};
  } catch (e) {
    console.error('asaas checkout', e.status || '', e.message);
    // Created at the gateway but not saved here: undo it, so no charge is left that nobody can see.
    if (created) await (created.payment ? G.deletePayment(created.payment) : G.cancelSubscription(created)).catch(e2 => console.error('asaas cobrança órfã', e2.status || '', e2.message));
    return {error: 'Não consegui gerar o Pix agora. Tente de novo em alguns minutos.'};
  }
}

// Cancels at the gateway (authorization and its subscription; a 404 counts as done) and here.
async function gwCancel(s) {
  if (G.enabled()) await G.cancelSubscription({auth: s.gw_auth, sub: s.gw_sub});
  db.prepare("UPDATE subscriptions SET status='canceled', gw_canceled=1, updated_at=? WHERE id=?").run(now(), s.id);
}
// Admin refunded a gateway order: stop the subscription it belongs to. The money goes back through the Asaas panel.
export async function cancelForOrder(orderId) {
  const b = db.prepare('SELECT sub_id FROM billing_payments WHERE order_id=? AND sub_id IS NOT NULL').get(orderId);
  const s = b && db.prepare("SELECT * FROM subscriptions WHERE id=?").get(b.sub_id);
  if (!s) return 'sem assinatura';
  if (s.status === 'canceled' && s.gw_canceled) return 'já cancelada';
  try { await gwCancel(s); return 'cancelada'; }
  catch (e) { console.error('asaas cancel (devolução)', e.status || '', e.message); db.prepare("UPDATE subscriptions SET status='canceled', updated_at=? WHERE id=?").run(now(), s.id); return 'falhou'; }
}

export async function cancelMine(uid) {
  const s = activeSub(uid);
  if (!s) return false;
  try { await gwCancel(s); } catch (e) { console.error('asaas cancel', e.status || '', e.message); return false; }
  return true;
}

// ---------- payments from the gateway (webhook and reconciliation) ----------
function findPayment(pm, create) {
  let row = pm.id && db.prepare('SELECT * FROM billing_payments WHERE gw_payment=?').get(pm.id);
  if (!row && pm.externalReference) row = db.prepare('SELECT * FROM billing_payments WHERE id=? AND (gw_payment IS NULL OR gw_payment=?)').get(pm.externalReference, pm.id);
  let sub = null;
  if (!row) {
    // The first cycle can arrive before AUTHORIZATION_ACTIVATED tells us the subscription id: match by the authorization too.
    // Field names for the authorization on a payment are not confirmed in the docs.
    const auth = pm.pixAutomaticAuthorizationId || pm.pixAutomaticAuthorization?.id || pm.authorizationId || null;
    sub = (pm.subscription && db.prepare('SELECT * FROM subscriptions WHERE gw_sub=? ORDER BY created_at DESC').get(pm.subscription))
      || (auth && db.prepare('SELECT * FROM subscriptions WHERE gw_auth=? ORDER BY created_at DESC').get(auth))
      || (pm.externalReference && db.prepare('SELECT * FROM subscriptions WHERE gw_auth=? ORDER BY created_at DESC').get(pm.externalReference)) || null;
    if (sub && pm.subscription && !sub.gw_sub) db.prepare('UPDATE subscriptions SET gw_sub=? WHERE id=?').run(pm.subscription, sub.id);
    if (sub) {
      row = db.prepare("SELECT * FROM billing_payments WHERE sub_id=? AND gw_payment IS NULL AND status='pending' ORDER BY created_at").get(sub.id);
      if (!row && create) { // a new cycle of the subscription
        const id = randomUUID();
        db.prepare('INSERT INTO billing_payments(id,user_id,plan,sub_id,gw_payment,cents,created_at) VALUES(?,?,?,?,?,?,?)')
          .run(id, sub.user_id, sub.plan, sub.id, pm.id, Math.round(Number(pm.value || 0) * 100) || P.PLANS[sub.plan].price, now());
        row = payRow(id);
      }
    }
  }
  if (row && !row.gw_payment && pm.id) { db.prepare('UPDATE billing_payments SET gw_payment=? WHERE id=?').run(pm.id, row.id); row.gw_payment = pm.id; }
  return row;
}

function markPaid(pm) {
  const row = findPayment(pm, true);
  if (!row) return 'desconhecido';
  if (row.status === 'paid' || row.status === 'erro') return 'repetido';
  let order = row.order_id && db.prepare("SELECT id FROM orders WHERE id=? AND status IN ('pending','claimed')").get(row.order_id);
  if (!order) order = P.newGatewayOrder(row.user_id, row.plan); // a new cycle, or the first order was already cleaned up
  const r = P.confirmOrder(order.id, 'asaas');
  db.prepare('UPDATE billing_customers SET last_paid_at=? WHERE user_id=?').run(now(), row.user_id); // money came in: tax records count from here
  if (r.error) { // e.g. Infinito sold out meanwhile: nothing is given, the admin refunds it in the Asaas panel
    db.prepare("UPDATE billing_payments SET status='erro', paid_at=?, order_id=? WHERE id=?").run(now(), order.id, row.id);
    db.prepare("UPDATE orders SET status='canceled', by='asaas' WHERE id=? AND status IN ('pending','claimed')").run(order.id);
    console.error('asaas pago mas', r.error);
    try { hooks.paidError({...row, order_id: order.id}, r.error); } catch {}
    return 'erro';
  }
  db.prepare("UPDATE billing_payments SET status='paid', paid_at=?, order_id=? WHERE id=?").run(now(), order.id, row.id);
  if (row.sub_id) db.prepare("UPDATE subscriptions SET status='active', next_due=?, overdue_at=NULL, overdue_ref=NULL, updated_at=? WHERE id=? AND status<>'canceled'")
    .run(r.until || null, now(), row.sub_id);
  try { hooks.planDone(row.user_id, row.plan, r.until); } catch {}
  return 'pago';
}

function markOverdue(pm) {
  const row = findPayment(pm, true);
  if (!row || row.status === 'paid') return 'ignorado';
  db.prepare("UPDATE billing_payments SET status='overdue' WHERE id=?").run(row.id);
  if (!row.sub_id) return 'vencido'; // an abandoned one-off Pix: nobody gets chased for it
  const s = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(row.sub_id);
  if (!s || s.status === 'canceled' || s.overdue_ref === row.id) return 'vencido';
  if (s.status === 'pending') { // the first charge was never paid: drop the attempt, no grace and no reminders
    db.prepare("UPDATE subscriptions SET status='canceled', updated_at=? WHERE id=?").run(now(), s.id);
    gwCancel(s).catch(e => console.error('asaas cancel (abandonada)', e.status || '', e.message)); // the daily job retries
    return 'abandonado';
  }
  db.prepare("UPDATE subscriptions SET status='overdue', overdue_at=?, overdue_ref=?, updated_at=? WHERE id=?").run(clock(), row.id, now(), s.id);
  // 7 days of grace while the bank retries or the person pays by hand, only for someone whose paid time is still running.
  db.prepare('UPDATE users SET plan_until=? WHERE id=? AND lifetime=0 AND plan_until>? AND plan_until<?').run(clock() + GRACE, s.user_id, clock(), clock() + GRACE);
  return 'vencido';
}

const authStatus = (id, status) => id && db.prepare("UPDATE subscriptions SET status=?, updated_at=? WHERE gw_auth=? AND status<>'canceled'").run(status, now(), id).changes;

// Event names confirmed in the docs: PAYMENT_*, PIX_AUTOMATIC_RECURRING_AUTHORIZATION_*, PIX_AUTOMATIC_RECURRING_PAYMENT_INSTRUCTION_*,
// INVOICE_*. Body keys "payment" and "authorization" are confirmed; "invoice" and "paymentInstruction" are assumed.
function apply(ev) {
  const t = ev.event, pm = ev.payment;
  if ((t === 'PAYMENT_RECEIVED' || t === 'PAYMENT_CONFIRMED') && pm) return markPaid(pm);
  if (t === 'PAYMENT_OVERDUE' && pm) return markOverdue(pm);
  if (t === 'PAYMENT_CREATED' && pm) { findPayment(pm, true); return 'criado'; }
  if (t === 'PAYMENT_DELETED' && pm) { const r = findPayment(pm, false); if (r && r.status === 'pending') db.prepare("UPDATE billing_payments SET status='canceled' WHERE id=?").run(r.id); return 'apagado'; }
  if (t === 'PIX_AUTOMATIC_RECURRING_AUTHORIZATION_ACTIVATED') {
    const a = ev.authorization || {};
    if (a.subscriptionId) db.prepare('UPDATE subscriptions SET gw_sub=COALESCE(gw_sub, ?) WHERE gw_auth=?').run(a.subscriptionId, a.id);
    db.prepare("UPDATE subscriptions SET status=CASE WHEN status='pending' THEN 'active' ELSE status END, updated_at=? WHERE gw_auth=?").run(now(), a.id);
    return 'autorizado';
  }
  if (/^PIX_AUTOMATIC_RECURRING_AUTHORIZATION_(CANCELLED|EXPIRED|REFUSED)$/.test(t)) { authStatus(ev.authorization?.id, 'canceled'); return 'cancelado'; }
  if (t === 'PIX_AUTOMATIC_RECURRING_PAYMENT_INSTRUCTION_REFUSED') {
    const i = ev.paymentInstruction || ev.recurringPaymentInstruction || {}; // body key not confirmed
    const sub = i.authorizationId && db.prepare('SELECT * FROM subscriptions WHERE gw_auth=?').get(i.authorizationId);
    if (sub && i.paymentId) return markOverdue({id: i.paymentId, subscription: sub.gw_sub});
    return 'ignorado';
  }
  if (t === 'INVOICE_AUTHORIZED') {
    const inv = ev.invoice || {};
    const url = /^https:\/\//.test(inv.pdfUrl || '') ? inv.pdfUrl : null;
    if (inv.payment && url) db.prepare('UPDATE billing_payments SET nfse_url=? WHERE gw_payment=?').run(url, inv.payment);
    return 'nota';
  }
  return 'ignorado';
}

// Same token? Compared as hashes so the lengths match and the time does not depend on the content.
export function tokenOk(got) {
  const want = G.webhookToken();
  if (!want || !got) return false;
  const h = s => createHash('sha256').update(String(s)).digest();
  return timingSafeEqual(h(got), h(want));
}
// Asaas delivers at least once: the event id makes a repeated delivery a no-op.
export function handleWebhook(ev) {
  if (!ev || typeof ev.id !== 'string' || typeof ev.event !== 'string') return {status: 'invalido'};
  const hashed = createHash('sha256').update(JSON.stringify(ev)).digest('hex'), id = ev.id.slice(0, 100);
  // Synchronous from here on (no other request runs in between); confirmOrder opens its own transaction.
  const ins = db.prepare('INSERT INTO billing_events(event_id,type,payload_hash,at) VALUES(?,?,?,?) ON CONFLICT(event_id) DO NOTHING').run(id, ev.event.slice(0, 80), hashed, now());
  if (!ins.changes) return {status: 'repetido'};
  let status;
  try { status = apply(ev); }
  catch (e) { db.prepare('DELETE FROM billing_events WHERE event_id=?').run(id); throw e; } // Asaas sends it again
  if (status === 'desconhecido') { // not ours yet (e.g. paid before the authorization was activated): keep it and try again later
    db.prepare('DELETE FROM billing_events WHERE event_id=?').run(id);
    db.prepare('INSERT INTO billing_pending(event_id,body,at) VALUES(?,?,?) ON CONFLICT(event_id) DO NOTHING').run(id, JSON.stringify(ev), now());
    return {status: 'guardado'};
  }
  if (status !== 'ignorado') retryPending();
  return {status};
}
// Events kept for later run again whenever something new arrives, and every hour.
export function retryPending() {
  for (const p of db.prepare('SELECT * FROM billing_pending ORDER BY at').all()) {
    const ev = JSON.parse(p.body);
    const ins = db.prepare('INSERT INTO billing_events(event_id,type,payload_hash,at) VALUES(?,?,?,?) ON CONFLICT(event_id) DO NOTHING')
      .run(p.event_id, String(ev.event).slice(0, 80), createHash('sha256').update(p.body).digest('hex'), now());
    if (!ins.changes) { db.prepare('DELETE FROM billing_pending WHERE event_id=?').run(p.event_id); continue; }
    let status;
    try { status = apply(ev); } catch (e) { status = 'desconhecido'; console.error('asaas evento guardado', e.message); }
    if (status === 'desconhecido') db.prepare('DELETE FROM billing_events WHERE event_id=?').run(p.event_id);
    else db.prepare('DELETE FROM billing_pending WHERE event_id=?').run(p.event_id);
  }
}

// Daily: asks Asaas about charges still open here, in case a webhook got lost.
export async function reconcile() {
  if (!G.enabled()) return 0;
  let fixed = 0;
  const open = db.prepare("SELECT * FROM billing_payments WHERE status IN ('pending','overdue') AND gw_payment IS NOT NULL AND created_at>?").all(now() - 40 * DAY);
  for (const r of open) {
    try {
      const pm = await G.getPayment(r.gw_payment);
      if (['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(pm.status)) { if (markPaid(pm) === 'pago') fixed++; }
    } catch (e) { console.error('asaas reconcile', e.status || '', e.message); }
  }
  for (const s of db.prepare("SELECT * FROM subscriptions WHERE status IN ('active','overdue','pending') AND gw_sub IS NOT NULL").all()) {
    try {
      for (const pm of await G.listPayments({subscription: s.gw_sub, status: 'RECEIVED'})) {
        if (db.prepare("SELECT 1 FROM billing_payments WHERE gw_payment=? AND status='paid'").get(pm.id)) continue;
        if (markPaid(pm) === 'pago') fixed++;
      }
    } catch (e) { console.error('asaas reconcile sub', e.status || '', e.message); }
  }
  return fixed;
}

// Name and CPF are kept 5 years after the last payment (tax records), then deleted. Customers who never paid go after 30 days.
// Rows of deleted accounts: reminders go now; subscriptions are canceled at the gateway.
export async function cleanupBilling() {
  db.prepare('DELETE FROM billing_customers WHERE (last_paid_at IS NOT NULL AND last_paid_at<?) OR (last_paid_at IS NULL AND created_at<?)').run(now() - 5 * YEAR - 2 * DAY, now() - 30 * DAY);
  db.prepare('DELETE FROM billing_events WHERE at<?').run(now() - 90 * DAY);
  db.prepare('DELETE FROM reminders WHERE at<? OR user_id NOT IN (SELECT id FROM users)').run(now() - 2 * YEAR);
  db.prepare("UPDATE billing_payments SET qr_payload=NULL, qr_image=NULL WHERE status<>'pending' AND qr_image IS NOT NULL").run();
  db.prepare("DELETE FROM billing_payments WHERE status IN ('pending','canceled','overdue') AND created_at<?").run(now() - 90 * DAY);
  for (const p of db.prepare('SELECT event_id FROM billing_pending WHERE at<?').all(now() - 30 * DAY)) {
    console.error('asaas evento sem dono descartado', p.event_id);
    db.prepare('DELETE FROM billing_pending WHERE event_id=?').run(p.event_id);
  }
  // Accounts deleted with a live subscription, and cancellations the gateway did not confirm yet.
  for (const s of db.prepare(`SELECT * FROM subscriptions WHERE (status<>'canceled' AND user_id NOT IN (SELECT id FROM users))
    OR (status='canceled' AND gw_canceled=0 AND (gw_auth IS NOT NULL OR gw_sub IS NOT NULL))`).all()) {
    try { await gwCancel(s); } catch (e) { console.error('asaas cancel (diário)', e.status || '', e.message); }
  }
}

// ---------- Drippy reminders ----------
const n = v => Number(v).toLocaleString('pt-BR');
const plural = (v, one, many) => `${n(v)} ${v === 1 ? one : many}`;
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' e ' + a.at(-1);

export function usage(uid) {
  const ais = db.prepare("SELECT count(DISTINCT client_id) n FROM oauth_tokens WHERE user_id=? AND kind='refresh'").get(uid).n
    + db.prepare('SELECT count(*) n FROM api_tokens WHERE user_id=? AND device_id IS NULL').get(uid).n;
  return {ais, devices: db.prepare('SELECT count(*) n FROM devices WHERE user_id=?').get(uid).n,
    calls: db.prepare('SELECT COALESCE(SUM(n),0) n FROM calls WHERE user_id=?').get(uid).n};
}
export function cafeText(u, t = clock()) {
  const days = Math.max(Math.floor((t - u.created_at) / DAY), 1), us = usage(u.id), tr = P.tier(u.id);
  const facts = [us.ais && `conectou ${plural(us.ais, 'IA', 'IAs')}`, us.devices && plural(us.devices, 'dispositivo', 'dispositivos'),
    us.calls && `fez ${plural(us.calls, 'pedido', 'pedidos')}`].filter(Boolean);
  // "conectou 3 IAs, 2 dispositivos e fez 10 pedidos": the devices ride on "conectou" when the AIs are there.
  if (!us.ais && us.devices) facts[0] = 'conectou ' + facts[0];
  const head = tr.kind === 'infinito' ? `Você usa o Kukylink há ${plural(days, 'dia', 'dias')} e é da realeza do Kukylink 👑`
    : tr.pro ? `Você usa o Kukylink há ${plural(days, 'dia', 'dias')} (no plano Pro, obrigada por apoiar!)`
      : `Você usa o Kukylink há ${plural(days, 'dia', 'dias')} e a gente nunca cobrou nada`;
  return `${head}${facts.length ? `${tr.kind === 'infinito' || !tr.pro ? '. Você já' : ', já'} ${list(facts)}` : ''}. Parece que gostou, né? 🥹 ` +
    'Que tal me ajudar a comprar o pão ou patrocinar o cafezinho? Qualquer 1 real já me deixa muito feliz ☕' +
    `\n\nNão quer mais receber o cafezinho? É só marcar em ${BASE}/painel/seguranca#cafezinho`;
}

const sentToday = (uid, t) => db.prepare('SELECT at FROM reminders WHERE user_id=? AND at>?').all(uid, t - 2 * DAY).some(r => brDay(r.at) === brDay(t));
const countRef = (uid, kind, ref) => db.prepare('SELECT count(*) n FROM reminders WHERE user_id=? AND kind=? AND ref=?').get(uid, kind, ref).n;
const drawCafe = (created, t) => Math.max(t, created + 30 * DAY) + randomInt(0, YEAR);

async function send(t, uid, kind, ref, subject, text, button, img) {
  const u = getUserSec(uid);
  if (!u) return false;
  db.prepare('INSERT INTO reminders(user_id,kind,ref,at) VALUES(?,?,?,?)').run(uid, kind, ref, t);
  await drippyNotify(u, subject, text, button, img).catch(() => {});
  return true;
}

// Every hour: at most 1 message per person per day, 3 per charge, only 9h to 21h in Brasília, never billing for admins.
export async function remindersTick() {
  const t = clock(), out = {sent: []};
  for (const u of db.prepare('SELECT id, created_at FROM users WHERE cafe_at IS NULL AND is_admin=0').all())
    db.prepare('UPDATE users SET cafe_at=? WHERE id=?').run(drawCafe(u.created_at, t), u.id);
  if (!inHours(t)) return {...out, skipped: 'fora do horário'};
  const done = new Set();
  const go = async (uid, ...a) => { if (done.has(uid) || sentToday(uid, t)) return false; done.add(uid); if (!await send(t, uid, ...a)) return false; out.sent.push({uid, kind: a[0]}); return true; };
  const base = 'SELECT id FROM users WHERE id=? AND is_admin=0 AND disabled=0';

  // 1. Pix Automático failed / subscription charge overdue: day 0, day 3, and at the end of the 7-day grace.
  for (const s of db.prepare("SELECT * FROM subscriptions WHERE status='overdue' AND overdue_ref IS NOT NULL").all()) {
    if (!db.prepare(base).get(s.user_id)) continue;
    const sent = countRef(s.user_id, 'overdue', s.overdue_ref), age = t - s.overdue_at;
    const url = `${BASE}/pagamentos/p/${s.overdue_ref}`;
    if (sent === 0) await go(s.user_id, 'overdue', s.overdue_ref, 'Kukylink: meu Pix não caiu 🥺',
      'Passando aqui pra lembrar que meu Pix não caiu aqui 🥺 Se tiver um tempinho pra dar uma olhada aí no seu financeiro, eu agradeço demais!', {label: 'Pagar', url});
    else if (sent === 1 && age >= 3 * DAY) await go(s.user_id, 'overdue', s.overdue_ref, 'Kukylink: lembrete do Pix',
      'Ainda não vi seu Pix por aqui 🥺 Se já pagou, pode ignorar. Se não, dá pra pagar pelo botão, rapidinho.', {label: 'Pagar', url});
    else if (sent === 2 && age >= GRACE) {
      const until = db.prepare('SELECT plan_until, lifetime FROM users WHERE id=?').get(s.user_id);
      const ok = until.lifetime || until.plan_until > t
        ? await go(s.user_id, 'overdue', s.overdue_ref, 'Kukylink: sua assinatura foi encerrada',
          `Como o Pix não caiu, encerrei a renovação automática${until.lifetime ? '' : `, mas você continua com o Pro até ${ddmm(until.plan_until)}`} 💛 Quando quiser renovar, é só escolher um plano.`, {label: 'Ver planos', url: `${BASE}/planos`})
        : await go(s.user_id, 'overdue', s.overdue_ref, 'Kukylink: sua conta voltou para o Free',
          'Como o Pix não caiu, sua conta voltou para o plano Free. Fica tranquilo: nada foi apagado e tudo continua funcionando dentro do limite do Free 💛 Quando quiser voltar pro Pro, é só escolher um plano.', {label: 'Ver planos', url: `${BASE}/planos`});
      if (ok) {
        db.prepare("UPDATE subscriptions SET status='canceled', updated_at=? WHERE id=?").run(now(), s.id);
        await gwCancel(s).catch(e => console.error('asaas cancel (carência)', e.status || '', e.message)); // the daily job retries
      }
    }
  }
  // 2. Plan ends in 3 days and nothing renews it automatically.
  for (const u of db.prepare(`SELECT id, plan_until FROM users WHERE is_admin=0 AND disabled=0 AND lifetime=0 AND plan_until>? AND plan_until<=?
    AND id NOT IN (SELECT user_id FROM subscriptions WHERE status IN ('active','overdue') AND mode='pix_auto')`).all(t, t + 3 * DAY)) {
    const ref = 'renew:' + u.plan_until;
    if (countRef(u.id, 'renew', ref)) continue;
    const open = db.prepare("SELECT b.id FROM billing_payments b JOIN subscriptions s ON s.id=b.sub_id WHERE b.user_id=? AND b.status='pending' AND s.status='active' AND b.qr_payload IS NOT NULL ORDER BY b.created_at DESC").get(u.id);
    await go(u.id, 'renew', ref, 'Kukylink: seu Pro vence logo', `Passando pra lembrar que seu Pro vence dia ${ddmm(u.plan_until)}. Quer renovar? 💛`,
      {label: 'Renovar', url: open ? `${BASE}/pagamentos/p/${open.id}` : `${BASE}/planos`});
  }
  // 3. The yearly cafezinho, on a random day, for every plan (accounts with 30+ days that did not opt out).
  for (const u of db.prepare('SELECT id, created_at FROM users WHERE is_admin=0 AND disabled=0 AND minor=0 AND no_cafe=0 AND cafe_at<=? AND created_at<=?').all(t, t - 30 * DAY)) {
    if (!await go(u.id, 'cafe', brDay(t), 'Kukylink: um cafezinho? ☕', cafeText(u, t), {label: 'Pagar um cafezinho', url: `${BASE}/cafe`}, 'coracao')) continue;
    db.prepare('UPDATE users SET cafe_at=? WHERE id=?').run(t + randomInt(30 * DAY, YEAR), u.id);
  }
  return out;
}

// Banner on the dashboard: a charge to pay (orange) or the latest cafezinho (discreet, can be dismissed).
export function banner(uid) {
  const s = db.prepare("SELECT overdue_ref FROM subscriptions WHERE user_id=? AND status='overdue' AND overdue_ref IS NOT NULL").get(uid);
  if (s) return {kind: 'pay', url: `/pagamentos/p/${s.overdue_ref}`, text: 'Meu Pix não caiu 🥺 Dá uma olhadinha no pagamento do seu plano?'};
  const p = G.enabled() && db.prepare("SELECT id FROM billing_payments WHERE user_id=? AND status='pending' AND qr_payload IS NOT NULL AND created_at>? ORDER BY created_at DESC").get(uid, now() - DAY);
  if (p) return {kind: 'pay', url: `/pagamentos/p/${p.id}`, text: 'Seu Pix está esperando: o plano é liberado assim que ele cair.'};
  const c = db.prepare("SELECT max(at) at FROM reminders WHERE user_id=? AND kind='cafe'").get(uid).at;
  const u = db.prepare('SELECT cafe_hide_at, no_cafe FROM users WHERE id=?').get(uid);
  if (c && clock() - c < 14 * DAY && !u.no_cafe && (u.cafe_hide_at || 0) < c) return {kind: 'cafe', url: '/cafe', text: 'Curtindo o Kukylink? Um cafezinho de qualquer valor me deixa muito feliz ☕'};
  return null;
}
export const hideCafe = uid => db.prepare('UPDATE users SET cafe_hide_at=? WHERE id=?').run(clock(), uid);
export const setNoCafe = (uid, off) => db.prepare('UPDATE users SET no_cafe=? WHERE id=?').run(off ? 1 : 0, uid);
export const noCafe = uid => !!db.prepare('SELECT no_cafe FROM users WHERE id=?').get(uid)?.no_cafe;

// Hourly job (reminders) plus, once a day, reconciliation and data cleanup.
export async function hourly() {
  try { retryPending(); } catch (e) { console.error('eventos guardados', e.message); }
  try { await remindersTick(); } catch (e) { console.error('lembretes', e.message); }
  if (now() - Number(getSetting('billing_daily_at') || 0) > DAY - 600e3) {
    setSetting('billing_daily_at', now());
    try { await reconcile(); await cleanupBilling(); } catch (e) { console.error('cobrança diária', e.message); }
  }
}

// Charges created by the gateway itself (new cycles, failed Pix Automático) come without a QR: fetch it when someone opens the page.
export async function ensureQr(b) {
  if (b.qr_payload || !b.gw_payment || !['pending', 'overdue'].includes(b.status) || !G.enabled()) return b;
  try {
    const q = await G.pixQr(b.gw_payment);
    if (q.payload) db.prepare('UPDATE billing_payments SET qr_payload=?, qr_image=? WHERE id=?').run(q.payload, q.image || null, b.id);
    return {...b, qr_payload: q.payload || null, qr_image: q.image || null};
  } catch { return b; }
}
