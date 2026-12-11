document.addEventListener('click', e => {
  const b = e.target.closest('[data-copy]');
  if (b) {
    navigator.clipboard.writeText(b.dataset.copy).then(() => {
      if (b.classList.contains('askchip')) { b.classList.add('copied'); setTimeout(() => b.classList.remove('copied'), 1400); return; }
      const t = b.textContent; b.textContent = 'copiado!'; setTimeout(() => b.textContent = t, 1400);
    });
    return;
  }
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    const box = tab.closest('[data-tabs]');
    box.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === tab));
    box.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('on', p.dataset.panel === tab.dataset.tab));
  }
});
document.addEventListener('submit', e => {
  const msg = e.target.dataset.confirm;
  if (msg && !confirm(msg)) e.preventDefault();
});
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
  const render = list => {
    box.hidden = !list.length;
    document.title = list.length ? `(${list.length}) Aprovar pedido · Kukylink` : baseTitle;
    box.innerHTML = list.map(a => a.kind === 'admin' ? `<div class="approval admin"><b>⚠ A IA pediu o MODO ADMIN em "${esc(a.device)}"</b>
      <p>Por 30 minutos ela poderá mexer no computador inteiro (fora da pasta compartilhada) e rodar comandos sem pedir de novo.</p>
      ${a.reason ? `<p class="muted">Motivo: ${esc(a.reason)}</p>` : ''}
      <div class="actions"><button class="btn sm" data-decide="${esc(a.id)}" data-v="aprovar">Liberar por 30 min</button>
      <button class="btn sm ghost" data-decide="${esc(a.id)}" data-v="recusar">Recusar</button></div></div>` : `<div class="approval"><b>⚠ A IA quer executar um comando em "${esc(a.device)}"</b>
      <span class="muted"> · pasta: ${esc(a.cwd)}</span><pre>${esc(a.command)}</pre>
      <div class="actions"><button class="btn sm" data-decide="${esc(a.id)}" data-v="aprovar">Aprovar uma vez</button>
      <button class="btn sm ghost" data-decide="${esc(a.id)}" data-v="recusar">Recusar</button></div></div>`).join('');
  };
  const load = async () => { try { const r = await fetch('/painel/aprovacoes.json', {cache: 'no-store'}); if (r.ok) render(await r.json()); } catch {} };
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-decide]'); if (!b) return;
    b.closest('.approval').querySelectorAll('button').forEach(x => x.disabled = true);
    await fetch('/painel/aprovacoes/' + encodeURIComponent(b.dataset.decide), {method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({_csrf: box.dataset.csrf, decisao: b.dataset.v})});
    load();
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
  });
})();

// Header: highlight the page the visitor is on.
document.querySelectorAll('.pillnav a').forEach(a => {
  const p = new URL(a.href).pathname;
  if (p !== '/' && (location.pathname === p || (p !== '/painel' && location.pathname.startsWith(p + '/')))) a.classList.add('on');
});
