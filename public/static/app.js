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
    const prev = [...box.querySelectorAll('[data-tab].on')].find(own);
    box.querySelectorAll('[data-tab]').forEach(x => own(x) && x.classList.toggle('on', x === tab));
    box.querySelectorAll('[data-panel]').forEach(p => own(p) && p.classList.toggle('on', p.dataset.panel === tab.dataset.tab));
    if (prev && prev !== tab) slidePill(prev, tab);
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
  try { sessionStorage.setItem('kl-sent', JSON.stringify([f.getAttribute('action'), location.pathname, sameAction(f.getAttribute('action')).indexOf(f)])); } catch {}
  // One click is enough: the button shows it is working and can't send twice.
  const btn = e.submitter && e.submitter.matches('button') ? e.submitter : null;
  if (!btn || btn.classList.contains('link')) return;
  setTimeout(() => { btn.disabled = true; btn.classList.add('busy'); }, 0);
  setTimeout(() => { btn.disabled = false; btn.classList.remove('busy'); }, 8000);
});
// Coming back with the browser's back button: buttons work again.
addEventListener('pageshow', () => document.querySelectorAll('button.busy').forEach(b => { b.disabled = false; b.classList.remove('busy'); }));
// The selected pill moves from the old tab to the new one, on a small arc.
function slidePill(from, to) {
  if (quiet.matches || from.parentElement !== to.parentElement) return;
  const bar = to.parentElement, at = b => ({left: b.offsetLeft + 'px', top: b.offsetTop + 'px', width: b.offsetWidth + 'px', height: b.offsetHeight + 'px'});
  bar.querySelectorAll('.tabpill').forEach(x => x.remove());
  bar.querySelectorAll('.arriving').forEach(x => x.classList.remove('arriving'));
  const pill = document.createElement('span'); pill.className = 'tabpill'; pill.setAttribute('aria-hidden', 'true'); Object.assign(pill.style, at(to));
  bar.append(pill); to.classList.add('arriving');
  const mid = {left: (from.offsetLeft + to.offsetLeft) / 2 + 'px', top: (from.offsetTop + to.offsetTop) / 2 - 7 + 'px', width: (from.offsetWidth + to.offsetWidth) / 2 + 'px', height: to.offsetHeight + 'px'};
  pill.animate([at(from), mid, at(to)], {duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)'}).onfinish = () => { to.classList.remove('arriving'); pill.remove(); };
}
// Switches stretch only when the person flips them, not when the page loads.
document.addEventListener('change', e => { if (e.target.matches('input[type=checkbox], .seg input')) e.target.classList.add('flip'); });
const sameAction = a => [...document.querySelectorAll('form')].filter(f => f.getAttribute('action') === a);
// Live online/offline dots on the dashboard.
const list = document.querySelector('[data-autorefresh]');
if (list) {
  let last = null;
  setInterval(async () => {
    if (document.hidden) return; // a hidden tab asks nothing; it catches up as soon as it is shown
    if (document.querySelector('[data-orbit].live')) return; // the orbit (orbita.js) is running and refreshes itself without reloading
    try {
      const r = await fetch('/painel/dispositivos.json', {cache: 'no-store'});
      if (!r.ok) return;
      // only what changes the page: last_seen moves on every poll and must not reload it
      const sig = JSON.stringify((await r.json()).map(({seen, ...d}) => d));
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
    if (sig === lastSig || box.querySelector('.done, .sending')) return; // re-rendering would close an open period picker or cut the confirmation short
    lastSig = sig;
    box.hidden = !list.length;
    document.title = list.length ? `(${list.length}) Aprovar pedido · Kukylink` : baseTitle;
    box.innerHTML = list.map(a => a.kind === 'tela' ? `<div class="approval admin"><b>⚠ A IA pediu para ${a.mode === 'controlar' ? 'VER E CONTROLAR A TELA' : 'VER A TELA'} de "${esc(a.device)}"</b>
      <p>${a.mode === 'controlar' ? 'Por 30 minutos ela poderá ver a tela, clicar e digitar nesse aparelho. Ela não digita senhas e pede sua confirmação antes de enviar, pagar ou apagar.' : 'Por 30 minutos ela poderá tirar prints da tela desse aparelho, sem clicar nem digitar.'} Os prints não ficam guardados no servidor. No aparelho, um aviso fica visível o tempo todo e você pode parar quando quiser.</p>
      ${a.reason ? `<p class="muted">Motivo: ${esc(a.reason)}</p>` : ''}
      <div class="actions"><button class="btn sm" data-decide="${esc(a.id)}" data-v="aprovar">Liberar por 30 min</button>
      <button class="btn sm ghost" data-decide="${esc(a.id)}" data-v="recusar">Recusar</button></div></div>` : a.kind === 'admin' ? `<div class="approval admin"><b>⚠ A IA pediu o MODO ADMIN em "${esc(a.device)}"</b>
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
    const card = b.closest('.approval'), buttons = card.querySelectorAll('button');
    buttons.forEach(x => x.disabled = true); b.classList.add('busy'); card.classList.add('sending');
    let res = null;
    try {
      const r = await fetch('/painel/aprovacoes/' + encodeURIComponent(b.dataset.decide), {method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({_csrf: box.dataset.csrf, decisao: b.dataset.v, prazo: card.querySelector('[data-prazo]')?.value || '1h'})});
      if (r.ok) res = await r.json();
    } catch {}
    if (!res) { buttons.forEach(x => x.disabled = false); b.classList.remove('busy'); card.classList.remove('sending'); haptic('error'); toast('Não deu para enviar. Tente de novo.'); return; }
    if (!res.ok) { card.classList.remove('sending'); haptic('error'); toast('Esse pedido já não está mais esperando.'); lastSig = ''; load(); return; }
    // The server confirmed: only now the card says so.
    const no = b.dataset.v === 'recusar';
    card.className = 'approval done' + (no ? ' no' : '');
    card.innerHTML = `<svg class="drawcheck" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23"/><path d="${no ? 'M18 18l16 16M34 18L18 34' : 'M15 27l7.5 7.5L37 19'}"/></svg><b role="status">${no ? 'Recusado' : 'Aprovado'}</b>`;
    haptic(no ? 'tap' : 'success');
    setTimeout(() => card.classList.add('leaving'), 1300);
    setTimeout(() => { card.remove(); lastSig = ''; load(); }, 1500);
  });
  load(); setInterval(() => { if (!document.hidden) load(); }, 3000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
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
  setInterval(() => { if (!document.hidden) tick(); }, 3000);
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
  // iPadOS says "Macintosh" too: a Mac with a touch screen is an iPad
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  const os = ios ? 'ios' : /Android/i.test(ua) ? 'android' : /Mac/i.test(ua) ? 'mac' : /Linux|CrOS/i.test(ua) ? 'linux' : 'win';
  document.querySelectorAll('[data-os-tabs]').forEach(box => {
    if (ios) box.insertAdjacentHTML('afterbegin', '<p class="iosnote">Você está num iPhone ou iPad. Eles não podem ser conectados (a Apple não deixa apps rodarem em segundo plano), mas pelo ChatGPT ou Claude no iPhone você usa o seu computador ou Android conectado. Faça a instalação no computador.</p>');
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
  // narrow phones show just "Baixar" (CSS hides the second word), so the menu fits in one line
  if (a.textContent === 'Baixar app') { const s = document.createElement('span'); s.className = 'nm'; s.textContent = ' app'; a.textContent = 'Baixar'; a.append(s); }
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
    el.classList.remove('copied'); void el.offsetWidth; el.classList.add('copied');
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
  inp.classList.toggle('codeok', v.length === 8);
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
  b.addEventListener('click', () => {
    t.querySelectorAll('tr.more').forEach((tr, i) => tr.style.animationDelay = Math.min(i, 8) * 40 + 'ms');
    const open = t.classList.toggle('open'); b.textContent = open ? b.dataset.less : more;
  });
});

// Guide index: open on wide screens, folded on phones so the content comes first.
document.querySelectorAll('[data-open-wide]').forEach(d => { if (matchMedia('(min-width: 861px)').matches) d.open = true; });

// Code fields: a "Colar" button, and the form sends itself once a full 6-digit code is pasted or filled by the phone.
document.querySelectorAll('input[autocomplete=one-time-code]').forEach(inp => {
  const form = inp.form, send = () => { if (/^\d{6}$/.test(inp.value.replace(/\D/g, '')) && form && !form.dataset.sent) { form.dataset.sent = 1; inp.classList.add('codeok'); haptic('success'); form.requestSubmit(); } };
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
// The help popover grows out of the "?" that opened it (origin of the touch).
document.addEventListener('click', e => {
  const b = e.target.closest?.('[popovertarget]'), pop = b && document.getElementById(b.getAttribute('popovertarget'));
  if (!pop || !pop.matches('.helppop')) return;
  requestAnimationFrame(() => growFrom(pop, b));
});
function growFrom(el, from) {
  const r = el.getBoundingClientRect(), b = from.getBoundingClientRect();
  el.style.transformOrigin = `${Math.round(b.left + b.width / 2 - r.left)}px ${Math.round(b.top + b.height / 2 - r.top)}px`;
}
// Cards and lists come in one after the other the first time each page is seen, never again. Daily tools stay instant.
(() => {
  const items = document.querySelectorAll('.timeline>li, .trust-grid>div, .drippyband, .grid3>.card, .news, .dls>.dl');
  if (!items.length || !window.IntersectionObserver || quiet.matches || /^\/(admin|oficina|painel)/.test(location.pathname)) return;
  let seen = []; try { seen = JSON.parse(localStorage.getItem('kl-seen')) || []; } catch {}
  if (seen.includes(location.pathname)) return;
  const io = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }), {rootMargin: '0px 0px -10% 0px'});
  items.forEach(el => {
    el.classList.add('reveal'); el.style.transitionDelay = Math.min([...el.parentElement.children].indexOf(el), 6) * 40 + 'ms';
    el.addEventListener('transitionend', e => { if (e.target === el && el.classList.contains('in')) { el.classList.remove('reveal', 'in'); el.style.transitionDelay = ''; } });
    io.observe(el);
  });
  try { localStorage.setItem('kl-seen', JSON.stringify([...seen, location.pathname].slice(-30))); } catch {}
})();

// Guide index: marks the section being read.
(() => {
  const links = [...document.querySelectorAll('.gtoc a[href^="#"]')];
  if (!links.length || !window.IntersectionObserver) return;
  const io = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) links.forEach(a => a.classList.toggle('on', a.hash === '#' + en.target.id)); }), {rootMargin: '-15% 0px -75% 0px'});
  links.forEach(a => { const sec = document.getElementById(a.hash.slice(1)); if (sec) io.observe(sec); });
})();

