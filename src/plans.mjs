// Plans: Free (monthly allowance of tool calls) and Pro (no call limit, fair-use ceilings), paid by Pix with a fixed amount.
// Payments are confirmed by an admin who sees the money arrive (the txid identifies the order in the bank statement).
// The Infinito license is a one-time payment capped at INFINITO_TOTAL sales, ever: the counter never resets.
import {db, now, randomUUID} from './db.mjs';
import {getSetting, setSetting, usePlanQuota} from './traffic.mjs';
import {BASE} from './session.mjs';

const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
for (const [c, type] of [['plan_kind', 'TEXT'], ['plan_until', 'INTEGER'], ['lifetime', 'INTEGER NOT NULL DEFAULT 0']])
  if (!cols.has(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${type}`);
db.exec(`
CREATE TABLE IF NOT EXISTS calls(month TEXT NOT NULL, user_id TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(month, user_id));
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan TEXT NOT NULL, amount INTEGER NOT NULL, txid TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, claimed_at INTEGER, paid_at INTEGER, by TEXT);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, created_at);
`);
// orders.gateway: 'mercadopago' when the payment goes through the gateway (confirmed by its webhook, never by hand).
if (!new Set(db.prepare('PRAGMA table_info(orders)').all().map(c => c.name)).has('gateway')) db.exec('ALTER TABLE orders ADD COLUMN gateway TEXT');

export const GATEWAY = 'mercadopago'; // the only payment gateway (src/gateway-mercadopago.mjs NAME)

// Prices in centavos. days null = lifetime.
export const PLANS = {
  semanal: {name: 'Semanal', price: 990, days: 7},
  mensal: {name: 'Mensal', price: 1490, days: 30},
  semestral: {name: 'Semestral', price: 6990, days: 180},
  anual: {name: 'Anual', price: 11990, days: 360},
  infinito: {name: 'Infinito', price: 29990, days: null}
};
export const INFINITO_TOTAL = 5;
export const LIMITS = {
  free: {calls: 5000, devices: 5, gb: 50, rate: 120},
  pro: {calls: 0, devices: 50, gb: 500, rate: 600} // 0 = no call limit; the rest is the fair-use ceiling
};
export const WARN_AT = 0.8;
const RESERVE_MS = 24 * 3600e3; // an unpaid Infinito order holds its license for 24 hours

export const brl = c => 'R$\u00a0' + (c / 100).toFixed(2).replace('.', ',');
const month = (t = now()) => new Date(t).toISOString().slice(0, 7); // UTC: the allowance renews on the 1st at 00:00 UTC
export const nextReset = (t = now()) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };

// Savings of each period against paying the weekly price for the same number of days.
export function savings(kind) {
  const p = PLANS[kind], w = PLANS.semanal;
  if (!p.days || kind === 'semanal') return null;
  const full = Math.round(w.price * p.days / 7), save = full - p.price;
  return {full, save, pct: Math.round(save / full * 100), perMonth: p.days >= 60 ? Math.round(p.price / (p.days / 30)) : null,
    freeDays: Math.round(save / (w.price / 7)), paidDays: Math.floor(p.price / (w.price / 7))}; // paidDays: how many days the same money buys on the weekly plan
}

export function tier(uid) {
  const u = db.prepare('SELECT is_admin, plan_kind, plan_until, lifetime FROM users WHERE id=?').get(uid);
  if (!u) return {pro: false, kind: 'free'};
  if (u.is_admin) return {pro: true, kind: 'admin', lifetime: true};
  if (u.lifetime) return {pro: true, kind: 'infinito', lifetime: true};
  if (u.plan_until && u.plan_until > now()) return {pro: true, kind: u.plan_kind || 'mensal', until: u.plan_until};
  return {pro: false, kind: 'free', expired: u.plan_until || null};
}
export const limits = uid => tier(uid).pro ? LIMITS.pro : LIMITS.free;
usePlanQuota(uid => limits(uid).gb);

export const callsUsed = uid => db.prepare('SELECT n FROM calls WHERE month=? AND user_id=?').get(month(), uid)?.n || 0;
const bump = db.prepare('INSERT INTO calls VALUES(?,?,1) ON CONFLICT(month,user_id) DO UPDATE SET n=n+1 RETURNING n');

// Called before every tool call. Returns {block} when the Free allowance is over, or {note} to append a warning to the answer.
export function gateCall(uid) {
  const lim = limits(uid).calls;
  if (!lim) { bump.get(month(), uid); return {}; }
  const used = callsUsed(uid);
  const reset = new Date(nextReset()).toLocaleDateString('pt-BR', {timeZone: 'UTC'});
  if (used >= lim) return {block: `Acabaram as ${lim.toLocaleString('pt-BR')} chamadas do plano Free deste mês. As ferramentas voltam no dia ${reset} às 00:00 (UTC). ` +
    `Para continuar agora, assine o Pro (sem limite de chamadas): ${BASE}/planos`};
  const n = bump.get(month(), uid).n, warnAt = Math.ceil(lim * WARN_AT);
  if (n >= warnAt && (n === warnAt || n % 250 === 0 || n === lim))
    return {note: `\n\n[Aviso do Kukylink: você já usou ${n.toLocaleString('pt-BR')} de ${lim.toLocaleString('pt-BR')} chamadas do plano Free este mês (${Math.round(n / lim * 100)}%). ` +
      `Ao chegar no limite, as ferramentas pausam até ${reset}. Pro sem limite: ${BASE}/planos. Avise o usuário.]`};
  return {};
}

// ---------- Infinito licenses ----------
export const infinitoSold = () => Number(getSetting('infinito_sold') || 0);
const infinitoHeld = (except = '') => db.prepare("SELECT count(*) n FROM orders WHERE plan='infinito' AND status IN ('pending','claimed') AND created_at>? AND id<>?").get(now() - RESERVE_MS, except).n;
export const infinitoLeft = () => Math.max(INFINITO_TOTAL - infinitoSold() - infinitoHeld(), 0);

// ---------- orders ----------
const TX = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const txid = () => 'KL' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => TX[b % TX.length]).join('');

export function createOrder(uid, plan) {
  const p = PLANS[plan];
  if (!p) return {error: 'Plano não encontrado.'};
  const t = tier(uid);
  if (t.lifetime) return {error: t.kind === 'admin' ? 'Contas de administrador já têm tudo liberado.' : 'Você já tem o Infinito: não precisa pagar mais nada.'};
  const open = db.prepare("SELECT * FROM orders WHERE user_id=? AND plan=? AND status IN ('pending','claimed') AND created_at>? ORDER BY created_at DESC").get(uid, plan, now() - RESERVE_MS);
  if (open) return {order: open};
  if (plan === 'infinito' && infinitoLeft() <= 0) return {error: `As ${INFINITO_TOTAL} licenças do Infinito já foram vendidas. Elas não voltam.`};
  const o = {id: randomUUID(), user_id: uid, plan, amount: p.price, txid: txid(), status: 'pending', created_at: now()};
  db.prepare('INSERT INTO orders(id,user_id,plan,amount,txid,status,created_at) VALUES(?,?,?,?,?,?,?)').run(o.id, uid, plan, o.amount, o.txid, o.status, o.created_at);
  return {order: o};
}
// Gateway (src/billing.mjs): a fresh order per gateway charge (renewal cycles, or a Pix paid after cleanupOrders removed the first one).
export function newGatewayOrder(uid, plan) {
  if (!Object.hasOwn(PLANS, plan)) return null;
  const o = {id: randomUUID(), user_id: uid, plan, amount: PLANS[plan].price, txid: txid(), status: 'pending', created_at: now(), gateway: GATEWAY};
  db.prepare('INSERT INTO orders(id,user_id,plan,amount,txid,status,created_at,gateway) VALUES(?,?,?,?,?,?,?,?)').run(o.id, uid, plan, o.amount, o.txid, o.status, o.created_at, o.gateway);
  return o;
}
export const getOrder = (id, uid) => db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(id, uid);
export const myOrders = uid => db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 20').all(uid);
export function claimOrder(id, uid) {
  return db.prepare("UPDATE orders SET status='claimed', claimed_at=? WHERE id=? AND user_id=? AND status='pending'").run(now(), id, uid).changes > 0;
}
export function cancelOrder(id, uid) {
  return db.prepare("UPDATE orders SET status='canceled' WHERE id=? AND user_id=? AND status IN ('pending','claimed')").run(id, uid).changes > 0;
}

// Adds the plan's days on top of any time still left, so renewing early loses nothing.
function applyPlan(uid, plan) {
  const p = PLANS[plan];
  if (!p.days) {
    db.prepare("UPDATE users SET lifetime=1, plan_kind='infinito' WHERE id=?").run(uid);
    setSetting('infinito_sold', infinitoSold() + 1);
    return null;
  }
  const u = db.prepare('SELECT plan_until FROM users WHERE id=?').get(uid);
  const until = Math.max(u?.plan_until || 0, now()) + p.days * 864e5;
  db.prepare('UPDATE users SET plan_kind=?, plan_until=? WHERE id=?').run(plan, until, uid);
  return until;
}
// Admin saw the Pix arrive.
export function confirmOrder(id, adminId) {
  const o = db.prepare("SELECT * FROM orders WHERE id=? AND status IN ('pending','claimed')").get(id);
  if (!o) return {error: 'Pedido não encontrado ou já resolvido.'};
  if (o.gateway && adminId !== GATEWAY) return {error: 'Esse pedido é do Mercado Pago: ele se confirma sozinho quando o Pix cai. Não confirme à mão.'};
  if (o.plan === 'infinito' && infinitoSold() >= INFINITO_TOTAL) return {error: 'As licenças do Infinito acabaram. Devolva o Pix desse pedido.'};
  db.exec('BEGIN');
  try {
    const until = applyPlan(o.user_id, o.plan);
    db.prepare("UPDATE orders SET status='paid', paid_at=?, by=? WHERE id=?").run(now(), adminId, id);
    db.exec('COMMIT');
    return {order: o, until};
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function rejectOrder(id, adminId) {
  return db.prepare("UPDATE orders SET status='canceled', by=? WHERE id=? AND status IN ('pending','claimed') AND gateway IS NULL").run(adminId, id).changes > 0;
}
// Refund (right of withdrawal, 7 days): takes back exactly what the order gave. A refunded Infinito license goes back on sale.
export function refundOrder(id, adminId) {
  const o = db.prepare("SELECT * FROM orders WHERE id=? AND status='paid'").get(id);
  if (!o) return {error: 'Só dá para devolver pedidos pagos.'};
  db.exec('BEGIN');
  try {
    if (o.plan === 'infinito') {
      db.prepare("UPDATE users SET lifetime=0, plan_kind=CASE WHEN plan_until>? THEN plan_kind ELSE NULL END WHERE id=?").run(now(), o.user_id);
      setSetting('infinito_sold', Math.max(infinitoSold() - 1, 0));
    } else {
      const u = db.prepare('SELECT plan_until FROM users WHERE id=?').get(o.user_id);
      if (u?.plan_until) db.prepare('UPDATE users SET plan_until=? WHERE id=?').run(Math.max(u.plan_until - PLANS[o.plan].days * 864e5, now()), o.user_id);
    }
    db.prepare("UPDATE orders SET status='refunded', by=? WHERE id=?").run(adminId, id);
    db.exec('COMMIT');
    return {order: o};
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// Gift or correction by an admin, without a payment.
export function grantPlan(uid, plan) {
  if (!PLANS[plan]) return null;
  if (plan === 'infinito' && infinitoSold() + infinitoHeld() >= INFINITO_TOTAL) return {error: 'Não há licença do Infinito livre.'};
  return {until: applyPlan(uid, plan)};
}
export function endPlan(uid) {
  const u = db.prepare('SELECT lifetime FROM users WHERE id=?').get(uid);
  if (u?.lifetime) setSetting('infinito_sold', Math.max(infinitoSold() - 1, 0));
  db.prepare('UPDATE users SET lifetime=0, plan_until=NULL, plan_kind=NULL WHERE id=?').run(uid);
}

export const pendingOrders = () => db.prepare(`SELECT o.*, u.email, u.name FROM orders o LEFT JOIN users u ON u.id=o.user_id
  WHERE o.status IN ('pending','claimed') AND o.gateway IS NULL AND o.created_at>? ORDER BY o.status='claimed' DESC, o.created_at DESC`).all(now() - 7 * 864e5);
export const recentOrders = () => db.prepare(`SELECT o.*, u.email FROM orders o LEFT JOIN users u ON u.id=o.user_id
  WHERE o.status IN ('paid','refunded') ORDER BY COALESCE(o.paid_at,o.created_at) DESC LIMIT 50`).all();
export function revenue() {
  const m = new Date(); const start = Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1);
  const r = db.prepare("SELECT COALESCE(SUM(amount),0) total, count(*) n FROM orders WHERE status='paid' AND paid_at>=?").get(start);
  const pro = db.prepare('SELECT count(*) n FROM users WHERE is_admin=0 AND (lifetime=1 OR plan_until>?)').get(now()).n;
  const all = db.prepare('SELECT count(*) n FROM users').get().n;
  return {month: r.total, orders: r.n, pro, free: all - pro};
}
// Unpaid orders are kept 7 days so the admin can still match a late Pix; then they go.
export const cleanupOrders = () => db.prepare("DELETE FROM orders WHERE status IN ('pending','claimed','canceled') AND created_at<?").run(now() - 7 * 864e5);
