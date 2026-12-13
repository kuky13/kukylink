// CLI: node admin.mjs <command>
//   create-admin EMAIL NAME        creates an admin and prints a generated password
//   set-password EMAIL             prints a new generated password
//   invite [USES] [NOTE]           prints an invite link
//   migrate-v1 PATH                imports v1 account token + devices into the first admin
//   create-demo EMAIL NAME DEVICE  creates a regular user plus a paired device; prints password and device token
//   list
//   backups                        lists the daily encrypted backups (kept 30 days)
//   backup-now                     makes today's backup now
//   restore-backup YYYY-MM-DD OUT  decrypts that day's backup into OUT (a plain SQLite file; stop the server before swapping it in)
//   mercadopago                    asks (without echo) for the Mercado Pago Access Token and the webhook's secret signature, asks
//                                  whether this is 'teste' or 'producao', checks the token (GET /users/me), saves the three in files
//                                  with mode 600 and prints what to set in the Mercado Pago panel (the mode is never guessed from the token)
//   mercadopago status             says whether token, secret and mode exist and whether the gateway is on (never prints token or secret)
//   mercadopago off | on           turns the gateway off (manual Pix comes back) or on again, keeping the files
//   empresa CNPJ EMAIL WHATSAPP    company details shown in the site footer (empresa limpar removes them)
import {DatabaseSync} from 'node:sqlite';
import {db, secret, now, randomUUID, hashPassword, hash} from './src/db.mjs';
import {randomInt} from 'node:crypto';

const [cmd, a, b, c] = process.argv.slice(2);
const BASE = process.env.KUKYLINK_BASE_URL || process.env.DRIPPY_BASE_URL || 'https://mcp.kuky.solutions';
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code = () => { let s = ''; for (let i = 0; i < 8; i++) s += ALPH[randomInt(ALPH.length)]; return s.slice(0, 4) + '-' + s.slice(4); };

