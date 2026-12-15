// Dashboard orbit: the computers circle the Kukylink logo, each tied to it by a chain.
// Progressive: the server list (ul.devs) works without this file; here it becomes the details card of the device you tap.
// Drag a device to the bottom line to pause it (no AI can use it), to the centre to turn it back on.
(() => {
const box = document.querySelector('[data-orbit]'), list = document.querySelector('ul.devs'), dataEl = document.getElementById('devs-data');
if (!box || !list || !dataEl || !window.ResizeObserver) return;
const $q = s => document.querySelector(s);
const toggleBtn = $q('[data-orbit-toggle]'), tip = $q('[data-orbit-tip]');
const core = box.querySelector('.core'), tray = box.querySelector('.tray'), wires = box.querySelector('.wires');
const csrf = () => document.querySelector('input[name=_csrf]')?.value || '';
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- icons: the shape says what it is, a small orange mark on the screen says the system ----
const I = body => `<svg class="ill" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const MARK = {
  win: (x, y) => `<g class="acc" stroke="none"><rect x="${x - 3.8}" y="${y - 3.8}" width="3.4" height="3.4" rx=".5"/><rect x="${x + .4}" y="${y - 3.8}" width="3.4" height="3.4" rx=".5"/><rect x="${x - 3.8}" y="${y + .4}" width="3.4" height="3.4" rx=".5"/><rect x="${x + .4}" y="${y + .4}" width="3.4" height="3.4" rx=".5"/></g>`,
  mac: (x, y) => `<g class="acc" stroke="none"><path d="M${x} ${y - 1.6}c1.6-1.4 4.4-1 4.4 1.9 0 2.6-1.8 4.6-2.8 4.6-.7 0-1-.4-1.6-.4s-.9.4-1.6.4c-1 0-2.8-2-2.8-4.6 0-2.9 2.8-3.3 4.4-1.9z"/><path d="M${x + .2} ${y - 2.4}c0-1.3.9-2.1 2-2.3 0 1.2-.8 2.1-2 2.3z"/></g>`,
  lin: (x, y) => `<path class="acc-s" d="M${x - 4} ${y - 2.5}l3 2.5-3 2.5M${x + .5} ${y + 2.8}h4"/>`,
  and: (x, y) => `<g class="acc-s" stroke-width="1.6"><path d="M${x - 4.5} ${y + 2}a4.5 4.5 0 0 1 9 0z" class="acc"/><path d="M${x - 3} ${y - 3.6}l-1.2-1.8M${x + 3} ${y - 3.6}l1.2-1.8"/></g><circle class="eye" cx="${x - 1.7}" cy="${y}" r=".7" stroke="none"/><circle class="eye" cx="${x + 1.7}" cy="${y}" r=".7" stroke="none"/>`
};
const SHAPE = {
  notebook: os => I(`<rect x="9" y="11" width="30" height="20" rx="3"/><path d="M5 35h38l-2.5 3.5H7.5z"/>${MARK[os](24, 21)}`),
  desktop: os => I(`<rect x="7" y="8" width="34" height="23" rx="3"/><path d="M24 31v6M17 40h14"/>${MARK[os](24, 19.5)}<circle class="acc live" cx="36.5" cy="27" r="1.1" stroke="none"/>`),
  phone: os => I(`<rect x="15" y="6" width="18" height="36" rx="4.5"/><path d="M21.5 37.5h5"/>${MARK[os](24, 21)}<circle class="acc live" cx="29.5" cy="10.5" r="1.3" stroke="none"/>`),
  server: () => I(`<rect x="10" y="9" width="28" height="12" rx="3"/><rect x="10" y="27" width="28" height="12" rx="3"/><path d="M24 15h9M24 33h9"/><circle class="acc led" cx="16" cy="15" r="1.7" stroke="none"/><circle class="acc led b" cx="16" cy="33" r="1.7" stroke="none"/>`),
  cloud: () => I(`<path d="M14 36a8 8 0 0 1-.6-16 11 11 0 0 1 21.2-1.4A8.7 8.7 0 0 1 34 36z"/><path class="acc-s" d="M18 26l3 2.5-3 2.5"/><path class="acc-s cur" d="M24 31h5"/>`)
};
const icon = d => (SHAPE[d.kind] || SHAPE.notebook)(MARK[d.os] ? d.os : 'lin');
const KIND = {notebook: 'Notebook', desktop: 'PC de mesa', phone: 'Celular', server: 'Servidor', cloud: 'Máquina na nuvem'};
const OSN = {win: 'Windows', mac: 'macOS', lin: 'Linux', and: 'Android'};

// ---- state ----
let devs = [], sel = null, ready = false, drag = null, phi = 0, lastAct = 0, clock = 0, prev = 0, busy = false, orbitOn = true;
const inHub = d => d.online && !d.paused;
const geo = () => { const w = box.clientWidth; return {w, c: w / 2, R: w * .36, ty: w + 8}; };
const perRow = () => box.clientWidth < 420 ? 3 : 4;

function build(d) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'odev'; b.dataset.id = d.id;
  b.innerHTML = `<span class="odot">${icon(d)}</span><span class="onm"></span>`;
  d.el = b; d.nm = b.querySelector('.onm'); d.shape = d.kind + d.os;
  box.appendChild(b);
}
function sync(data) {
  // keeps the position of devices that already exist, so a refresh never makes them jump
  const byId = new Map(devs.map(d => [d.id, d]));
  const next = data.map(n => {
    const d = byId.get(n.id);
    if (!d) { const nd = {...n}; build(nd); if (ready && inHub(nd)) hooked(nd); return nd; }
    const wasIn = inHub(d);
    Object.assign(d, n);
    if (d.shape !== d.kind + d.os) { d.el.querySelector('.odot').innerHTML = icon(d); d.shape = d.kind + d.os; }
    if (!wasIn && inHub(d) && ready) hooked(d);
    return d;
  });
  for (const d of devs) if (!next.includes(d)) d.el.remove();
  devs = next;
  if (sel && !devs.some(d => d.id === sel)) sel = null;
}

// ---- layout ----
function home(d) {
  const {w, c, R, ty} = geo();
  if (inHub(d)) {
    const L = devs.filter(inHub), i = L.indexOf(d), a = (-90 + phi + i * 360 / L.length) * Math.PI / 180, r = R + (still ? 0 : Math.sin(clock * .7 + i * 1.9) * 3);
    return {x: c + r * Math.cos(a), y: c + r * Math.sin(a)};
  }
  // the bottom line: even slots, each name gets its own slot (no overlap on a phone)
  const per = perRow(), L = devs.filter(x => !inHub(x)), i = L.indexOf(d), row = Math.floor(i / per), slot = w / per;
  return {x: slot * (i % per + .5), y: ty + 62 + row * 112};
}
function place(d, p) {
  p ||= home(d); d.x = p.x; d.y = p.y; d.el.style.left = p.x + 'px'; d.el.style.top = p.y + 'px';
  const {c} = geo(), hubbed = inHub(d) || (drag && drag.d === d), dx = d.x - c, dy = d.y - c, n = Math.hypot(dx, dy) || 1;
  const up = hubbed && dy / n < -.55;   // top of the orbit: the name goes above, so the chain never crosses it
  if (d.up !== up) { d.up = up; d.nm.style.transform = `translate(-50%, calc(-50% + ${up ? -38 : 38}px))`; }
}
// A real chain from the ring around the logo to an eyelet at the device: an orange link seen from the front,
// then a cream one seen edge-on passing through its neighbours. It sways a little and jolts when it hooks in.
function chain(d, i) {
  const {w, c} = geo(), dx = d.x - c, dy = d.y - c, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
  const a0 = w * .1, a1 = Math.max(a0, L - 31); if (a1 - a0 < 12) return '';
  const sx = c + ux * a0, sy = c + uy * a0, ex = c + ux * a1, ey = c + uy * a1;
  const age = d.linkedAt != null ? clock - d.linkedAt : 9, jolt = still || age > 1.6 ? 1 : 1 - 1.6 * Math.exp(-Math.max(0, age - .45) * 5) * Math.cos(Math.max(0, age - .45) * 18);
  const sag = (still ? 3 : 3 + Math.sin(clock * .6 + i * 2.3) * 2.2) * (age < .45 ? 1 : jolt), mx = (sx + ex) / 2 - uy * sag, my = (sy + ey) / 2 + ux * sag + 2;
  const P = t => [(1 - t) ** 2 * sx + 2 * (1 - t) * t * mx + t * t * ex, (1 - t) ** 2 * sy + 2 * (1 - t) * t * my + t * t * ey];
  const frac = still || age > .45 ? 1 : Math.max(.08, age / .45);   // a new chain grows out of the logo first
  const count = Math.max(2, Math.round((a1 - a0) / 6.4)), n = Math.max(1, Math.round(count * frac));
  let faces = '', edges = '';
  for (let k = 0; k <= n; k++) {
    const t = k / count, [x, y] = P(t), [x2, y2] = P(Math.min(1, t + .01)), [x0, y0] = P(Math.max(0, t - .01));
    const tr = `transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(Math.atan2(y2 - y0, x2 - x0) * 180 / Math.PI).toFixed(1)})"`;
    if (k % 2) faces += `<rect x="-5.6" y="-3.1" width="11.2" height="6.2" rx="3.1" fill="none" stroke="#ff6a00" stroke-width="1.6" ${tr}/>`;
    else edges += `<rect x="-4.4" y="-1" width="8.8" height="2" rx="1" fill="#f5ead8" ${tr}/>`;
  }
  let out = edges + faces;
  if (frac >= 1) {
    const ha = age - .45, pop = ha >= 0 && ha < .5 ? 1 + 1.1 * Math.sin(Math.min(1, ha / .5) * Math.PI) : 1;
    if (!still && ha >= 0 && ha < .9) {   // the eyelet clicks in: a ripple around the device and a small one on the logo ring
      const k = ha / .9, ease = 1 - (1 - k) ** 3;
      out += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="${(4 + ease * 26).toFixed(1)}" fill="none" stroke="#ff8a33" stroke-width="${(2 * (1 - k) + .3).toFixed(2)}" opacity="${(1 - k).toFixed(2)}"/>`;
      out += `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${(2 + ease * 9).toFixed(1)}" fill="none" stroke="#ff8a33" stroke-width="1.2" opacity="${(.8 * (1 - k)).toFixed(2)}"/>`;
    }
    out += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="${(2.8 * pop).toFixed(2)}" fill="${ha >= 0 && ha < .35 ? '#ff8a33' : '#121015'}" stroke="#f5ead8" stroke-width="1.6"/>`;
  } else {
    const [hx, hy] = P(n / count);
    out += `<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="2.4" fill="none" stroke="#f5ead8" stroke-width="1.5"/>`;
  }
  return `<g>${out}</g>`;
}
function drawWires() {
  const {w, c} = geo(), on = devs.filter(inHub);
  wires.innerHTML = (on.length ? `<circle cx="${c}" cy="${c}" r="${(w * .1).toFixed(1)}" fill="none" stroke="#ff6a00" stroke-width="1.6" opacity=".5"/>` : '') + on.map((d, i) => chain(d, i)).join('');
}
function layout() {
  const {ty} = geo(), off = devs.filter(x => !inHub(x)).length, rows = Math.max(1, Math.ceil(off / perRow())), th = 24 + rows * 112;
  box.style.setProperty('--slot', Math.floor(box.clientWidth / perRow()) - 8 + 'px');
  tray.style.top = ty + 'px'; tray.style.height = th + 'px'; tray.classList.toggle('empty', !off);
  box.style.height = (ty + th) + 'px';
}

// ---- render ----
const ago = t => { if (!t) return 'nunca'; const m = Math.round((Date.now() - t) / 60000); return m < 2 ? 'agora há pouco' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} dias`; };
function render() {
  const want = ready && devs.some(inHub);
  if (want && !core.classList.contains('linked')) { core.classList.add('linked', 'intro'); setTimeout(() => core.classList.remove('intro'), 1500); }
  else if (!want) core.classList.remove('linked', 'intro');
  for (const d of devs) {
    const c = d.el.classList;
    c.toggle('on', inHub(d)); c.toggle('off', !inHub(d)); c.toggle('paused', !!d.paused); c.toggle('sel', d.id === sel); c.toggle('old', !!d.old && d.online);
    d.nm.textContent = d.name;
    const state = d.paused ? 'pausado' : d.online ? 'online' : `offline, visto ${ago(d.seen)}`;
    d.el.setAttribute('aria-label', `${d.name}, ${KIND[d.kind] || 'Computador'} ${OSN[d.os] || ''}, ${state}`);
    d.el.setAttribute('aria-pressed', String(d.id === sel));
  }
  const on = devs.filter(inHub).length, pa = devs.filter(d => d.paused).length, off = devs.length - on - pa;
  const sum = $q('[data-orbit-sum]');
  if (sum) sum.textContent = [`${on} online`, pa && `${pa} ${pa === 1 ? 'pausado' : 'pausados'}`, off && `${off} offline`].filter(Boolean).join(' · ');
  // the details card is the server's own list item of the selected device
  for (const li of list.children) li.hidden = orbitOn && li.dataset.id !== sel;
  list.classList.toggle('one', orbitOn);
  layout();
}
function growCard(d) {
  const li = list.querySelector(`[data-id="${CSS.escape(d.id)}"]`); if (!li || still) return;
  const r = li.getBoundingClientRect(), dr = d.el.getBoundingClientRect();
  li.style.transformOrigin = `${Math.round(dr.left + dr.width / 2 - r.left)}px 0`;
  li.classList.remove('ogrow'); void li.offsetWidth; li.classList.add('ogrow');
}
function okMark(d) {
  const dot = d.el.querySelector('.odot'); dot.querySelector('.ok')?.remove();
  const m = document.createElement('span'); m.className = 'ok';
  m.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="#121015" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.3l2.3 2.2 4.7-5"/></svg>';
  dot.appendChild(m); setTimeout(() => { m.classList.add('bye'); setTimeout(() => m.remove(), 220); }, 1500);
}
let snapT;
function hooked(d) {
  d.linkedAt = clock;
  core.classList.remove('snap'); void core.offsetWidth; core.classList.add('snap'); clearTimeout(snapT); snapT = setTimeout(() => core.classList.remove('snap'), 950);
  setTimeout(() => okMark(d), still ? 0 : 500);
}
function bump(d, cls, ms) { d.el.classList.remove(cls); void d.el.offsetWidth; d.el.classList.add(cls); setTimeout(() => d.el.classList.remove(cls), ms); }

