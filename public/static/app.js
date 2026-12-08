document.addEventListener('click', e => {
  const b = e.target.closest('[data-copy]');
  if (b) { navigator.clipboard.writeText(b.dataset.copy).then(() => { const t = b.textContent; b.textContent = 'copiado!'; setTimeout(() => b.textContent = t, 1400); }); return; }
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
