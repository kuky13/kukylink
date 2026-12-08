// Draws the image sent with WhatsApp codes (PNG): the Kukylink Pix "coffee" ask with its QR.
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

// Image sent with the code message: only the "pay the team a coffee" Pix ask with its QR (the code itself goes in the text).
export function codeCard({pix}) {
  const W = 1080, H = 820;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8a33"/><stop offset="1" stop-color="${C.accent}"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="${C.bg}"/>
<rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="36" fill="${C.card}" stroke="${C.line}" stroke-width="2"/>
<rect x="96" y="96" width="72" height="8" rx="4" fill="url(#g)"/>
<text x="96" y="168" font-family="DejaVu Sans" font-weight="bold" font-size="44" fill="${C.text}">kuky<tspan fill="${C.accent}">link</tspan></text>
<rect x="96" y="216" width="${W - 192}" height="508" rx="28" fill="${C.warm}" stroke="${C.warmLine}" stroke-width="2"/>
<text x="136" y="290" font-family="DejaVu Sans" font-weight="bold" font-size="38" fill="${C.text}">Que tal agradecer a equipe</text>
<text x="136" y="338" font-family="DejaVu Sans" font-weight="bold" font-size="38" fill="${C.text}">com um cafezinho?</text>
${qrRects(pix.code, 136, 384, 300)}
<text x="476" y="426" font-family="DejaVu Sans" font-size="27" fill="${C.muted}">O Kukylink é grátis. Um Pix</text>
<text x="476" y="464" font-family="DejaVu Sans" font-size="27" fill="${C.muted}">de qualquer valor ajuda, até</text>
<text x="476" y="502" font-family="DejaVu Sans" font-size="27" fill="${C.muted}">1 real pro pãozinho de amanhã.</text>
<text x="476" y="574" font-family="DejaVu Sans" font-size="24" fill="${C.muted}">Chave Pix</text>
<text x="476" y="612" font-family="DejaVu Sans" font-weight="bold" font-size="28" fill="${C.text}">${esc(pix.key)}</text>
<text x="476" y="654" font-family="DejaVu Sans" font-size="24" fill="${C.muted}">${esc(pix.name)}</text>
</svg>`;
  return new Resvg(svg, {font: {loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans'}, fitTo: {mode: 'width', value: W}}).render().asPng();
}
