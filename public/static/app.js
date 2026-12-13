// Haptics: a short tap on buttons, a double pulse when something works, a firm one before risky actions.
// Android uses the Vibration API; iPhone (iOS 17.4+) gets its native tick by toggling a hidden system switch.
const quiet = matchMedia('(prefers-reduced-motion: reduce)');
let iosTick;
function haptic(kind = 'tap') {
  if (quiet.matches) return;
  const pattern = {tap: 6, success: [10, 60, 14], warn: 22, error: [28, 70, 28]}[kind];
  if (navigator.vibrate) { try { navigator.vibrate(pattern); } catch {} return; }
  if (!/iPhone|iPad/.test(navigator.userAgent)) return;
  if (!iosTick) { iosTick = document.createElement('label'); iosTick.className = 'hapt'; iosTick.setAttribute('aria-hidden', 'true'); iosTick.innerHTML = '<input type="checkbox" switch tabindex="-1">'; document.body.append(iosTick); }
  const times = Array.isArray(pattern) ? 2 : 1;
  for (let i = 0; i < times; i++) setTimeout(() => iosTick.click(), i * 90);
}
document.addEventListener('pointerdown', e => { if (e.target.closest('.btn, button, .tablist button, .pillnav a, summary, .copy, .help, .gtoc a, label.pick, .seg label')) haptic('tap'); }, {passive: true});
if (document.querySelector('.alert:not(.ok)')) addEventListener('load', () => haptic('error'));

document.addEventListener('click', e => {
  const b = e.target.closest('[data-copy]');
  if (b) { copyText(b.dataset.copy, b); return; }
  // The command itself is clickable too: clicking the code copies it.
  const code = e.target.closest('.copyrow code');
  if (code && !getSelection().toString()) { const btn = code.parentElement.querySelector('[data-copy]'); if (btn) copyText(btn.dataset.copy, btn); return; }
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    const box = tab.closest('[data-tabs]');
    const own = el => el.closest('[data-tabs]') === box;   // nested tabs: only touch this box's own buttons and panels
    box.querySelectorAll('[data-tab]').forEach(x => own(x) && x.classList.toggle('on', x === tab));
    box.querySelectorAll('[data-panel]').forEach(p => own(p) && p.classList.toggle('on', p.dataset.panel === tab.dataset.tab));
  }
});
document.addEventListener('submit', e => {
  const f = e.target, msg = f.dataset.confirm;
  if (f.method === 'dialog') return; // the site's own dialogs just close
  // Refused cookies and now signing in: ask for the login cookie first.
  if (cookieGet() === 'no' && isLoginForm(f) && !f.dataset.ok) { e.preventDefault(); askLoginCookie(() => { f.dataset.ok = 1; f.requestSubmit(e.submitter && e.submitter.form === f ? e.submitter : undefined); }); return; }
  // Risky actions ask first in the site's own dialog; once confirmed, the same submit goes through.
  if (msg && !f.dataset.ok) { e.preventDefault(); askConfirm(f, e.submitter); return; }
  delete f.dataset.ok;
  // One click is enough: the button shows it is working and can't send twice.
  const btn = e.submitter && e.submitter.matches('button') ? e.submitter : null;
  if (!btn || btn.classList.contains('link')) return;
  setTimeout(() => { btn.disabled = true; btn.classList.add('busy'); }, 0);
  setTimeout(() => { btn.disabled = false; btn.classList.remove('busy'); }, 8000);
});
// Coming back with the browser's back button: buttons work again.
addEventListener('pageshow', () => document.querySelectorAll('button.busy').forEach(b => { b.disabled = false; b.classList.remove('busy'); }));
// Live online/offline dots on the dashboard.
const list = document.querySelector('[data-autorefresh]');
if (list) {
  let last = null;
  setInterval(async () => {
    try {
      const r = await fetch('/painel/dispositivos.json', {cache: 'no-store'});
      if (!r.ok) return;
      const sig = JSON.stringify(await r.json());
      if (last !== null && sig !== last && !document.querySelector('details[open], input:focus')) location.reload();
      last = sig;
    } catch {}
  }, 8000);
}