// Saving confirms on the button itself, once the page is back with the server's confirmation.
(() => {
  let action, path, nth; try { [action, path, nth] = JSON.parse(sessionStorage.getItem('kl-sent')) || []; sessionStorage.removeItem('kl-sent'); } catch {}
  // Back on the same page with no error on it: the server took it.
  if (!action || path !== location.pathname || path === '/painel' || document.querySelector('.alert:not(.ok)')) return;
  const b = [...(sameAction(action)[nth]?.querySelectorAll('button') || [])].find(x => /^salvar/i.test(x.textContent.trim()));
  if (!b) return;
  const label = b.textContent; b.textContent = '✓ Salvo'; b.classList.add('copied');
  setTimeout(() => { b.textContent = label; b.classList.remove('copied'); }, 1800);
})();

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
  confirmBox.style.transformOrigin = '';
  confirmBox.showModal();
  if (o.from) growFrom(confirmBox, o.from); // it opens out of the button that asked
  confirmBox.querySelector('[value=no]').focus(); // the safe choice is the default
}
// Forms with data-confirm ask first; once confirmed, the same submit goes through.
function askConfirm(form, submitter) {
  const d = form.dataset;
  ask({from: submitter, title: d.confirmTitle, text: d.confirm, ok: d.confirmOk, link: d.confirmLink, linkText: d.confirmLinkText,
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
// a happy face when you come close, and on a tap a little hop (anticipation, stretch, landing squash),
// winks and floating hearts. The steam is drawn live: soft wisps that rise, sway and fade. Off with reduced motion.
(() => {
  const cups = [...document.querySelectorAll('svg.coffee')];
  if (!cups.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const NS = 'http://www.w3.org/2000/svg', el = (n, a = {}) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));
  const ease = x => x < .5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
  const ptr = {x: innerWidth / 2, y: innerHeight / 3, t: -1e9};
  addEventListener('pointermove', e => { ptr.x = e.clientX; ptr.y = e.clientY; ptr.t = performance.now(); }, {passive: true});
  const wink = age => age < 0 || age > .34 ? 0 : age < .1 ? .5 - .5 * Math.cos(Math.PI * age / .1) : age < .22 ? 1 : .5 + .5 * Math.cos(Math.PI * (age - .22) / .12);
  // smooth line through points (Catmull-Rom as cubic Béziers)
  const smooth = pts => pts.reduce((d, p, i) => {
    if (!i) return `M${p[0].toFixed(2)} ${p[1].toFixed(2)}`;
    const a = pts[i - 2] || pts[i - 1], b = pts[i - 1], c = p, n = pts[i + 1] || p;
    return d + `C${(b[0] + (c[0] - a[0]) / 6).toFixed(2)} ${(b[1] + (c[1] - a[1]) / 6).toFixed(2)} ${(c[0] - (n[0] - b[0]) / 6).toFixed(2)} ${(c[1] - (n[1] - b[1]) / 6).toFixed(2)} ${c[0].toFixed(2)} ${c[1].toFixed(2)}`;
  }, '');
  let uid = 0;
  const st = cups.map((svg, i) => {
    const q = s => [...svg.querySelectorAll(s)], id = 'cf' + (++uid);
    svg.classList.add('live');
    // live steam: gradient (solid at the cup, gone at the top) and a soft blur
    const defs = el('defs');
    const g = el('linearGradient', {id: id + 'g', gradientUnits: 'userSpaceOnUse', x1: 0, y1: 27, x2: 0, y2: 3});
    g.append(el('stop', {offset: 0, 'stop-color': '#fff6ea', 'stop-opacity': 0}), el('stop', {offset: .18, 'stop-color': '#fff6ea', 'stop-opacity': .85}), el('stop', {offset: 1, 'stop-color': '#fff6ea', 'stop-opacity': 0}));
    const f = el('filter', {id: id + 'f', x: '-50%', y: '-20%', width: '200%', height: '140%'}); f.append(el('feGaussianBlur', {stdDeviation: .7}));
    defs.append(g, f); svg.prepend(defs);
    const steam = svg.querySelector('.steam'); steam.replaceChildren(); steam.setAttribute('filter', `url(#${id}f)`);
    const wisps = [0, 1, 2].map(k => { const p = el('path', {fill: 'none', stroke: `url(#${id}g)`, 'stroke-linecap': 'round'}); steam.append(p); return {p, x: 24 + k * 7.5, seed: Math.random() * 9, off: k / 3 + Math.random() * .1}; });
    const hearts = el('g', {class: 'hearts'}); svg.append(hearts);
    const c = {svg, gx: 0, gy: 0, happy: 0, goal: 0, open: 0, openGoal: 0, s: 0, v: 0, hopAt: -9, winkAt: -9, puff: 0, phase: i * 1.7 + Math.random() * 3, vis: false,
      cup: svg.querySelector('.cup'), shadow: svg.querySelector('.shadow'), wisps, hearts, beats: [],
      eyes: q('.eye'), happyEyes: q('.happy'), brows: q('.brow'), mouth: svg.querySelector('.mouth'), omouth: svg.querySelector('.omouth')};
    const zone = svg.closest('.card') || svg;
    zone.addEventListener('pointerenter', () => { c.goal = 1; c.v += .9; });
    zone.addEventListener('pointerleave', () => { c.goal = 0; });
    // never selectable or draggable like a normal picture: it would break the magic
    for (const ev of ['selectstart', 'dragstart', 'contextmenu', 'dblclick']) svg.addEventListener(ev, e => e.preventDefault());
    svg.addEventListener('pointerdown', e => {
      e.preventDefault(); getSelection()?.removeAllRanges();
      const now = performance.now() / 1000;
      if (now - c.hopAt < .55) return;
      c.hopAt = now; c.winkAt = now + .1; c.goal = 1; c.openGoal = 1; c.puff = 1;
      for (let k = 0; k < 2; k++) { const h = el('path', {d: 'M0 1.6C-2.6-.4-2.4-2.6-.9-2.6c.6 0 .9.4.9.4s.3-.4.9-.4c1.5 0 1.7 2.2-.9 4.2z', fill: k ? '#ffb020' : '#ff6a00', opacity: 0}); hearts.append(h); c.beats.push({h, t0: now + .18 + k * .16, x: 31 + (k ? 9 : -9) + Math.random() * 3 - 1.5, drift: (k ? 1 : -1) * (2 + Math.random() * 2)}); }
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
    const k = r => 1 - Math.pow(r, dt * 60);
    for (const c of st) {
      if (!c.vis) continue;
      const r = c.svg.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height * .62;
      let dx = (ptr.x - cx) / Math.max(160, innerWidth * .3), dy = (ptr.y - cy) / Math.max(160, innerHeight * .3);
      if (ts - ptr.t > 4000) { dx = Math.sin(t * .55 + c.phase) * .55; dy = Math.sin(t * .37 + c.phase * 2) * .3; }
      c.gx += (clamp(dx) - c.gx) * k(.86); c.gy += (clamp(dy) - c.gy) * k(.86);
      c.happy += (c.goal - c.happy) * k(.92);
      c.openGoal *= Math.pow(.25, dt); c.open += (c.openGoal - c.open) * k(.8);
      c.puff *= Math.pow(.35, dt);
      // the hop: .09 s crouch, .4 s in the air, then the spring takes the landing
      const ha = t - c.hopAt; let lift = 0, crouch = 0, tilt = 0;
      if (ha >= 0 && ha < .09) crouch = Math.sin(ha / .09 * Math.PI / 2) * .1;
      else if (ha >= .09 && ha < .49) { const u = (ha - .09) / .4; lift = 4 * u * (1 - u) * 6; crouch = -(1 - u) * .09 * Math.sin(u * Math.PI); tilt = Math.sin(u * Math.PI * 2) * 5; if (u > .97 && !c.landed) { c.v += 2.2; c.landed = true; } }
      else c.landed = false;
      c.v += (-150 * c.s - 9 * c.v) * dt; c.s += c.v * dt;
      const tb = (t + c.phase) % 5.36, blink = tb > 5.08 ? Math.sin((tb - 5.08) / .28 * Math.PI) ** 2 : 0;
      const age = t - c.winkAt, wl = wink(age), wr = wink(age - .4);
      const breath = Math.sin(t * 2.1 + c.phase) * .012, sq = clamp(c.s * .5 + crouch, -.16, .16);
      c.cup.setAttribute('transform', `translate(31 54) translate(0 ${-lift}) rotate(${tilt}) scale(${1 + sq} ${1 - sq + breath}) translate(-31 -54)`);
      const shadowK = 1 - lift / 14;
      c.shadow.setAttribute('transform', `translate(31 57.5) scale(${(1 + sq * 1.2) * shadowK} 1) translate(-31 -57.5)`);
      c.shadow.setAttribute('opacity', .4 + .6 * shadowK);
      // eyes squint into happy arcs instead of just fading
      const squint = ease(clamp(c.happy, 0, 1));
      for (const e of c.eyes) {
        const side = +e.dataset.side, closed = Math.max(blink, side < 0 ? wl : wr, squint);
        e.setAttribute('cx', (side < 0 ? 25 : 37) + c.gx * 2.3); e.setAttribute('cy', 41.2 + c.gy * 1.7 - squint * .4);
        e.setAttribute('ry', Math.max(.25, 2.2 * (1 - closed))); e.setAttribute('opacity', clamp(1.25 - squint * 1.4, 0, 1));
      }
      for (const e of c.happyEyes) { e.setAttribute('opacity', clamp(squint * 1.4 - .3, 0, 1)); e.setAttribute('transform', `translate(${c.gx * 2.3} ${c.gy * 1.7 + (1 - squint) * .8})`); }
      for (const e of c.brows) {
        const side = +e.dataset.side, x = side < 0 ? 25 : 37;
        e.setAttribute('transform', `translate(${c.gx * 1.5} ${c.gy * 1.1 - squint * 1.1 - lift * .05}) rotate(${side * squint * 9 + c.gx * 6} ${x} 35.8)`);
      }
      const w = 2.6 + squint * .9 + c.open * .6, y = 45.6, sl = c.gx * .5, mid = y + 2.4 + squint * 1.4;
      c.mouth.setAttribute('d', `M${31 - w} ${y + sl}Q31 ${mid} ${31 + w} ${y - sl}`);
      c.mouth.setAttribute('opacity', clamp(1 - c.open * 1.6, 0, 1));
      c.omouth.setAttribute('d', `M${31 - w} ${y + sl}Q31 ${y + 1.5 + 6 * c.open} ${31 + w} ${y - sl}Z`);
      c.omouth.setAttribute('opacity', clamp(c.open * 1.8, 0, 1));
      // steam: each wisp is born at the coffee, rises, sways more as it goes up, thins out and fades
      for (const w of c.wisps) {
        const cyc = 3.8 - c.puff * 1.6, p = ((t / cyc) + w.off) % 1, len = 6 + 15 * ease(Math.min(1, p * 1.35)) + c.puff * 4;
        const base = 27 - lift - p * 5, pts = [];
        for (let j = 0; j <= 7; j++) {
          const h = j / 7, yy = base - h * len;
          pts.push([w.x + Math.sin(h * 4.2 - t * 1.9 + w.seed) * (0.5 + h * 2.4) + Math.sin(t * .7 + w.seed) * h * 1.2 + c.gx * h * -.8, yy]);
        }
        w.p.setAttribute('d', smooth(pts));
        w.p.setAttribute('stroke-width', (2.6 - p * 1.2 + c.puff * .6).toFixed(2));
        w.p.setAttribute('opacity', (Math.sin(p * Math.PI) ** 1.4 * (.55 + c.puff * .3)).toFixed(3));
      }
      // hearts float up after a tap
      c.beats = c.beats.filter(b => {
        const a = (t - b.t0) / 1.3;
        if (a > 1) { b.h.remove(); return false; }
        if (a < 0) return true;
        b.h.setAttribute('transform', `translate(${b.x + b.drift * ease(a) + Math.sin(a * 6) * .6} ${30 - 18 * ease(a)}) scale(${.6 + .5 * Math.sin(Math.min(1, a * 3) * Math.PI / 2)})`);
        b.h.setAttribute('opacity', (a < .15 ? a / .15 : 1 - ((a - .15) / .85) ** 2).toFixed(3));
        return true;
      });
    }
    go();
  }
})();

// "?" popups: close with the X, Esc, or a tap outside
document.addEventListener('click', e => {
  const x = e.target.closest('.qclose');
  if (x) { e.preventDefault(); x.closest('details').open = false; return; }
  for (const d of document.querySelectorAll('details.qhelp[open]')) if (!d.contains(e.target)) d.open = false;
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') for (const d of document.querySelectorAll('details.qhelp[open]')) d.open = false; });
// frente D: payment page reloads itself when the gateway webhook changes the charge status.
(() => {
  const box = document.querySelector('[data-wait-src]');
  if (!box) return;
  const tick = async () => {
    try {
      const r = await fetch(box.dataset.waitSrc, {cache: 'no-store'});
      if (r.ok && (await r.json()).status !== box.dataset.waitFor) return location.reload();
    } catch {}
    setTimeout(tick, 4000);
  };
  setTimeout(tick, 4000);
})();
