// Automatic billing through the payment gateway (src/gateway-mercadopago.mjs): one-off Pix with a dynamic QR, subscriptions on the
// card, the payment webhook (already fetched and normalized by the adapter), daily reconciliation, and the Drippy reminders
// (renewal, failed charge, yearly "cafezinho"). With the gateway off nothing here changes the manual Pix flow; only the reminders run.
import {createHash, randomInt} from 'node:crypto';
import {db, now, randomUUID} from './db.mjs';
import {getSetting, setSetting} from './traffic.mjs';
import {BASE} from './session.mjs';
import * as S from './security.mjs';
const {notify, getUserSec} = S;
import * as P from './plans.mjs';
import * as G from './gateway-mercadopago.mjs';

// ---------- schema ----------
db.exec(`
CREATE TABLE IF NOT EXISTS subscriptions(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan TEXT NOT NULL, gateway TEXT NOT NULL DEFAULT '${G.NAME}',
  gw_customer TEXT, gw_sub TEXT, mode TEXT, status TEXT NOT NULL DEFAULT 'pending', next_due INTEGER, overdue_at INTEGER, overdue_ref TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS subscriptions_user ON subscriptions(user_id);
CREATE TABLE IF NOT EXISTS billing_payments(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan TEXT NOT NULL, order_id TEXT, sub_id TEXT,
  gw_payment TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'pending', cents INTEGER NOT NULL, qr_payload TEXT, qr_image TEXT,
  created_at INTEGER NOT NULL, paid_at INTEGER);
CREATE INDEX IF NOT EXISTS billing_payments_user ON billing_payments(user_id, created_at);
CREATE TABLE IF NOT EXISTS billing_events(event_id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, payload_hash TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reminders(user_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS reminders_user ON reminders(user_id, at);
CREATE TABLE IF NOT EXISTS billing_pending(event_id TEXT PRIMARY KEY, body TEXT NOT NULL, at INTEGER NOT NULL);
-- The gateway only needs the email now: the old name + sealed tax id table goes away with its data.
DROP TABLE IF EXISTS billing_customers;
`);
{
  const cols = t => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
  const sub = cols('subscriptions'), pay = cols('billing_payments');
  // gw_canceled: the gateway already confirmed the cancellation (otherwise the daily job tries again).
  if (!sub.has('gw_canceled')) db.exec('ALTER TABLE subscriptions ADD COLUMN gw_canceled INTEGER NOT NULL DEFAULT 0');
  if (sub.has('gw_auth')) db.exec('ALTER TABLE subscriptions DROP COLUMN gw_auth');
  if (pay.has('nfse_url')) db.exec('ALTER TABLE billing_payments DROP COLUMN nfse_url');
  // checkout_url: hosted page where a subscription is authorized; expires_at: when the Pix QR stops working; dev: test mode charge.
  for (const [c, t] of [['checkout_url', 'TEXT'], ['expires_at', 'INTEGER'], ['dev', 'INTEGER NOT NULL DEFAULT 0']])
    if (!pay.has(c)) db.exec(`ALTER TABLE billing_payments ADD COLUMN ${c} ${t}`);
  // Only one gateway ever existed in production: rows of an earlier one are adopted by the current one.
  db.prepare('UPDATE subscriptions SET gateway=? WHERE gateway<>?').run(G.NAME, G.NAME);
  db.prepare('UPDATE orders SET gateway=? WHERE gateway IS NOT NULL AND gateway<>?').run(G.NAME, G.NAME);
  db.prepare("UPDATE subscriptions SET mode='auto' WHERE mode='pix_auto'").run();
  const have = cols('users');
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

// ---------- notices ----------
// Drippy-voice notice: notify(u, subject, text, {kind: 'drippy', button, image}). The template adds the greeting and the signature.
async function drippyNotify(u, subject, text, button, img = 'sorriso') {
  if (S.DRIPPY_IMG) return notify(u, subject, text, {kind: 'drippy', button, image: S.DRIPPY_IMG[img]});
  return notify(u, subject, text + (button ? `\n\n${button.label}: ${button.url}` : ''));
}
let hooks = {planDone: () => {}, paidError: () => {}, adminNotice: () => {}};
export const setHooks = h => { hooks = {...hooks, ...h}; };
const log = (what, e) => console.error('pagamento:', what, e?.status || '', e?.message || e || '');

// ---------- checkout ----------
const payRow = id => db.prepare('SELECT * FROM billing_payments WHERE id=?').get(id);
export const getPayment = payRow;
export const myPayment = (id, uid) => db.prepare('SELECT * FROM billing_payments WHERE id=? AND user_id=?').get(id, uid);
export const myPayments = uid => db.prepare('SELECT * FROM billing_payments WHERE user_id=? ORDER BY created_at DESC LIMIT 30').all(uid);
export const activeSub = uid => db.prepare("SELECT * FROM subscriptions WHERE user_id=? AND status IN ('pending','active','overdue') ORDER BY created_at DESC").get(uid);
export const paymentForOrder = (oid, uid) => db.prepare('SELECT id FROM billing_payments WHERE order_id=? AND user_id=?').get(oid, uid)?.id;
const desc = plan => plan === 'infinito' ? 'Kukylink Infinito' : `Kukylink Pro ${P.PLANS[plan].name}`;
const expired = b => b.expires_at && b.expires_at <= now();

// Returns {payId} (one-off Pix shown on our page), {payId, redirect} (subscription checkout on the gateway's page), {needDoc} (the
// gateway wants the payer's CPF for the Pix: the site asks once; extra.doc goes only to the gateway, never into a table or a log) or {error}.
// The row is saved before calling the gateway, so a payment for that externalId always finds its owner.
export async function checkout(user, plan, extra = {}) {
  if (!G.enabled()) return {error: 'O pagamento automático está desligado agora.'};
  if (!Object.hasOwn(P.PLANS, plan)) return {error: 'Plano não encontrado.'};
  const r = P.createOrder(user.id, plan);
  if (r.error) return {error: r.error};
  const sub = activeSub(user.id);
  if (G.recurring(plan) && sub && sub.status !== 'pending') return {error: 'Você já tem uma assinatura ativa. Para trocar de plano, cancele a atual em Meus pagamentos primeiro.'};
  for (const o of db.prepare("SELECT * FROM billing_payments WHERE order_id=? AND status='pending' ORDER BY created_at DESC").all(r.order.id)) {
    if (o.qr_payload && !expired(o)) return {payId: o.id};
    if (o.checkout_url && sub && o.sub_id === sub.id) return {payId: o.id, redirect: o.checkout_url};
    if (o.qr_payload) db.prepare("UPDATE billing_payments SET status='canceled' WHERE id=? AND status='pending'").run(o.id); // the QR expired
  }
  // A manual order the person already said was paid stays for the admin; the gateway gets its own order.
  const order = r.order.status === 'claimed' && !r.order.gateway ? P.newGatewayOrder(user.id, plan) : r.order;
  if (sub && sub.status === 'pending') { // an unpaid earlier subscription attempt: drop it here (a late payment still counts, see markPaid)
    try { await gwCancel(sub); } catch (e) { log('cancelar tentativa anterior', e); return {error: 'Não consegui cancelar a tentativa anterior de pagamento. Tente de novo em alguns minutos.'}; }
    db.prepare("UPDATE billing_payments SET status='canceled' WHERE sub_id=? AND status='pending'").run(sub.id);
  }
  const id = randomUUID(), p = P.PLANS[plan];
  db.prepare('INSERT INTO billing_payments(id,user_id,plan,order_id,cents,created_at) VALUES(?,?,?,?,?,?)').run(id, user.id, plan, order.id, p.price, now());
  db.prepare('UPDATE orders SET gateway=? WHERE id=?').run(G.NAME, order.id);
  try {
    if (G.recurring(plan)) {
      try {
        const c = await G.createSubscriptionCheckout({plan, ref: id, email: user.email, reason: desc(plan), price: p.price, siteUrl: BASE, notifyUrl: BASE + '/pagamentos/webhook'});
        const sid = randomUUID();
        db.prepare("INSERT INTO subscriptions(id,user_id,plan,gateway,gw_customer,mode,status,created_at,updated_at) VALUES(?,?,?,?,NULL,'auto','pending',?,?)")
          .run(sid, user.id, plan, G.NAME, now(), now());
        db.prepare('UPDATE billing_payments SET sub_id=?, checkout_url=?, dev=? WHERE id=?').run(sid, c.url, G.mode() === 'teste' ? 1 : 0, id);
        return {payId: id, redirect: c.url};
      } catch (e) {
        if (!G.unavailable(e)) throw e;
        log('assinatura recusada (conta sem verificação ou ciclo não aceito), vai um Pix avulso do período', e);
      }
    }
    const c = await G.createPixCharge({cents: p.price, description: desc(plan), ref: id, email: user.email, doc: extra.doc, notifyUrl: BASE + '/pagamentos/webhook'});
    db.prepare('UPDATE billing_payments SET gw_payment=?, qr_payload=?, qr_image=?, expires_at=?, dev=? WHERE id=?')
      .run(c.id, c.payload || null, c.image || null, c.expiresAt, c.dev ? 1 : 0, id);
    return {payId: id};
  } catch (e) {
    db.prepare('DELETE FROM billing_payments WHERE id=?').run(id);
    if (G.needsDocument(e)) return extra.doc ? {needDoc: true, error: 'O Mercado Pago não aceitou esse CPF. Confira os números e tente de novo.'} : {needDoc: true};
    log('checkout', e);
    return {error: 'Não consegui gerar o pagamento agora. Tente de novo em alguns minutos.'};
  }
}

// Cancels at the gateway (a subscription that never got a gateway id has nothing to cancel there) and here.
async function gwCancel(s) {
  if (s.gw_sub && G.enabled()) await G.cancelSubscription(s.gw_sub);
  db.prepare("UPDATE subscriptions SET status='canceled', gw_canceled=?, updated_at=? WHERE id=?").run(s.gw_sub && G.enabled() ? 1 : 0, now(), s.id);
}

// Admin refunded a gateway order: a one-off Pix goes back through the API; a subscription is stopped (the money of a subscription
// charge goes back through the gateway's panel).
export async function refundForOrder(orderId) {
  const b = db.prepare('SELECT * FROM billing_payments WHERE order_id=? ORDER BY paid_at DESC').get(orderId);
  const out = {refund: 'manual', sub: 'sem assinatura'};
  if (!b) return out;
  if (!b.sub_id && b.gw_payment && b.status === 'paid') {
    try { await G.refundPix(b.gw_payment, b.cents); out.refund = 'feito'; db.prepare("UPDATE billing_payments SET status='refunded' WHERE id=?").run(b.id); }
    catch (e) { log('reembolso', e); out.refund = 'falhou'; out.why = e.message; }
  }
  const s = b.sub_id && db.prepare('SELECT * FROM subscriptions WHERE id=?').get(b.sub_id);
  if (s) {
    if (s.status === 'canceled' && (s.gw_canceled || !s.gw_sub)) out.sub = 'já cancelada';
    else try { await gwCancel(s); out.sub = 'cancelada'; }
    catch (e) { log('cancelar (devolução)', e); db.prepare("UPDATE subscriptions SET status='canceled', updated_at=? WHERE id=?").run(now(), s.id); out.sub = 'falhou'; }
  }
  return out;
}

export async function cancelMine(uid) {
  const s = activeSub(uid);
  if (!s) return false;
  try { await gwCancel(s); } catch (e) { log('cancelar', e); return false; }
  return true;
}

// Tests only (the mock): the admin marks a one-off Pix as paid at the gateway, which then sends the normal webhook.
export async function simulate(id) {
  const b = payRow(id);
  if (!b || !b.gw_payment || b.sub_id || b.status !== 'pending' || !G.simulable()) return false;
  try { await G.simulatePix(b.gw_payment); return true; } catch (e) { log('simular', e); return false; }
}

// ---------- events from the gateway (webhook and reconciliation), already normalized ----------
// ev: {kind, ref (our billing_payments.id), gwPayment, gwSub, amount}. Lookup order: the gateway's payment id, then our reference
// (only while it has no payment id yet, or the same one), then the subscription (a new cycle gets its own row when create is set).
function findPayment(ev, create) {
  let row = ev.gwPayment && db.prepare('SELECT * FROM billing_payments WHERE gw_payment=?').get(ev.gwPayment);
  if (!row && ev.ref) row = db.prepare('SELECT * FROM billing_payments WHERE id=? AND (gw_payment IS NULL OR gw_payment=?)').get(ev.ref, ev.gwPayment || '');
  if (!row) {
    const sub = findSub(ev);
    if (sub) {
      row = db.prepare("SELECT * FROM billing_payments WHERE sub_id=? AND gw_payment IS NULL AND status='pending' ORDER BY created_at").get(sub.id);
      if (!row && create && ev.gwPayment) { // a new cycle of the subscription
        const id = randomUUID();
        db.prepare('INSERT INTO billing_payments(id,user_id,plan,sub_id,gw_payment,cents,created_at) VALUES(?,?,?,?,?,?,?)')
          .run(id, sub.user_id, sub.plan, sub.id, ev.gwPayment, ev.amount || P.PLANS[sub.plan].price, now());
        row = payRow(id);
      }
    }
  }
  if (row && !row.gw_payment && ev.gwPayment) { db.prepare('UPDATE billing_payments SET gw_payment=? WHERE id=?').run(ev.gwPayment, row.id); row.gw_payment = ev.gwPayment; }
  if (row?.sub_id) findSub({...ev, ref: row.id});
  return row;
}
// The subscription by its gateway id, or through our reference; learns the gateway id the first time it shows up.
function findSub(ev) {
  let sub = ev.gwSub && db.prepare('SELECT * FROM subscriptions WHERE gw_sub=? ORDER BY created_at DESC').get(ev.gwSub);
  if (!sub && ev.ref) sub = db.prepare('SELECT s.* FROM subscriptions s JOIN billing_payments b ON b.sub_id=s.id WHERE b.id=?').get(ev.ref);
  if (sub && ev.gwSub && !sub.gw_sub) {
    // A canceled attempt that turns out to exist at the gateway: the daily job cancels it there too.
    db.prepare('UPDATE subscriptions SET gw_sub=?, gw_canceled=0 WHERE id=?').run(ev.gwSub, sub.id);
    sub.gw_sub = ev.gwSub; sub.gw_canceled = 0;
  }
  return sub || null;
}

function markPaid(ev) {
  const row = findPayment(ev, true);
  if (!row) return 'desconhecido';
  if (['paid', 'erro', 'refunded', 'disputa', 'perdido'].includes(row.status)) return 'repetido';
  // Defense in depth: what was really paid (read back from the gateway) must match the plan's price; otherwise nothing is given.
  const wrong = ev.amount != null && ev.amount !== P.PLANS[row.plan]?.price ? 'valor pago diferente do preço do plano' : null;
  let order = row.order_id && db.prepare("SELECT id FROM orders WHERE id=? AND status IN ('pending','claimed')").get(row.order_id);
  if (wrong) {
    db.prepare("UPDATE billing_payments SET status='erro', paid_at=?, qr_payload=NULL, qr_image=NULL WHERE id=?").run(now(), row.id);
    if (order) db.prepare("UPDATE orders SET status='canceled', by=? WHERE id=? AND status IN ('pending','claimed')").run(G.NAME, order.id);
    log('pago mas sem plano', wrong);
    try { hooks.paidError(row, wrong); } catch {}
    return 'erro';
  }
  if (!order) order = P.newGatewayOrder(row.user_id, row.plan); // a new cycle, or the first order was already cleaned up
  const r = P.confirmOrder(order.id, G.NAME);
  if (r.error) { // e.g. Infinito sold out meanwhile: nothing is given, the admin refunds it
    db.prepare("UPDATE billing_payments SET status='erro', paid_at=?, order_id=? WHERE id=?").run(now(), order.id, row.id);
    db.prepare("UPDATE orders SET status='canceled', by=? WHERE id=? AND status IN ('pending','claimed')").run(G.NAME, order.id);
    log('pago mas sem plano', r.error);
    try { hooks.paidError({...row, order_id: order.id}, r.error); } catch {}
    return 'erro';
  }
  db.prepare("UPDATE billing_payments SET status='paid', paid_at=?, order_id=?, qr_payload=NULL, qr_image=NULL WHERE id=?").run(now(), order.id, row.id);
  if (row.sub_id) db.prepare("UPDATE subscriptions SET status='active', next_due=?, overdue_at=NULL, overdue_ref=NULL, updated_at=? WHERE id=? AND status<>'canceled'")
    .run(r.until || null, now(), row.sub_id);
  try { hooks.planDone(row.user_id, row.plan, r.until); } catch {}
  return 'pago';
}

function markOverdue(ev) {
  const row = findPayment(ev, true);
  if (!row) return findSub(ev) ? 'ignorado' : 'desconhecido';
  if (row.status !== 'pending' && row.status !== 'overdue') return 'ignorado';
  db.prepare("UPDATE billing_payments SET status='overdue' WHERE id=?").run(row.id);
  if (!row.sub_id) return 'vencido'; // an abandoned one-off Pix: nobody gets chased for it
  const s = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(row.sub_id);
  if (!s || s.status === 'canceled' || s.overdue_ref === row.id) return 'vencido';
  if (s.status === 'pending') { // the first charge was never paid: drop the attempt, no grace and no reminders
    db.prepare("UPDATE subscriptions SET status='canceled', updated_at=? WHERE id=?").run(now(), s.id);
    gwCancel(s).catch(e => log('cancelar (abandonada)', e)); // the daily job retries
    return 'abandonado';
  }
  if (s.status === 'overdue') return 'vencido'; // the gateway retries the charge: same overdue period, grace and reminders keep running
  db.prepare("UPDATE subscriptions SET status='overdue', overdue_at=?, overdue_ref=?, updated_at=? WHERE id=?").run(clock(), row.id, now(), s.id);
  // 7 days of grace while the bank retries or the person pays by hand, only for someone whose paid time is still running.
  db.prepare('UPDATE users SET plan_until=? WHERE id=? AND lifetime=0 AND plan_until>? AND plan_until<?').run(clock() + GRACE, s.user_id, clock(), clock() + GRACE);
  return 'vencido';
}

function markCanceled(ev) {
  const s = findSub(ev);
  if (!s) return 'desconhecido';
  db.prepare("UPDATE subscriptions SET status='canceled', gw_canceled=1, updated_at=? WHERE id=?").run(now(), s.id);
  db.prepare("UPDATE billing_payments SET status='canceled' WHERE sub_id=? AND status='pending'").run(s.id);
  return 'cancelado';
}

// Money went back (refund) or is held by the bank (dispute): the plan that payment gave is taken back (a dispute only once it is
// lost), the subscription stops, and the admins are told.
function markReversed(ev) {
  const row = findPayment(ev, false);
  if (!row) return 'desconhecido';
  const st = ev.kind === 'refunded' ? 'refunded' : ev.lost ? 'perdido' : 'disputa';
  if (row.status === st) return 'repetido';
  db.prepare('UPDATE billing_payments SET status=? WHERE id=?').run(st, row.id);
  if (st !== 'disputa' && row.order_id) {
    const o = db.prepare("SELECT status FROM orders WHERE id=?").get(row.order_id);
    if (o?.status === 'paid') P.refundOrder(row.order_id, G.NAME);
  }
  if (st !== 'disputa' && row.sub_id) {
    const s = db.prepare("SELECT * FROM subscriptions WHERE id=? AND status<>'canceled'").get(row.sub_id);
    if (s) gwCancel(s).catch(e => log('cancelar (devolvido)', e));
  }
  try { hooks.adminNotice({...row, status: st}); } catch {}
  return st === 'refunded' ? 'devolvido' : st;
}

function apply(ev) {
  if (ev.kind === 'paid') return markPaid(ev);
  if (ev.kind === 'failed') return markOverdue(ev);
  if (ev.kind === 'canceled') return markCanceled(ev);
  if (ev.kind === 'refunded' || ev.kind === 'disputed') return markReversed(ev);
  return 'ignorado';
}

// The gateway delivers at least once: the event id makes a repeated delivery a no-op.
export function handleWebhook(env) {
  const ev = G.normalize(env);
  if (!ev.id || !ev.type) return {status: 'invalido'};
  const body = JSON.stringify(env), id = ev.id.slice(0, 100);
  // Synchronous from here on (no other request runs in between); confirmOrder opens its own transaction.
  const ins = db.prepare('INSERT INTO billing_events(event_id,type,payload_hash,at) VALUES(?,?,?,?) ON CONFLICT(event_id) DO NOTHING')
    .run(id, ev.type.slice(0, 80), createHash('sha256').update(body).digest('hex'), now());
  if (!ins.changes) return {status: 'repetido'};
  let status;
  try { status = apply(ev); }
  catch (e) { db.prepare('DELETE FROM billing_events WHERE event_id=?').run(id); throw e; } // the gateway sends it again
  if (status === 'desconhecido') { // not ours yet (events can arrive in any order): keep it and try again later
    db.prepare('DELETE FROM billing_events WHERE event_id=?').run(id);
    db.prepare('INSERT INTO billing_pending(event_id,body,at) VALUES(?,?,?) ON CONFLICT(event_id) DO NOTHING').run(id, body, now());
    return {status: 'guardado'};
  }
  if (status !== 'ignorado') retryPending();
  return {status};
}
// Events kept for later run again whenever something new arrives, and every hour.
export function retryPending() {
  for (const p of db.prepare('SELECT * FROM billing_pending ORDER BY at').all()) {
    const ev = G.normalize(JSON.parse(p.body));
    const ins = db.prepare('INSERT INTO billing_events(event_id,type,payload_hash,at) VALUES(?,?,?,?) ON CONFLICT(event_id) DO NOTHING')
      .run(p.event_id, ev.type.slice(0, 80), createHash('sha256').update(p.body).digest('hex'), now());
    if (!ins.changes) { db.prepare('DELETE FROM billing_pending WHERE event_id=?').run(p.event_id); continue; }
    let status;
    try { status = apply(ev); } catch (e) { status = 'desconhecido'; log('evento guardado', e); }
    if (status === 'desconhecido') db.prepare('DELETE FROM billing_events WHERE event_id=?').run(p.event_id);
    else db.prepare('DELETE FROM billing_pending WHERE event_id=?').run(p.event_id);
  }
}

// Daily: asks the gateway about one-off Pix still open here, in case a webhook got lost (there is no expiry event either).
export async function reconcile() {
  if (!G.enabled()) return 0;
  let fixed = 0;
  const open = db.prepare("SELECT * FROM billing_payments WHERE status='pending' AND sub_id IS NULL AND gw_payment IS NOT NULL AND created_at>?").all(now() - 40 * DAY);
  for (const r of open) {
    try {
      const c = await G.checkPix(r.gw_payment);
      if (c?.status === 'paid') { if (markPaid({kind: 'paid', ref: r.id, gwPayment: r.gw_payment, amount: c.amount}) === 'pago') fixed++; }
      else if (c?.status === 'canceled') db.prepare("UPDATE billing_payments SET status='canceled', qr_payload=NULL, qr_image=NULL WHERE id=? AND status='pending'").run(r.id);
    } catch (e) { log('conferência diária', e); }
  }
  return fixed;
}

// Rows of deleted accounts: reminders go now; subscriptions are canceled at the gateway.
export async function cleanupBilling() {
  db.prepare('DELETE FROM billing_events WHERE at<?').run(now() - 90 * DAY);
  db.prepare('DELETE FROM reminders WHERE at<? OR user_id NOT IN (SELECT id FROM users)').run(now() - 2 * YEAR);
  db.prepare("UPDATE billing_payments SET qr_payload=NULL, qr_image=NULL WHERE status<>'pending' AND qr_image IS NOT NULL").run();
  db.prepare("DELETE FROM billing_payments WHERE status IN ('pending','canceled','overdue') AND created_at<?").run(now() - 90 * DAY);
  for (const p of db.prepare('SELECT event_id FROM billing_pending WHERE at<?').all(now() - 30 * DAY)) {
    log('evento sem dono descartado', p.event_id);
    db.prepare('DELETE FROM billing_pending WHERE event_id=?').run(p.event_id);
  }
  // Accounts deleted with a live subscription, and cancellations the gateway did not confirm yet.
  for (const s of db.prepare(`SELECT * FROM subscriptions WHERE (status<>'canceled' AND user_id NOT IN (SELECT id FROM users))
    OR (status='canceled' AND gw_canceled=0 AND gw_sub IS NOT NULL)`).all()) {
    try { await gwCancel(s); } catch (e) { log('cancelar (diário)', e); }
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

  // 1. A subscription charge failed (overdue): day 0, day 3, and at the end of the 7-day grace.
  for (const s of db.prepare("SELECT * FROM subscriptions WHERE status='overdue' AND overdue_ref IS NOT NULL").all()) {
    if (!db.prepare(base).get(s.user_id)) continue;
    const sent = countRef(s.user_id, 'overdue', s.overdue_ref), age = t - s.overdue_at;
    const url = `${BASE}/pagamentos/p/${s.overdue_ref}`;
    if (sent === 0) await go(s.user_id, 'overdue', s.overdue_ref, 'Kukylink: a cobrança não passou 🥺',
      'Passando aqui pra avisar que a cobrança da sua assinatura não passou 🥺 Se tiver um tempinho pra dar uma olhada no cartão ou no saldo, eu agradeço demais!', {label: 'Pagar', url});
    else if (sent === 1 && age >= 3 * DAY) await go(s.user_id, 'overdue', s.overdue_ref, 'Kukylink: lembrete da cobrança',
      'Ainda não vi o pagamento por aqui 🥺 Se já resolveu, pode ignorar. Se não, dá pra pagar um período por Pix pelo botão, rapidinho.', {label: 'Pagar', url});
    else if (sent === 2 && age >= GRACE) {
      const until = db.prepare('SELECT plan_until, lifetime FROM users WHERE id=?').get(s.user_id);
      const ok = until.lifetime || until.plan_until > t
        ? await go(s.user_id, 'overdue', s.overdue_ref, 'Kukylink: sua assinatura foi encerrada',
          `Como a cobrança não passou, encerrei a renovação automática${until.lifetime ? '' : `, mas você continua com o Pro até ${ddmm(until.plan_until)}`} 💛 Quando quiser renovar, é só escolher um plano.`, {label: 'Ver planos', url: `${BASE}/planos`})
        : await go(s.user_id, 'overdue', s.overdue_ref, 'Kukylink: sua conta voltou para o Free',
          'Como a cobrança não passou, sua conta voltou para o plano Free. Fica tranquilo: nada foi apagado e tudo continua funcionando dentro do limite do Free 💛 Quando quiser voltar pro Pro, é só escolher um plano.', {label: 'Ver planos', url: `${BASE}/planos`});
      if (ok) {
        db.prepare("UPDATE subscriptions SET status='canceled', updated_at=? WHERE id=?").run(now(), s.id);
        await gwCancel(s).catch(e => log('cancelar (carência)', e)); // the daily job retries
      }
    }
  }
  // 2. Plan ends in 3 days and nothing renews it automatically.
  for (const u of db.prepare(`SELECT id, plan_until FROM users WHERE is_admin=0 AND disabled=0 AND lifetime=0 AND plan_until>? AND plan_until<=?
    AND id NOT IN (SELECT user_id FROM subscriptions WHERE status IN ('active','overdue') AND mode='auto')`).all(t, t + 3 * DAY)) {
    const ref = 'renew:' + u.plan_until;
    if (countRef(u.id, 'renew', ref)) continue;
    await go(u.id, 'renew', ref, 'Kukylink: seu Pro vence logo', `Passando pra lembrar que seu Pro vence dia ${ddmm(u.plan_until)}. Quer renovar? 💛`,
      {label: 'Renovar', url: `${BASE}/planos`});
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
  if (s) return {kind: 'pay', url: `/pagamentos/p/${s.overdue_ref}`, text: 'A cobrança do seu plano não passou 🥺 Dá uma olhadinha?'};
  const p = G.enabled() && db.prepare("SELECT id FROM billing_payments WHERE user_id=? AND status='pending' AND qr_payload IS NOT NULL AND (expires_at IS NULL OR expires_at>?) AND created_at>? ORDER BY created_at DESC").get(uid, now(), now() - DAY);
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