// Pending command approvals (agents without a screen ask here).
const box = document.getElementById('aprovacoes');
if (box) {
  const baseTitle = document.title;
  const esc = t => String(t).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  let prazo = '1h';
  box.addEventListener('change', e => { if (e.target.matches('[data-prazo]')) prazo = e.target.value; });
  let lastSig = '';
  const render = list => {
    const sig = JSON.stringify(list.map(a => a.id));
    if (sig === lastSig) return; // re-rendering would close an open period picker
    lastSig = sig;
    box.hidden = !list.length;
    document.title = list.length ? `(${list.length}) Aprovar pedido · Kukylink` : baseTitle;
    box.innerHTML = list.map(a => a.kind === 'admin' ? `<div class="approval admin"><b>⚠ A IA pediu o MODO ADMIN em "${esc(a.device)}"</b>
      <p>Por 30 minutos ela poderá mexer no computador inteiro (fora da pasta compartilhada) e rodar comandos sem pedir de novo.</p>
      ${a.reason ? `<p class="muted">Motivo: ${esc(a.reason)}</p>` : ''}
      <div class="actions"><button class="btn sm" data-decide="${esc(a.id)}" data-v="aprovar">Liberar por 30 min</button>
      <button class="btn sm ghost" data-decide="${esc(a.id)}" data-v="recusar">Recusar</button></div></div>` : `<div class="approval"><b>⚠ A IA quer executar um comando em "${esc(a.device)}"</b>
      <span class="muted"> · pasta: ${esc(a.cwd)}</span><pre>${esc(a.command)}</pre>
      <div class="actions"><button class="btn sm" data-decide="${esc(a.id)}" data-v="aprovar">Aprovar uma vez</button>
      <span class="trustpick"><button class="btn sm ghost" data-decide="${esc(a.id)}" data-v="sempre" title="Este comando e os próximos neste computador rodam sem perguntar pelo tempo escolhido">Aprovar este e os próximos por</button>
      <select data-prazo aria-label="Por quanto tempo">${[['1h', '1 hora'], ['4h', '4 horas'], ['1d', '1 dia'], ['7d', '7 dias'], ['30d', '30 dias'], ['1a', '1 ano']].map(([v, t]) => `<option value="${v}"${v === prazo ? ' selected' : ''}>${t}</option>`).join('')}</select></span>
      <button class="btn sm ghost" data-decide="${esc(a.id)}" data-v="recusar">Recusar</button></div></div>`).join('');
  };
  const load = async () => { try { const r = await fetch('/painel/aprovacoes.json', {cache: 'no-store'}); if (r.ok) render(await r.json()); } catch {} };
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-decide]'); if (!b) return;
    b.closest('.approval').querySelectorAll('button').forEach(x => x.disabled = true);
    await fetch('/painel/aprovacoes/' + encodeURIComponent(b.dataset.decide), {method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({_csrf: box.dataset.csrf, decisao: b.dataset.v, prazo: b.closest('.approval').querySelector('[data-prazo]')?.value || '1h'})});
    lastSig = ''; load();
  });
  load(); setInterval(load, 3000);
}

// Traffic monitor: sizes come from data attributes (the CSP forbids inline styles), live tiles poll JSON.
document.querySelectorAll('[data-w]').forEach(e => e.style.width = e.dataset.w + '%');
document.querySelectorAll('[data-h]').forEach(e => e.style.height = e.dataset.h + '%');
document.querySelectorAll('[data-f]').forEach(e => e.style.flexGrow = e.dataset.f);
const liveBox = document.querySelector('[data-live-src]');
if (liveBox) {
  const bytes = n => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1000 && i < 4) { n /= 1000; i++; } return `${n.toFixed(n < 10 && i ? 2 : n < 100 && i ? 1 : 0).replace('.', ',')} ${u[i]}`; };
  const fmt = {rx_bps: b => b >= 1e6 ? `${(b / 1e6).toFixed(1).replace('.', ',')} Mbps` : `${Math.round(b / 1e3)} kbps`,
    vps_month: bytes, app_month: bytes, cpu: x => `${(x * 100).toFixed(x < 0.1 ? 1 : 0).replace('.', ',')}%`};
  fmt.tx_bps = fmt.rx_bps;
  const tick = async () => {
    try {
      const r = await fetch(liveBox.dataset.liveSrc, {cache: 'no-store'}); if (!r.ok) return;
      const d = await r.json();
      document.querySelectorAll('[data-live]').forEach(e => { const k = e.dataset.live; if (k in d && fmt[k]) e.textContent = fmt[k](d[k]); });
    } catch {}
  };
  setInterval(tick, 3000);
}

