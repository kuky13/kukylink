// Phase 5: see and control a device's screen from the dashboard (also from the phone). Screenshots are fetched one at
// a time while the tab is visible; taps on the image become "click X Y" in the image's own pixels.
(() => {
  const box = document.getElementById('tela');
  if (!box) return;
  const id = box.dataset.id, csrf = box.dataset.csrf, android = box.dataset.android === '1';
  const $ = s => box.querySelector(s), $$ = s => [...box.querySelectorAll(s)];
  const img = $('[data-tela-img]'), status = $('[data-tela-status]');
  let mode = box.dataset.ativo || '', running = false, frame = null, busy = false;
  const post = async (path, body = {}) => {
    const r = await fetch(`/painel/tela/${encodeURIComponent(id)}/${path}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...body, _csrf: csrf})});
    return r.ok ? r.json() : {ok: false, error: r.status === 403 ? 'Sessão expirada: recarregue a página.' : 'Falha de rede.'};
  };
  const show = () => {
    $('.tela-start') && ($('.tela-start').hidden = !!mode);
    $('.tela-live') && ($('.tela-live').hidden = !mode);
    $$('[data-tela-ctl]').forEach(e => e.hidden = mode !== 'controlar');
    const m = $('[data-tela-modo]'); if (m) m.textContent = mode === 'controlar' ? 'controlando' : 'vendo';
  };
  const loop = async () => {
    if (running) return;
    running = true;
    while (mode) {
      if (document.hidden) { await new Promise(r => setTimeout(r, 800)); continue; }
      const r = await post('quadro');
      if (!r.ok) {
        status.textContent = r.error || 'Sem imagem.';
        if (/Não há sessão|desligado|pausado|offline|parou/.test(r.error || '')) { mode = ''; show(); break; }
        await new Promise(res => setTimeout(res, 1500)); continue;
      }
      frame = r.info || {};
      img.src = `data:${r.mime || 'image/jpeg'};base64,${r.jpeg}`;
      status.textContent = r.sess ? `até ${new Date(r.sess.until).toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit'})}` : '';
      await new Promise(res => setTimeout(res, busy ? 200 : 600));
    }
    running = false;
  };
  const act = async lines => {
    if (mode !== 'controlar' || busy) return;
    busy = true; status.textContent = 'Enviando…';
    const r = await post('agir', {linhas: lines});
    busy = false;
    status.textContent = r.ok ? 'Feito' : (r.error || r.output || 'Não deu certo');
    if (!r.ok && /senha/.test(r.output || '')) alertBox(r.output);
  };
  const alertBox = t => { status.textContent = t; };
  box.addEventListener('click', async e => {
    const start = e.target.closest('[data-tela-iniciar]');
    if (start) {
      start.disabled = true;
      const r = await post('iniciar', {modo: start.dataset.telaIniciar});
      start.disabled = false;
      if (!r.ok) { const p = document.createElement('p'); p.className = 'muted'; p.textContent = r.error; $('.tela-start').append(p); return; }
      mode = start.dataset.telaIniciar; show(); loop(); return;
    }
    if (e.target.closest('[data-tela-parar]')) { await post('parar'); mode = ''; show(); status.textContent = 'Parado.'; return; }
    const k = e.target.closest('[data-key]');
    if (k) {
      const map = android ? {back: 'press back', home: 'press home', recents: 'press recents', enter: 'press enter'}
        : {back: 'press alt+left', home: 'press win+d', recents: 'press alt+tab', enter: 'press enter'};
      return act([map[k.dataset.key]]);
    }
    const s = e.target.closest('[data-scroll]');
    if (s && img.naturalWidth) {
      const x = Math.round(img.naturalWidth / 2), y = Math.round(img.naturalHeight / 2), d = Number(s.dataset.scroll);
      return act([android ? `scroll ${x} ${y} 0 ${Math.round(d * img.naturalHeight / 3)}` : `scroll ${x} ${y} 0 ${d * 5}`]);
    }
  });
  // tap = click, hold = long press (Android) or right click (PC)
  let downAt = 0;
  const point = e => {
    const r = img.getBoundingClientRect();
    return [Math.round((e.clientX - r.left) * img.naturalWidth / r.width), Math.round((e.clientY - r.top) * img.naturalHeight / r.height)];
  };
  img?.addEventListener('pointerdown', e => { downAt = Date.now(); e.preventDefault(); });
  img?.addEventListener('pointerup', e => {
    if (!img.naturalWidth) return;
    const [x, y] = point(e), long = Date.now() - downAt > 600;
    act([long ? (android ? `long ${x} ${y}` : `click ${x} ${y} right`) : `click ${x} ${y}`]);
  });
  img?.addEventListener('contextmenu', e => e.preventDefault());
  $('[data-tela-type]')?.addEventListener('submit', e => {
    e.preventDefault();
    const input = e.target.querySelector('input'), t = input.value;
    if (!t) return;
    input.value = '';
    act([`type "${t.replace(/"/g, "'")}"`]);
  });
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition, form = $('[data-tela-type]');
  if (SR && form) {
    const mic = document.createElement('button');
    mic.type = 'button'; mic.className = 'btn sm ghost'; mic.textContent = 'Falar';
    mic.setAttribute('aria-label', 'Ditar o texto por voz');
    form.appendChild(mic);
    let rec = null;
    mic.addEventListener('click', () => {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = 'pt-BR'; rec.interimResults = false;
      mic.textContent = 'Ouvindo...';
      rec.onresult = ev => { const input = form.querySelector('input'); input.value = (input.value + ' ' + ev.results[0][0].transcript).trim(); input.focus(); };
      rec.onend = () => { rec = null; mic.textContent = 'Falar'; };
      rec.onerror = () => { rec = null; mic.textContent = 'Falar'; };
      rec.start();
    });
  }
  show();
  if (mode) loop();
})();