// ---- toast (with undo) ----
let toastEl, toastT;
function toast(msg, kind = '', undo) {
  if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'otoast'; toastEl.setAttribute('role', 'status'); document.body.append(toastEl); }
  toastEl.textContent = msg; toastEl.className = 'otoast show ' + kind;
  if (undo) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm ghost'; b.textContent = 'Desfazer'; b.onclick = () => { toastEl.className = 'otoast'; undo(); }; toastEl.append(b); }
  clearTimeout(toastT); toastT = setTimeout(() => toastEl.className = 'otoast', undo ? 6000 : 3600);
}

// ---- server actions: optimistic, rolled back if the server says no ----
async function post(path, body = {}) {
  const r = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'}, body: new URLSearchParams({_csrf: csrf(), ...body})});
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}
async function setPause(d, on) {
  const was = !!d.paused; d.paused = on; render();
  try {
    await post(`/painel/dispositivos/${encodeURIComponent(d.id)}/${on ? 'pausar' : 'religar'}`);
    if (on) toast(`${d.name} pausado. Nenhuma IA consegue usar até você religar.`, 'ok', () => setPause(d, false));
    else toast(d.online ? `${d.name} religado.` : `${d.name} religado. Ele volta para a órbita quando o computador ligar.`, 'ok');
    refresh(true);
  } catch {
    d.paused = was; render(); toast('Não deu certo agora. Tente de novo em instantes.', 'err');
  }
}

