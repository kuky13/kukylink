// Draws the verification-code card sent on WhatsApp (PNG): the code on top, and a Pix "coffee" ask with QR below.
import {Resvg} from '@resvg/resvg-js';
import QRCode from 'qrcode';

const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const C = {bg: '#121015', card: '#1b1820', inner: '#24202a', line: '#36303d', text: '#f5ead8', muted: '#a79fae', accent: '#ff6a00', warm: '#221a14', warmLine: '#5a3417'};

// QR as SVG rectangles, so it can be placed inside the card.
function qrRects(text, x, y, size) {
  const q = QRCode.create(text, {errorCorrectionLevel: 'M'}), n = q.modules.size, m = 2, cell = size / (n + m * 2);
  let out = `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="16" fill="#ffffff"/>`;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
    if (q.modules.get(r, c)) out += `<rect x="${(x + (c + m) * cell).toFixed(2)}" y="${(y + (r + m) * cell).toFixed(2)}" width="${(cell + 0.4).toFixed(2)}" height="${(cell + 0.4).toFixed(2)}" fill="#000"/>`;
  return out;
}

export function codeCard({code, purpose, ttlMin = 10, pix}) {
  const W = 1080, H = pix ? 1240 : 720, digits = String(code).split('');
  const boxW = 112, gap = 18, rowW = digits.length * boxW + (digits.length - 1) * gap, x0 = (W - rowW) / 2;
  const boxes = digits.map((d, i) => {
    const x = x0 + i * (boxW + gap);
    return `<rect x="${x}" y="300" width="${boxW}" height="140" rx="20" fill="${C.inner}" stroke="${C.line}" stroke-width="2"/>
<text x="${x + boxW / 2}" y="395" text-anchor="middle" font-family="DejaVu Sans Mono" font-weight="bold" font-size="78" fill="${C.accent}">${esc(d)}</text>`;
  }).join('');
  const cafe = pix ? `<rect x="96" y="640" width="${W - 192}" height="500" rx="28" fill="${C.warm}" stroke="${C.warmLine}" stroke-width="2"/>
<text x="136" y="712" font-family="DejaVu Sans" font-weight="bold" font-size="36" fill="${C.text}">☕ Que tal agradecer a equipe</text>
<text x="136" y="758" font-family="DejaVu Sans" font-weight="bold" font-size="36" fill="${C.text}">com um cafezinho?</text>
${qrRects(pix.code, 136, 800, 300)}
<text x="476" y="842" font-family="DejaVu Sans" font-size="27" fill="${C.muted}">O Kukylink é grátis. Um Pix</text>
<text x="476" y="880" font-family="DejaVu Sans" font-size="27" fill="${C.muted}">de qualquer valor ajuda, até</text>
<text x="476" y="918" font-family="DejaVu Sans" font-size="27" fill="${C.muted}">1 real pro pãozinho de amanhã.</text>
<text x="476" y="990" font-family="DejaVu Sans" font-size="24" fill="${C.muted}">Chave Pix</text>
<text x="476" y="1028" font-family="DejaVu Sans" font-weight="bold" font-size="28" fill="${C.text}">${esc(pix.key)}</text>
<text x="476" y="1070" font-family="DejaVu Sans" font-size="24" fill="${C.muted}">${esc(pix.name)}</text>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8a33"/><stop offset="1" stop-color="${C.accent}"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="${C.bg}"/>
<rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="36" fill="${C.card}" stroke="${C.line}" stroke-width="2"/>
<rect x="96" y="96" width="72" height="8" rx="4" fill="url(#g)"/>
<text x="96" y="168" font-family="DejaVu Sans" font-weight="bold" font-size="44" fill="${C.text}">kuky<tspan fill="${C.accent}">link</tspan></text>
<text x="${W - 96}" y="166" text-anchor="end" font-family="DejaVu Sans" font-size="26" fill="${C.muted}">Código de verificação</text>
<text x="${W / 2}" y="252" text-anchor="middle" font-family="DejaVu Sans" font-size="32" fill="${C.text}">${esc(purpose)}</text>
${boxes}
<text x="${W / 2}" y="512" text-anchor="middle" font-family="DejaVu Sans" font-size="28" fill="${C.muted}">Válido por ${ttlMin} minutos · uso único</text>
<text x="${W / 2}" y="566" text-anchor="middle" font-family="DejaVu Sans" font-size="24" fill="${C.muted}">Não compartilhe. A equipe Kukylink nunca pede este código.</text>
${cafe}
</svg>`;
  return new Resvg(svg, {font: {loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans'}, fitTo: {mode: 'width', value: W}}).render().asPng();
}
