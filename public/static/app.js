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
  const msg = e.target.dataset.confirm;
  if (msg && !confirm(msg)) { e.preventDefault(); return; }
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
function copyText(text, el) {
  navigator.clipboard.writeText(text).then(() => {
    el.classList.add('copied'); setTimeout(() => el.classList.remove('copied'), 1400);
    toast(el.classList.contains('askchip') ? 'Pedido copiado. Cole na sua IA.' : 'Copiado');
  }, () => toast('Não deu para copiar. Selecione o texto e copie.'));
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
document.querySelectorAll('.pillnav').forEach(n => {
  const f = () => n.classList.toggle('more', n.scrollWidth - n.clientWidth - n.scrollLeft > 4);
  f(); n.addEventListener('scroll', f, {passive: true}); addEventListener('resize', f);
  n.querySelector('a.on')?.scrollIntoView({block: 'nearest', inline: 'center'});
});

// "Exibir mais" on long lists (recent activity shows 5 rows at first).
document.querySelectorAll('[data-showmore]').forEach(b => {
  const t = document.getElementById(b.dataset.showmore), more = b.textContent;
  b.addEventListener('click', () => { const open = t.classList.toggle('open'); b.textContent = open ? b.dataset.less : more; });
});

// Guide index: open on wide screens, folded on phones so the content comes first.
document.querySelectorAll('[data-open-wide]').forEach(d => { if (matchMedia('(min-width: 861px)').matches) d.open = true; });