// ---- drag (mouse and touch) ----
const zone = d => { const {c, R} = geo(); return Math.hypot(d.x - c, d.y - c) < R * 1.25 ? 'in' : 'out'; };
box.addEventListener('pointerdown', e => {
  const el = e.target.closest('.odev'); if (!el || e.button > 0) return;
  const d = devs.find(x => x.id === el.dataset.id), r = box.getBoundingClientRect();
  drag = {d, sx: e.clientX, sy: e.clientY, ox: d.x - (e.clientX - r.left), oy: d.y - (e.clientY - r.top), moved: false};
  el.setPointerCapture(e.pointerId); el.classList.add('press');
});
box.addEventListener('pointermove', e => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 8) return;
  drag.moved = true; drag.d.el.classList.remove('press'); drag.d.el.classList.add('drag');
  const r = box.getBoundingClientRect();
  const give = (v, max) => v < 0 ? v * .35 : v > max ? max + (v - max) * .35 : v; // past the edge it resists, and springs back on release
  place(drag.d, {x: give(e.clientX - r.left + drag.ox, r.width), y: give(e.clientY - r.top + drag.oy, r.height)});
  const z = zone(drag.d); core.classList.toggle('hot', z === 'in' && !inHub(drag.d)); tray.classList.toggle('hot', z === 'out' && inHub(drag.d));
});
function endDrag(e) {
  if (!drag) return;
  const {d, moved} = drag; drag = null; d.el.classList.remove('drag', 'press'); lastAct = Date.now();
  if (!moved) {
    if (e.type === 'pointerup') { sel = sel === d.id ? null : d.id; render(); bump(d, 'tap', 260); if (sel) growCard(d); }
    return;
  }
  bump(d, 'land', 300); core.classList.remove('hot'); tray.classList.remove('hot');
  const z = zone(d);
  if (z === 'out' && inHub(d)) return setPause(d, true);
  if (z === 'in' && !inHub(d)) {
    if (d.paused) return setPause(d, false);
    toast(`${d.name} está desligado ou com o app fechado. Ligue o computador e rode "kukylink start".`);
  }
}
box.addEventListener('pointerup', endDrag);
box.addEventListener('pointercancel', endDrag);
box.addEventListener('click', e => {   // keyboard (Enter or Space) opens the device's card; mouse and touch go through pointerup
  const el = e.target.closest('.odev'); if (!el || e.detail) return;
  sel = sel === el.dataset.id ? null : el.dataset.id; render();
  if (sel) list.querySelector(`[data-id="${CSS.escape(sel)}"]`)?.scrollIntoView({block: 'nearest', behavior: still ? 'auto' : 'smooth'});
});