// Admin → E-mail e SMS: keeps the WhatsApp QR code fresh while pairing.
(() => {
  const badge = document.querySelector('[data-wa-badge]');
  if (!badge) return;
  let last = null;
  const tick = async () => {
    try {
      const s = await (await fetch('/admin/canais/whatsapp.json', {cache: 'no-store'})).json();
      if (last && s.state !== last) return location.reload();
      last = s.state;
      const img = document.querySelector('[data-wa-qr]');
      if (img && s.qr && img.src !== s.qr) img.src = s.qr;
      if (['qr', 'pairing', 'connecting'].includes(s.state)) setTimeout(tick, 3000);
    } catch { setTimeout(tick, 6000); }
  };
  tick();
})();

// Install tabs open on the visitor's own system.
(() => {
  const ua = navigator.userAgent, os = /Android/i.test(ua) ? 'android' : /Mac|iPhone|iPad/i.test(ua) ? 'mac' : /Linux|CrOS/i.test(ua) ? 'linux' : 'win';
  document.querySelectorAll('[data-os-tabs]').forEach(box => {
    const t = box.querySelector(`[data-tab="${os}"]`);
    if (!t) return;
    box.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === t));
    box.querySelectorAll('[data-panel]').forEach(x => x.classList.toggle('on', x.dataset.panel === os));
    t.insertAdjacentHTML('beforeend', '<span class="you">seu</span>');
  });
})();

// Header: highlight the page the visitor is on.
document.querySelectorAll('.pillnav a').forEach(a => {
  const p = new URL(a.href).pathname;
  if (p !== '/' && (location.pathname === p || (p !== '/painel' && location.pathname.startsWith(p + '/')))) a.classList.add('on');
});

// Copy with a small confirmation that doesn't move anything on the page.
let toastTimer;
function toast(text) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = text; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}
// The button itself says "Copiado" (nothing floats over the page); its width never shrinks, so nothing jumps.
function copyText(text, el) {
  navigator.clipboard.writeText(text).then(() => {
    haptic('success');
    if (!el.dataset.label) el.dataset.label = el.innerHTML;
    el.style.minWidth = el.offsetWidth + 'px';
    el.textContent = el.classList.contains('askchip') ? '✓ Copiado. Cole na sua IA' : /prompt/i.test(el.dataset.label) ? '✓ Prompt copiado' : '✓ Copiado';
    el.classList.add('copied');
    clearTimeout(el._t); el._t = setTimeout(() => { el.classList.remove('copied'); el.innerHTML = el.dataset.label; el.style.minWidth = ''; }, 1600);
  }, () => { haptic('error'); toast('Não deu para copiar. Selecione o texto e copie.'); });
}

// Password fields: a button to see what you typed.
document.querySelectorAll('input[type=password]').forEach(inp => {
  const wrap = document.createElement('span'); wrap.className = 'pw';
  inp.replaceWith(wrap); wrap.append(inp);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'pwtoggle'; b.textContent = 'Mostrar';
  b.setAttribute('aria-label', 'Mostrar senha');
  b.addEventListener('click', () => {
    const show = inp.type === 'password'; inp.type = show ? 'text' : 'password';
    b.textContent = show ? 'Ocultar' : 'Mostrar'; b.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha'); inp.focus();
  });
  wrap.append(b);
});

// Pairing code: letters in capitals and the dash in place, however it was typed or pasted.
document.querySelectorAll('input.codeinput:not([inputmode=numeric])').forEach(inp => inp.addEventListener('input', () => {
  const v = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  inp.value = v.length > 4 ? v.slice(0, 4) + '-' + v.slice(4) : v;
}));

// Header gets its edge only once the page scrolls under it.
const header = document.querySelector('.top');
if (header) { const f = () => header.classList.toggle('scrolled', scrollY > 8); f(); addEventListener('scroll', f, {passive: true}); }