if (cmd === 'create-admin' && a && b) {
  const pw = secret(12);
  db.prepare('INSERT INTO users(id,email,name,pass,is_admin,disabled,created_at,adult_at,terms_at) VALUES(?,?,?,?,1,0,?,?,?)').run(randomUUID(), a.toLowerCase(), b, hashPassword(pw), now(), now(), now());
  console.log(JSON.stringify({email: a.toLowerCase(), password: pw}));
} else if (cmd === 'set-password' && a) {
  const pw = secret(12);
  const r = db.prepare('UPDATE users SET pass=? WHERE email=?').run(hashPassword(pw), a.toLowerCase());
  console.log(r.changes ? JSON.stringify({email: a, password: pw}) : 'usuário não encontrado');
} else if (cmd === 'invite') {
  const c = code();
  db.prepare('INSERT INTO invites VALUES(?,NULL,?,?,?,?)').run(c, b || null, Math.max(parseInt(a) || 1, 1), now(), now() + 30 * 864e5);
  console.log(`${BASE}/criar-conta?convite=${c}`);
} else if (cmd === 'migrate-v1' && a) {
  const old = new DatabaseSync(a, {readOnly: true});
  const admin = db.prepare('SELECT id FROM users WHERE is_admin=1 ORDER BY created_at LIMIT 1').get();
  if (!admin) throw new Error('crie o admin primeiro');
  let t = 0, d = 0;
  for (const acc of old.prepare('SELECT id, name, token FROM accounts').all()) {
    if (!db.prepare('SELECT 1 FROM api_tokens WHERE token=?').get(acc.token)) {
      db.prepare('INSERT INTO api_tokens(id,user_id,name,token,created_at) VALUES(?,?,?,?,?)').run(randomUUID(), admin.id, `Token v1 (${acc.name}) · Codex`, acc.token, now()); t++;
    }
    for (const dev of old.prepare('SELECT id, name, token FROM devices WHERE owner=?').all(acc.id)) {
      if (!db.prepare('SELECT 1 FROM devices WHERE id=? OR token=?').get(dev.id, dev.token)) {
        db.prepare('INSERT INTO devices(id,user_id,name,os,token,created_at,legacy) VALUES(?,?,?,?,?,?,1)').run(dev.id, admin.id, dev.name, 'Linux (VPS)', dev.token, now()); d++;
      }
    }
  }
  console.log(JSON.stringify({tokens: t, devices: d}));
} else if (cmd === 'create-demo' && a && b && c) {
  // Reviewer/demo account: no invite, no email step, already has one computer.
  const pw = secret(12), uid = randomUUID(), token = secret(), did = randomUUID();
  db.prepare('INSERT INTO users(id,email,name,pass,is_admin,disabled,created_at) VALUES(?,?,?,?,0,0,?)').run(uid, a.toLowerCase(), b, hashPassword(pw), now());
  db.prepare('INSERT INTO devices(id,user_id,name,os,token,created_at) VALUES(?,?,?,?,?,?)').run(did, uid, c, 'Linux (demo)', hash(token), now());
  console.log(JSON.stringify({email: a.toLowerCase(), password: pw, device: c, device_token: token}));
} else if (cmd === 'backups') {
  const B = await import('./src/backup.mjs'); console.log(B.listBackups().join('\n') || 'nenhuma cópia', '\npasta:', B.DIR);
} else if (cmd === 'backup-now') {
  const B = await import('./src/backup.mjs'); console.log(B.backupNow() || 'a cópia de hoje já existe'); B.prune();
} else if (cmd === 'restore-backup' && a && b) {
  const B = await import('./src/backup.mjs'); B.decryptTo(a, b); console.log('cópia de', a, 'restaurada em', b);
} else if (cmd === 'mercadopago') {
  const G = await import('./src/gateway-mercadopago.mjs');
  const fs = await import('node:fs');
  const put = (f, v) => { fs.writeFileSync(f + '.tmp', v + '\n', {mode: 0o600}); fs.chmodSync(f + '.tmp', 0o600); fs.renameSync(f + '.tmp', f); };
  const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
  if (a === 'status') {
    console.log(JSON.stringify({token: fs.existsSync(G.TOKEN_FILE), segredo_webhook: fs.existsSync(G.SECRET_FILE), modo: fs.existsSync(G.MODE_FILE) ? G.mode() : null, ligado: G.enabled()}));
  } else if (a === 'off') {
    put(G.OFF_FILE, 'desligado'); console.log('Mercado Pago desligado: o site volta para o Pix manual. Os avisos continuam sendo aceitos. Para religar: node admin.mjs mercadopago on');
  } else if (a === 'on') {
    fs.rmSync(G.OFF_FILE, {force: true}); console.log(G.enabled() ? 'Mercado Pago ligado.' : 'Sem token: rode node admin.mjs mercadopago');
  } else {
    let tok, sec, modo;
    if (process.stdin.isTTY) {
      const readline = await import('node:readline');
      const ask = (label, hidden) => new Promise(res => {
        const rl = readline.createInterface({input: process.stdin, output: process.stdout, terminal: true});
        let muted = false;
        rl._writeToOutput = x => { if (!muted) rl.output.write(x); };
        rl.question(label, v => { rl.close(); if (hidden) process.stdout.write('\n'); res(v.trim()); });
        muted = !!hidden;
      });
      tok = await ask('Access Token do Mercado Pago (não aparece ao digitar): ', true);
      sec = await ask('Assinatura secreta do webhook (não aparece ao digitar): ', true);
      modo = await ask("As credenciais são de 'teste' ou 'producao'? ", false);
    } else [tok, sec, modo] = fs.readFileSync(0, 'utf8').split('\n').map(x => x.trim()); // piped (tests)
    modo = String(modo || '').toLowerCase().replace('produção', 'producao');
    if (!tok || /\s/.test(tok)) { console.error('token vazio ou inválido'); process.exit(1); }
    if (!sec || /\s/.test(sec)) { console.error('assinatura secreta vazia ou inválida'); process.exit(1); }
    if (!['teste', 'producao'].includes(modo)) { console.error("modo deve ser 'teste' ou 'producao'"); process.exit(1); }
    let me;
    try { me = await G.api('GET', '/users/me', undefined, {tok}); }
    catch (e) { console.error(e.status === 401 ? 'O Mercado Pago recusou esse token.' : 'Não consegui falar com o Mercado Pago: ' + e.message); process.exit(1); }
    // While the webhook's secret is swapped in the panel, the old one keeps working (the site accepts any line of the file).
    put(G.SECRET_FILE, [sec, ...read(G.SECRET_FILE).split('\n').filter(l => l && l !== sec)].slice(0, 3).join('\n'));
    put(G.MODE_FILE, modo);
    put(G.TOKEN_FILE, tok);
    fs.rmSync(G.OFF_FILE, {force: true});
    console.log(`Pronto: Mercado Pago (${modo === 'teste' ? 'modo teste' : 'produção'}) ligado${me?.nickname ? ' para a conta ' + me.nickname : ''}. Arquivos com permissão 600 em ${G.DIR}`);
    console.log(`\nNo painel do Mercado Pago (Suas integrações, sua aplicação, Webhooks):
  1. URL de notificação: ${BASE}/pagamentos/webhook
  2. Tópicos: payment, subscription_preapproval, subscription_authorized_payment
  3. Copie a "assinatura secreta" mostrada ali (é a que você acabou de informar aqui; se gerar outra, rode este comando de novo).
  4. Para assinaturas, a conta precisa estar com a verificação de dados pessoais aprovada.`);
  }
} else if (cmd === 'empresa' && a) {
  const T = await import('./src/traffic.mjs');
  if (a === 'limpar') { for (const k of ['company_cnpj', 'company_email', 'company_whatsapp']) db.prepare('DELETE FROM settings WHERE key=?').run(k); console.log('dados da empresa removidos do rodapé'); }
  else {
    const cnpj = a.replace(/\D/g, ''), email = String(b || '').trim().toLowerCase();
    let wa = String(c || '').replace(/\D/g, '');
    if (wa.length === 10 || wa.length === 11) wa = '55' + wa;
    const okCnpj = d => {
      if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
      const dv = n => { let s = 0, w = n - 7; for (let i = 0; i < n; i++) { s += Number(d[i]) * w--; if (w < 2) w = 9; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
      return dv(12) === Number(d[12]) && dv(13) === Number(d[13]);
    };
    if (!okCnpj(cnpj)) { console.error('CNPJ inválido'); process.exit(1); }
    if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email)) { console.error('e-mail inválido'); process.exit(1); }
    if (!/^\d{12,13}$/.test(wa)) { console.error('WhatsApp inválido (use DDD + número, ex.: 11912345678)'); process.exit(1); }
    T.setSetting('company_cnpj', cnpj); T.setSetting('company_email', email); T.setSetting('company_whatsapp', wa);
    console.log('rodapé atualizado:', JSON.stringify({cnpj, email, whatsapp: wa}));
  }
} else if (cmd === 'list') {
  console.log(JSON.stringify({
    users: db.prepare('SELECT email, name, is_admin, disabled FROM users').all(),
    devices: db.prepare('SELECT d.name, u.email, d.legacy FROM devices d JOIN users u ON u.id=d.user_id').all()
  }, null, 2));
} else {
  console.error('uso: create-admin EMAIL NOME | set-password EMAIL | invite [USOS] [NOTA] | migrate-v1 CAMINHO | list | mercadopago [status|off|on] | empresa CNPJ EMAIL WHATSAPP');
  process.exitCode = 1;
}