// ---- "Pausar todos" / "Religar todos" without leaving the page: the chains let go one after the other ----
function allForm(path, on) {
  const f = document.querySelector(`form[action="${path}"]`); if (!f || f.dataset.bound) return;
  f.dataset.bound = '1';
  f.addEventListener('submit', async e => {
    if (!orbitOn || busy) return;
    e.preventDefault(); e.stopImmediatePropagation(); busy = true;
    devs.filter(d => !!d.paused !== on).forEach((d, i) => setTimeout(() => { d.paused = on; render(); }, still ? 0 : i * 90));
    try {
      const r = await post(path);
      toast(on ? (r.changed ? 'Todos os computadores foram pausados. Nenhuma IA consegue usá-los até você religar.' : 'Nada para pausar.') : (r.changed ? 'Computadores religados.' : 'Nada estava pausado.'), 'ok');
    } catch { toast('Não deu certo agora. Tente de novo em instantes.', 'err'); }
    busy = false; refresh(true);
  }, true);
}
const bindBar = () => { allForm('/painel/dispositivos/pausar-todos', true); allForm('/painel/dispositivos/religar-todos', false); };
bindBar();

// ---- keep in step with the server: new devices fly in, the cards stay fresh, no page reload ----
let lastSig = null;
const sigOf = a => JSON.stringify(a.map(({seen, ...d}) => d));
async function refresh(force) {
  try {
    const r = await fetch('/painel/dispositivos.json', {cache: 'no-store'}); if (!r.ok) return;
    const data = await r.json(), sig = sigOf(data);
    if (!force && sig === lastSig) return;
    lastSig = sig; sync(data); render();
    // the cards: swap in the server's fresh HTML unless the person is in the middle of something there
    if (list.querySelector('details[open], input:focus, select:focus') || document.querySelector('.allcfg[open]')) return;
    const doc = new DOMParser().parseFromString(await (await fetch('/painel', {cache: 'no-store', headers: {'X-KL-Refresh': '1'}})).text(), 'text/html');
    const fresh = doc.querySelector('ul.devs'), bar = doc.querySelector('.allbar'), oldBar = document.querySelector('.allbar');
    if (fresh) list.innerHTML = fresh.innerHTML;
    if (bar && oldBar) { oldBar.replaceWith(bar); bindBar(); }
    render();
  } catch {}
}
setInterval(() => { if (!document.hidden) refresh(); }, 8000);