// Mobile menu that scrolls sideways: fade the edge only when there is more to see.
// The page you are on is centred (scrolling only the menu, never the page), and each edge fades only when more hides there.
document.querySelectorAll('.pillnav, .tablist').forEach(n => {
  const f = () => { n.classList.toggle('more', n.scrollWidth - n.clientWidth - n.scrollLeft > 4); n.classList.toggle('less', n.scrollLeft > 4); };
  const center = a => { if (a && n.scrollWidth > n.clientWidth) n.scrollTo({left: a.offsetLeft - (n.clientWidth - a.offsetWidth) / 2, behavior: 'smooth'}); };
  n.scrollLeft = 0; const cur = n.querySelector('a.on, button.on');
  if (cur && n.scrollWidth > n.clientWidth) n.scrollLeft = cur.offsetLeft - (n.clientWidth - cur.offsetWidth) / 2;
  f(); n.addEventListener('scroll', f, {passive: true}); addEventListener('resize', f);
  n.addEventListener('click', e => center(e.target.closest('a, button')));
});

// "Exibir mais" on long lists (recent activity shows 5 rows at first).
document.querySelectorAll('[data-showmore]').forEach(b => {
  const t = document.getElementById(b.dataset.showmore), more = b.textContent;
  b.addEventListener('click', () => { const open = t.classList.toggle('open'); b.textContent = open ? b.dataset.less : more; });
});

// Guide index: open on wide screens, folded on phones so the content comes first.
document.querySelectorAll('[data-open-wide]').forEach(d => { if (matchMedia('(min-width: 861px)').matches) d.open = true; });

// Code fields: a "Colar" button, and the form sends itself once a full 6-digit code is pasted or filled by the phone.
document.querySelectorAll('input[autocomplete=one-time-code]').forEach(inp => {
  const form = inp.form, send = () => { if (/^\d{6}$/.test(inp.value.replace(/\D/g, '')) && form && !form.dataset.sent) { form.dataset.sent = 1; haptic('success'); form.requestSubmit(); } };
  inp.addEventListener('input', e => { if (e.inputType === 'insertFromPaste' || e.inputType === 'insertReplacementText' || !e.inputType) send(); });
  if (!navigator.clipboard?.readText) return;
  const wrap = document.createElement('span'); wrap.className = 'pw'; inp.replaceWith(wrap); wrap.append(inp);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'pwtoggle'; b.textContent = 'Colar';
  b.setAttribute('aria-label', 'Colar o código copiado');
  b.addEventListener('click', async () => {
    try { const t = (await navigator.clipboard.readText()).trim(); const d = t.replace(/\D/g, ''); inp.value = d.length === 6 ? d : t.slice(0, 14); inp.focus(); send(); }
    catch { toast('Toque e segure no campo e escolha Colar.'); }
  });
  wrap.append(b);
});

// Download a text (recovery codes) as a file.
document.addEventListener('click', e => {
  const b = e.target.closest('[data-download]'); if (!b) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([b.dataset.text + '\n'], {type: 'text/plain'})); a.download = b.dataset.download;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); haptic('success');
});

// Popover help: also closes with a tap outside on older iOS that lacks light dismiss.
document.addEventListener('toggle', e => { if (e.target.matches?.('.helppop') && e.newState === 'open') haptic('tap'); }, true);

// Site dialog (no browser popups): title, text, OK label, optional link. onYes runs only on OK.
let confirmBox;
function ask(o, onYes) {
  haptic('warn');
  if (!confirmBox) {
    confirmBox = document.createElement('dialog'); confirmBox.className = 'confirm';
    confirmBox.innerHTML = '<form method="dialog"><h2></h2><p></p><a class="more"></a><div class="actions"><button class="btn ghost" value="no">Cancelar</button><button class="btn" value="yes"></button></div></form>';
    document.body.append(confirmBox);
    confirmBox.addEventListener('click', e => { if (e.target === confirmBox) confirmBox.close('no'); }); // tap outside = cancel
  }
  const ok = confirmBox.querySelector('[value=yes]'), link = confirmBox.querySelector('a.more');
  confirmBox.querySelector('h2').textContent = o.title || 'Tem certeza?';
  confirmBox.querySelector('p').textContent = o.text || '';
  ok.textContent = o.ok || 'Confirmar';
  ok.classList.toggle('danger', !!o.danger);
  link.hidden = !o.link; if (o.link) { link.href = o.link; link.textContent = o.linkText || 'Saber mais'; }
  confirmBox.returnValue = '';
  confirmBox.onclose = () => { if (confirmBox.returnValue === 'yes') { haptic('tap'); onYes(); } };
  confirmBox.showModal();
  confirmBox.querySelector('[value=no]').focus(); // the safe choice is the default
}
// Forms with data-confirm ask first; once confirmed, the same submit goes through.
function askConfirm(form, submitter) {
  const d = form.dataset;
  ask({title: d.confirmTitle, text: d.confirm, ok: d.confirmOk, link: d.confirmLink, linkText: d.confirmLinkText,
    danger: !d.confirmOk || /apagar|remover|liberar|sair|desligar|revogar|recusar/i.test(d.confirmOk + ' ' + d.confirm.slice(0, 40))},
    () => { form.dataset.ok = 1; if ('cookieRefuse' in d) cookieChoice('no'); form.requestSubmit(submitter && submitter.form === form ? submitter : undefined); });
}

