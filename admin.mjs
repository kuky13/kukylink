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
//   abacatepay                     asks (without echo) for the AbacatePay API key, checks it, creates the webhook (with a new secret)
//                                  and the 3 subscription products, and saves key, secret and products in files with mode 600
//   abacatepay status              says whether the key exists, the environment and the webhook id (never the key or the secret)
//   abacatepay off | on            turns the gateway off (manual Pix comes back) or on again, keeping the files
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
} else if (cmd === 'abacatepay') {
  const G = await import('./src/gateway-abacatepay.mjs');
  const fs = await import('node:fs');
  const put = (f, v) => { fs.writeFileSync(f + '.tmp', v + '\n', {mode: 0o600}); fs.chmodSync(f + '.tmp', 0o600); fs.renameSync(f + '.tmp', f); };
  const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
  if (a === 'status') {
    const pr = G.products();
    console.log(JSON.stringify({chave: fs.existsSync(G.KEY_FILE), segredo_webhook: fs.existsSync(G.SECRET_FILE), ambiente: fs.existsSync(G.KEY_FILE) ? G.mode() : null,
      ligado: G.enabled(), webhook: pr.webhook || null, produtos: Object.keys(pr.products || {})}));
  } else if (a === 'off') {
    put(G.OFF_FILE, 'desligado'); console.log('AbacatePay desligada: o site volta para o Pix manual. Os webhooks continuam sendo aceitos. Para religar: node admin.mjs abacatepay on');
  } else if (a === 'on') {
    fs.rmSync(G.OFF_FILE, {force: true}); console.log(G.enabled() ? 'AbacatePay ligada.' : 'Sem chave: rode node admin.mjs abacatepay');
  } else {
    let key;
    if (process.stdin.isTTY) {
      const readline = await import('node:readline');
      key = await new Promise(res => { // hidden input: nothing typed is echoed
        const rl = readline.createInterface({input: process.stdin, output: process.stdout, terminal: true});
        let muted = false;
        rl._writeToOutput = s => { if (!muted) rl.output.write(s); };
        rl.question('Chave da API da AbacatePay (não aparece ao digitar): ', v => { rl.close(); process.stdout.write('\n'); res(v.trim()); });
        muted = true;
      });
    } else key = (fs.readFileSync(0, 'utf8').split('\n')[0] || '').trim(); // piped (tests)
    if (!key || /\s/.test(key)) { console.error('chave vazia ou inválida'); process.exit(1); }
    if (!/^abc_(dev|prod)_/.test(key)) console.error('aviso: a chave da AbacatePay costuma começar com abc_dev_ (Modo Teste) ou abc_prod_ (produção)');
    const env = G.modeOf(key);
    let hooks;
    try { hooks = await G.api('GET', '/webhooks/list', null, key); }
    catch (e) { console.error(e.status === 401 ? 'A AbacatePay recusou essa chave.' : 'Não consegui falar com a AbacatePay: ' + e.message); process.exit(1); }
    const { randomBytes } = await import('node:crypto');
    const secret = randomBytes(32).toString('base64url');
    const path = '/pagamentos/webhook';
    // While the webhooks are swapped, the old secret keeps working (the site accepts any line of the secret file).
    put(G.SECRET_FILE, [secret, ...read(G.SECRET_FILE).split('\n').filter(Boolean)].slice(0, 3).join('\n'));
    const wh = await G.api('POST', '/webhooks/create', {name: 'Kukylink', endpoint: `${BASE}${path}?webhookSecret=${secret}`, secret, events: G.EVENTS}, key);
    for (const w of hooks || []) if (w.id !== wh.id && String(w.endpoint || '').startsWith(BASE + path)) {
      await G.api('POST', '/webhooks/delete', {id: w.id}, key).catch(e => console.error('aviso: não consegui apagar o webhook antigo', w.id, e.message));
    }
    put(G.SECRET_FILE, secret);
    // The 3 subscription products (externalId kukylink-<plan>); an existing one is reused.
    const P = await import('./src/plans.mjs');
    const products = {};
    let list = null;
    for (const plan of ['mensal', 'semestral', 'anual']) {
      const p = P.PLANS[plan], ext = 'kukylink-' + plan;
      try {
        products[plan] = (await G.api('POST', '/products/create', {externalId: ext, name: 'Kukylink Pro ' + p.name, price: p.price, currency: 'BRL', cycle: G.cycle(plan)}, key)).id;
      } catch (e) {
        if (!/already exists/i.test(e.message)) throw e;
        list ??= await G.api('GET', '/products/list', null, key);
        const found = (list || []).find(x => x.externalId === ext);
        if (!found) throw e;
        if (found.price !== p.price || found.cycle !== G.cycle(plan)) console.error(`aviso: o produto ${ext} na AbacatePay tem preço ${found.price} e ciclo ${found.cycle}; o plano aqui é ${p.price} ${G.cycle(plan)}`);
        products[plan] = found.id;
      }
    }
    put(G.PRODUCTS_FILE, JSON.stringify({products, webhook: wh.id}));
    put(G.KEY_FILE, key);
    fs.rmSync(G.OFF_FILE, {force: true});
    console.log(`Pronto: AbacatePay (${env === 'teste' ? 'Modo Teste' : 'produção'}) ligada. Webhook ${wh.id}, produtos ${Object.values(products).join(', ')}. Arquivos com permissão 600 em ${G.DIR}`);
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
  console.error('uso: create-admin EMAIL NOME | set-password EMAIL | invite [USOS] [NOTA] | migrate-v1 CAMINHO | list | abacatepay [status|off|on] | empresa CNPJ EMAIL WHATSAPP');
  process.exitCode = 1;
}
