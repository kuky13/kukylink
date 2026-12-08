// Draws the verification-code card sent on WhatsApp (PNG), in the Kukylink palette.
import {Resvg} from '@resvg/resvg-js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const C = {bg: '#121015', card: '#1b1820', inner: '#24202a', line: '#36303d', text: '#f5ead8', muted: '#a79fae', accent: '#ff6a00'};

export function codeCard({code, purpose, ttlMin = 10}) {
  const W = 1080, H = 720, digits = String(code).split('');
  const boxW = 112, gap = 18, rowW = digits.length * boxW + (digits.length - 1) * gap, x0 = (W - rowW) / 2;
  const boxes = digits.map((d, i) => {
    const x = x0 + i * (boxW + gap);
    return `<rect x="${x}" y="300" width="${boxW}" height="140" rx="20" fill="${C.inner}" stroke="${C.line}" stroke-width="2"/>
<text x="${x + boxW / 2}" y="395" text-anchor="middle" font-family="DejaVu Sans Mono" font-weight="bold" font-size="78" fill="${C.accent}">${esc(d)}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8a33"/><stop offset="1" stop-color="${C.accent}"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="${C.bg}"/>
<rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="36" fill="${C.card}" stroke="${C.line}" stroke-width="2"/>
<rect x="96" y="96" width="72" height="8" rx="4" fill="url(#g)"/>
<text x="96" y="168" font-family="DejaVu Sans" font-weight="bold" font-size="44" fill="${C.text}">kuky<tspan fill="${C.accent}">link</tspan></text>
<text x="${W - 96}" y="166" text-anchor="end" font-family="DejaVu Sans" font-size="26" fill="${C.muted}">Código de verificação</text>
<text x="${W / 2}" y="252" text-anchor="middle" font-family="DejaVu Sans" font-size="32" fill="${C.text}">${esc(purpose)}</text>
${boxes}
<text x="${W / 2}" y="530" text-anchor="middle" font-family="DejaVu Sans" font-size="28" fill="${C.muted}">Válido por ${ttlMin} minutos · uso único</text>
<line x1="96" y1="584" x2="${W - 96}" y2="584" stroke="${C.line}" stroke-width="2"/>
<text x="${W / 2}" y="632" text-anchor="middle" font-family="DejaVu Sans" font-size="24" fill="${C.muted}">Não compartilhe. A equipe Kukylink nunca pede este código.</text>
</svg>`;
  return new Resvg(svg, {font: {loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans'}, fitTo: {mode: 'width', value: W}}).render().asPng();
}