// ---------- cookies ----------
// Only necessary cookies exist. The choice lives in local storage (never sent to the server).
const COOKIE_KEY = 'kl-cookies';
const cookieGet = () => { try { return localStorage.getItem(COOKIE_KEY); } catch { return null; } };
function cookieChoice(v) {
  try { localStorage.setItem(COOKIE_KEY, v); } catch {}
  const bar = document.getElementById('cookiebar'); if (bar) bar.hidden = true;
  const label = document.getElementById('cookie-choice'); if (label) label.textContent = v === 'ok' ? 'aceitou os cookies necessários' : 'recusou os cookies';
}
(() => {
  const c = cookieGet(), bar = document.getElementById('cookiebar'), label = document.getElementById('cookie-choice');
  if (label && c) label.textContent = c === 'ok' ? 'aceitou os cookies necessários' : 'recusou os cookies';
  // Signed-in people who never answered: being in the account already means they used the login cookie, so the bar just asks once.
  if (bar && !c && !location.pathname.startsWith('/cookies')) bar.hidden = false;
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-cookies]');
    if (b) { cookieChoice(b.dataset.cookies); haptic(b.dataset.cookies === 'ok' ? 'success' : 'tap'); return; }
    // Refused, then tried to sign in with Google/Discord/code: the login cookie is needed, ask first.
    const a = e.target.closest('a[href^="/entrar/"]');
    if (a && cookieGet() === 'no') { e.preventDefault(); askLoginCookie(() => { location.href = a.href; }); }
  });
})();
function askLoginCookie(go) {
  ask({title: 'Entrar precisa de 1 cookie', text: 'Você recusou os cookies. Para entrar na conta, o site precisa do cookie de login (só ele: nada de rastreio ou propaganda). Aceitar e continuar?',
    ok: 'Aceitar e entrar', link: '/cookies', linkText: 'Ver os cookies que usamos'}, () => { cookieChoice('ok'); go(); });
}
const isLoginForm = f => /^\/(entrar|criar-conta)(\/|$)/.test(new URL(f.action, location.href).pathname);