// ---- orbit or plain list (remembered) ----
try { orbitOn = localStorage.getItem('kl-orbit') !== 'list'; } catch {}
function setMode(on) {
  orbitOn = on; box.hidden = !on; if (tip) tip.hidden = !on;
  if (toggleBtn) { toggleBtn.hidden = false; toggleBtn.textContent = on ? 'Ver em lista' : 'Ver órbita'; }
  try { localStorage.setItem('kl-orbit', on ? 'orbit' : 'list'); } catch {}
  render(); if (on) devs.forEach(d => place(d));
}
toggleBtn?.addEventListener('click', () => setMode(!orbitOn));

// ---- the loop: idle orbit, sway, devices gliding home along an arc ----
function frame(t) {
  const dt = Math.min(.05, (t - (prev || t)) / 1000); prev = t; clock += dt;
  if (orbitOn) {
    if (!still && !drag && Date.now() - lastAct > 1800) phi = (phi + dt * 3) % 360;   // one turn every 2 minutes
    for (const d of devs) {
      if (drag && drag.d === d && drag.moved) continue;
      const h = home(d), inNow = inHub(d);
      if (d.wasIn !== undefined && d.wasIn !== inNow && !still) d.fly = {x: d.x, y: d.y, t: 0};
      d.wasIn = inNow;
      if (d.fly) {
        const f = d.fly; f.t = Math.min(1, f.t + dt / .5); const e = f.t < .5 ? 2 * f.t * f.t : 1 - (-2 * f.t + 2) ** 2 / 2;
        const mx = (f.x + h.x) / 2, my = (f.y + h.y) / 2, vx = h.x - f.x, vy = h.y - f.y, n = Math.hypot(vx, vy) || 1, bend = Math.min(60, n * .25);
        const cx = mx - vy / n * bend, cy = my + vx / n * bend;
        place(d, {x: (1 - e) ** 2 * f.x + 2 * (1 - e) * e * cx + e * e * h.x, y: (1 - e) ** 2 * f.y + 2 * (1 - e) * e * cy + e * e * h.y});
        if (f.t >= 1) d.fly = null;
        continue;
      }
      const k = still ? 1 : Math.min(1, dt * 4.5);
      place(d, d.x == null ? h : {x: d.x + (h.x - d.x) * k, y: d.y + (h.y - d.y) * k});
    }
    drawWires();
  }
  requestAnimationFrame(frame);
}
addEventListener('pointerdown', () => lastAct = Date.now(), {passive: true});

// ---- start ----
let first;
try { first = JSON.parse(dataEl.textContent); } catch { return; }
lastSig = sigOf(first);
sync(first);
box.classList.add('live');
setMode(orbitOn);
new ResizeObserver(() => { layout(); devs.forEach(d => { if (!drag || drag.d !== d) place(d); }); }).observe(box);
{ // the cascade plays on the first visit of the session only
  let seen = false; try { seen = sessionStorage.getItem('kl-painel') === '1'; sessionStorage.setItem('kl-painel', '1'); } catch {}
  if (!seen && !still) devs.forEach((d, i) => { d.el.classList.add('enter'); setTimeout(() => d.el.classList.remove('enter'), 60 + i * 40); });
}
setTimeout(() => { ready = true; devs.filter(inHub).forEach(d => { d.linkedAt = clock; }); render(); }, still ? 0 : 700);   // opens on the K, which turns into the logo
requestAnimationFrame(frame);
})();
