// Donation details and the static Pix "copia e cola" code (BR Code, EMV format), no fixed amount.
// No dependencies: also imported by the WhatsApp service.
export const PIX = {key: 'kuky.editor@gmail.com', name: 'André Ribeiro Lima', cnpj: '64.797.431/0001-03'};

const f = (id, v) => id + String(v.length).padStart(2, '0') + v;
const ascii = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 .@-]/g, '').toUpperCase();
function crc16(s) {
  let c = 0xffff;
  for (const b of Buffer.from(s, 'utf8')) {
    c ^= b << 8;
    for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c.toString(16).toUpperCase().padStart(4, '0');
}
// amount (in centavos) fixes the value the bank app shows; txid lets the payment be matched to an order in the statement.
export function pixCode({key = PIX.key, name = PIX.name, city = 'BRASIL', txid = 'CAFEZINHO', amount} = {}) {
  const body = f('00', '01') + f('26', f('00', 'br.gov.bcb.pix') + f('01', key)) + f('52', '0000') + f('53', '986') + (amount ? f('54', (amount / 100).toFixed(2)) : '') + f('58', 'BR')
    + f('59', ascii(name).slice(0, 25)) + f('60', ascii(city).slice(0, 15)) + f('62', f('05', txid)) + '6304';
  return body + crc16(body);
}
export const PIX_CODE = pixCode();