// Coffee cup mascot with the Bolha moves: eyes follow the pointer (or wander when idle), natural blink,
// a happy face when you come close, winks and a springy squash when tapped. Off with reduced motion.
(() => {
  const cups = [...document.querySelectorAll('svg.coffee')];
  if (!cups.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const clamp = v => Math.max(-1, Math.min(1, v));
  const ptr = {x: innerWidth / 2, y: innerHeight / 3, t: -1e9};
  addEventListener('pointermove', e => { ptr.x = e.clientX; ptr.y = e.clientY; ptr.t = performance.now(); }, {passive: true});
  const wink = age => age < 0 || age > .34 ? 0 : age < .1 ? .5 - .5 * Math.cos(Math.PI * age / .1) : age < .22 ? 1 : .5 + .5 * Math.cos(Math.PI * (age - .22) / .12);
  const st = cups.map((svg, i) => {
    const q = s => [...svg.querySelectorAll(s)];
    const c = {svg, gx: 0, gy: 0, happy: 0, goal: 0, open: 0, s: 0, v: 0, winkAt: -9, phase: i * 1.7 + Math.random() * 3, vis: false,
      cup: svg.querySelector('.cup'), shadow: svg.querySelector('.shadow'), steam: svg.querySelector('.steam'),
      eyes: q('.eye'), happyEyes: q('.happy'), brows: q('.brow'), mouth: svg.querySelector('.mouth'), omouth: svg.querySelector('.omouth')};
    const zone = svg.closest('.card') || svg;
    zone.addEventListener('pointerenter', () => { c.goal = 1; c.v += 1.2; });
    zone.addEventListener('pointerleave', () => { c.goal = 0; });
    svg.addEventListener('pointerdown', () => {
      c.v -= 2.6; c.goal = 1; c.open = 1; c.winkAt = performance.now() / 1000;
      c.steam.classList.remove('puff'); void c.steam.getBoundingClientRect(); c.steam.classList.add('puff');
      clearTimeout(c.puffT); c.puffT = setTimeout(() => c.steam.classList.remove('puff'), 1500);
    });
    return c;
  });
  let raf = 0, last = 0;
  const io = new IntersectionObserver(es => { for (const e of es) st.find(c => c.svg === e.target).vis = e.isIntersecting; go(); });
  st.forEach(c => io.observe(c.svg));
  document.addEventListener('visibilitychange', go);
  function go() { if (!raf && !document.hidden && st.some(c => c.vis)) { last = 0; raf = requestAnimationFrame(frame); } }
  function frame(ts) {
    raf = 0;
    const t = ts / 1000, dt = last ? Math.min(.05, (ts - last) / 1000) : .016; last = ts;
    const follow = 1 - Math.pow(.82, dt * 60), soft = 1 - Math.pow(.9, dt * 60);
    for (const c of st) {
      if (!c.vis) continue;
      const r = c.svg.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height * .62;
      let dx = (ptr.x - cx) / Math.max(160, innerWidth * .3), dy = (ptr.y - cy) / Math.max(160, innerHeight * .3);
      if (ts - ptr.t > 4000) { dx = Math.sin(t * .55 + c.phase) * .55; dy = Math.sin(t * .37 + c.phase * 2) * .3; } // idle: looks around
      c.gx += (clamp(dx) - c.gx) * follow; c.gy += (clamp(dy) - c.gy) * follow;
      c.happy += (c.goal - c.happy) * soft;
      c.open *= Math.pow(.18, dt);
      c.v += (-170 * c.s - 11 * c.v) * dt * .016 * 60; c.s += c.v * dt; // spring: squash and stretch that settles smoothly
      const tb = (t + c.phase) % 5.36, blink = tb > 5.08 ? Math.sin((tb - 5.08) / .28 * Math.PI) ** 2 : 0;
      const age = t - c.winkAt, wl = wink(age - .03), wr = wink(age - .43);
      const breath = Math.sin(t * 2.1 + c.phase) * .012, s = Math.max(-.16, Math.min(.16, c.s * .6));
      c.cup.setAttribute('transform', `translate(31 54) scale(${1 + s} ${1 - s + breath}) translate(-31 -54)`);
      c.shadow.setAttribute('transform', `translate(31 57.5) scale(${1 + s * 1.4} 1) translate(-31 -57.5)`);
      for (const e of c.eyes) {
        const side = +e.dataset.side, closed = Math.max(blink, side < 0 ? wl : wr);
        e.setAttribute('cx', (side < 0 ? 25 : 37) + c.gx * 2.3); e.setAttribute('cy', 41.2 + c.gy * 1.7);
        e.setAttribute('ry', 2.2 * (1 - closed) + .3 * closed); e.setAttribute('opacity', 1 - c.happy);
      }
      for (const e of c.happyEyes) { e.setAttribute('opacity', c.happy); e.setAttribute('transform', `translate(${c.gx * 2.3} ${c.gy * 1.7})`); }
      for (const e of c.brows) {
        const side = +e.dataset.side, x = side < 0 ? 25 : 37;
        e.setAttribute('transform', `translate(${c.gx * 1.5} ${c.gy * 1.1 - c.happy * 1.1}) rotate(${side * c.happy * 9 + c.gx * 6} ${x} 35.8)`);
      }
      const w = 2.6 + c.happy * .9, y = 45.6, sl = c.gx * .5, mid = y + 2.4 + c.happy * 1.4;
      c.mouth.setAttribute('d', `M${31 - w} ${y + sl}Q31 ${mid} ${31 + w} ${y - sl}`);
      c.mouth.setAttribute('opacity', 1 - c.open);
      c.omouth.setAttribute('d', `M${31 - w} ${y + sl}Q31 ${y + 1 + 6 * c.open} ${31 + w} ${y - sl}Z`);
      c.omouth.setAttribute('opacity', c.open > .05 ? 1 : 0);
    }
    go();
  }
})();
