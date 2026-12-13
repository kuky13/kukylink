"""Automatic billing end to end (Asaas mock): gateway off keeps the manual Pix; gateway on asks name and CPF, creates the Pix
Automático authorization, the webhook (token, idempotency, NFS-e link) turns the Pro on, overdue charges get the Drippy reminders
(max 1 a day, 3 per charge, 9h to 21h), and the yearly cafezinho goes to Free, Pro and Infinito with each person's numbers.
The server must run with KUKYLINK_TEST_CLOCK=1, KUKYLINK_ASAAS_URL=http://127.0.0.1:MOCK_PORT and
KUKYLINK_ASAAS_KEY_FILE / KUKYLINK_ASAAS_WEBHOOK_FILE / KUKYLINK_ASAAS_MODE_FILE inside KEY_DIR (files not created yet).
Usage: python3 -I test/e2e_billing.py BASE ADMIN_EMAIL ADMIN_PASSWORD DB_PATH KEY_DIR MOCK_PORT SMTP_PORT"""
import email, email.policy, json, os, re, sqlite3, subprocess, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(__file__))
from e2e_lib import check, fails, browser, req as _req, csrf_of

BASE, EMAIL, PW, DB, KD, MOCK, SMTP = sys.argv[1:8]
HERE = os.path.dirname(os.path.abspath(__file__))
BOX = os.path.join(KD, 'mail.jsonl')
procs = [subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'mock_asaas.py'), MOCK]),
         subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'smtp_sink.py'), SMTP, BOX])]
time.sleep(0.8)
req = lambda op, m, p, d=None, h=None, form=True: _req(BASE, op, m, p, d, h, form)
def db():
    c = sqlite3.connect(DB, timeout=10); return c
def q(sql, *a):
    c = db(); r = c.execute(sql, a).fetchall(); c.commit(); c.close(); return r
def state(): return json.loads(urllib.request.urlopen(f'http://127.0.0.1:{MOCK}/_state').read())
ADULT = {'nascimento': '1990-01-01', 'maior': '1', 'termos': '1'}
TOKEN = 'wh_' + 'a1b2c3d4' * 6
DAY = 86400000

adm = browser(); req(adm, 'POST', '/entrar', {'email': EMAIL, 'senha': PW})
def invite():
    s, _, p = req(adm, 'GET', '/admin'); req(adm, 'POST', '/admin/convites', {'_csrf': csrf_of(p), 'usos': '1'})
    return re.findall(r'convite=([A-Z2-9]{4}-[A-Z2-9]{4})', req(adm, 'GET', '/admin')[2])[-1]
NSIGN = [0]
def signup(name):
    b = browser(); em = f'{name}@test.local'
    NSIGN[0] += 1  # each account from its own address, so the signup rate limit (10 per IP per hour) is not hit
    req(b, 'POST', '/criar-conta', {'convite': invite(), 'nome': name.title() + ' Silva', 'email': em, 'senha': 'senhaforte123', **ADULT}, {'X-Forwarded-For': f'10.77.{NSIGN[0]}.1'})
    return b, em, q('SELECT id FROM users WHERE email=?', em)[0][0]
def hook(ev, token=TOKEN):
    return req(browser(), 'POST', '/pagamentos/webhook', ev, {'asaas-access-token': token} if token else {}, form=False)
def tick():
    s, _, b = req(browser(), 'POST', '/pagamentos/_teste/lembretes', {}, form=False); return json.loads(b) if s == 200 else {'erro': s}
def set_clock(t): q("INSERT INTO settings(key,value) VALUES('test_clock',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", str(int(t)))
def mails(to):
    out = []
    try:
        for line in open(BOX):
            j = json.loads(line)
            if to in j['to']:
                m = email.message_from_string(j['data'], policy=email.policy.default)
                out.append(m.get_body(('plain',)).get_content() if m.is_multipart() else m.get_content())
    except FileNotFoundError: pass
    return out
def outbox(to, like, want=None):
    for _ in range(20):  # notices go out asynchronously
        n = q('SELECT count(*) FROM outbox WHERE target=? AND subject LIKE ?', to, like)[0][0]
        if want is None or n >= want: return n
        time.sleep(0.25)
    return n

try:
    # SMTP sink so the reminders can be read
    s, _, p = req(adm, 'GET', '/admin/canais')
    req(adm, 'POST', '/admin/canais', {'_csrf': csrf_of(p), 'smtp_host': '127.0.0.1', 'smtp_port': SMTP, 'smtp_user': 'teste', 'smtp_pass': 'segredo', 'smtp_from': 'Kukylink <no-reply@test.local>'})

    # ---------- gateway off: manual Pix exactly as before ----------
    ana, ana_em, ana_id = signup('ana')
    s, _, p = req(ana, 'GET', '/planos')
    check('semanal custa R$ 9,90', 'R$\xa09,90' in p and '65% OFF' in p, re.findall(r'\d+% OFF', p))
    s, h, _ = req(ana, 'POST', '/planos/mensal/assinar', {'_csrf': csrf_of(p)})
    check('desligado: assinar vai para o Pix manual', s == 303 and '/planos/pedido/' in h['Location'], h.get('Location'))
    s, _, p = req(ana, 'GET', h['Location'])
    check('desligado: QR estático com o valor', '540514.90' in p and 'Já paguei' in p)
    s, _, _ = req(browser(), 'POST', '/pagamentos/webhook', {'id': 'x', 'event': 'PAYMENT_RECEIVED'}, form=False)
    check('desligado: webhook recusa', s == 401, s)

    # ---------- gateway on ----------
    for f, v in [('asaas.key', '$aact_hmlg_teste'), ('asaas.webhook', TOKEN), ('asaas.mode', 'sandbox')]:
        fd = os.open(os.path.join(KD, f), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600); os.write(fd, v.encode()); os.close(fd)
    bia, bia_em, bia_id = signup('bia')
    s, _, p = req(bia, 'GET', '/planos')
    s, h, _ = req(bia, 'POST', '/planos/mensal/assinar', {'_csrf': csrf_of(p)})
    check('ligado: assinar pede os dados da nota', s == 303 and h['Location'] == '/pagamentos/mensal/dados', h.get('Location'))
    s, _, p = req(bia, 'GET', '/pagamentos/mensal/dados')
    check('formulário explica o CPF', 'nota fiscal precisa do seu nome completo e CPF' in p and 'name="cpf"' in p, s)
    s, _, p2 = req(bia, 'POST', '/pagamentos/mensal/dados', {'_csrf': csrf_of(p), 'nome': 'Bia Silva', 'cpf': '529.982.247-24'})
    check('CPF inválido recusado', s == 400 and 'CPF não é válido' in p2 and not state()['customers'], s)
    s, _, p2 = req(bia, 'POST', '/pagamentos/mensal/dados', {'_csrf': csrf_of(p), 'nome': 'Bia Silva', 'cpf': '111.111.111-11'})
    check('CPF repetido recusado', s == 400 and 'CPF não é válido' in p2)
    s, h, _ = req(bia, 'POST', '/pagamentos/mensal/dados', {'_csrf': csrf_of(p), 'nome': 'Bia Silva', 'cpf': '529.982.247-25'})
    check('CPF válido gera a cobrança', s == 303 and h['Location'].startswith('/pagamentos/p/'), (s, h.get('Location')))
    pay_url = h['Location']; pid = pay_url.rsplit('/', 1)[1]
    st = state(); auth = list(st['authorizations'].values())
    check('Pix Automático mensal criado no Asaas', len(auth) == 1 and auth[0]['frequency'] == 'MONTHLY' and auth[0]['value'] == 14.9
          and auth[0]['immediateQrCode']['originalValue'] == 14.9 and auth[0]['paymentCreationMode'] == 'SUBSCRIPTION', auth)
    cust = list(st['customers'].values())[0]
    check('cliente com CPF só dígitos e sem avisos do Asaas', cust['cpfCnpj'] == '52998224725' and cust['notificationDisabled'] is True and cust['name'] == 'Bia Silva')
    row = q('SELECT cpf_sealed, name FROM billing_customers WHERE user_id=?', bia_id)[0]
    check('CPF guardado selado', row[0].startswith('v1:') and '52998224725' not in row[0] and row[1] == 'Bia Silva')
    s, _, p = req(bia, 'GET', pay_url)
    check('página mostra o QR do Asaas e se atualiza sozinha', 'pix-h.asaas.com' in p and 'data-wait-src="/pagamentos/estado/' + pid in p and 'autorizar o Pix Automático' in p, s)
    s, _, b = req(bia, 'GET', '/pagamentos/estado/' + pid)
    check('estado: aguardando', json.loads(b)['status'] == 'pending')
    s, _, _ = req(signup('intrusa')[0], 'GET', pay_url)
    check('outra conta não vê a cobrança', s == 404, s)
    s, _, p = req(bia, 'GET', '/painel')
    check('painel mostra o Pix esperando', 'billband pay' in p and pay_url in p)

    sub_gw = auth[0]['subscriptionId']
    s, _, _ = hook({'id': 'evt_1', 'event': 'PAYMENT_RECEIVED', 'payment': {'id': 'pay_1', 'subscription': sub_gw, 'value': 14.9, 'status': 'RECEIVED'}}, token='errado' * 8)
    check('webhook com token errado: 401', s == 401, s)
    s, _, _ = hook({'id': 'evt_1', 'event': 'PAYMENT_RECEIVED', 'payment': {'id': 'pay_1'}}, token=None)
    check('webhook sem token: 401', s == 401, s)
    s, _, _ = req(browser(), 'POST', '/pagamentos/webhook', {'id': 'big', 'event': 'X', 'pad': 'x' * 40000}, {'asaas-access-token': TOKEN}, form=False)
    check('corpo grande demais recusado', s == 413, s)
    s, _, b = hook({'id': 'evt_1', 'event': 'PAYMENT_RECEIVED', 'payment': {'id': 'pay_1', 'subscription': sub_gw, 'value': 14.9, 'status': 'RECEIVED'}})
    u = q('SELECT plan_kind, plan_until FROM users WHERE id=?', bia_id)[0]
    check('webhook pago ativa o Pro Mensal', s == 200 and json.loads(b)['status'] == 'pago' and u[0] == 'mensal' and abs(u[1] / 1000 - time.time() - 30 * 86400) < 120, (s, b, u))
    check('pedido pago aparece como pago pelo Asaas', q("SELECT count(*) FROM orders WHERE user_id=? AND status='paid' AND by='asaas'", bia_id)[0][0] == 1)
    check('assinatura ativa', q('SELECT status FROM subscriptions WHERE user_id=?', bia_id)[0][0] == 'active')
    s, _, b = hook({'id': 'evt_1', 'event': 'PAYMENT_RECEIVED', 'payment': {'id': 'pay_1', 'subscription': sub_gw}})
    s2, _, b2 = hook({'id': 'evt_2', 'event': 'PAYMENT_CONFIRMED', 'payment': {'id': 'pay_1', 'subscription': sub_gw}})
    u2 = q('SELECT plan_until FROM users WHERE id=?', bia_id)[0]
    check('evento repetido não aplica 2 vezes', json.loads(b)['status'] == 'repetido' and json.loads(b2)['status'] == 'repetido' and u2[0] == u[1], (b, b2))
    check('Pro ativado avisa a pessoa', outbox(bia_em, '%Pro ativado%', 1) == 1)
    hook({'id': 'evt_nf', 'event': 'INVOICE_AUTHORIZED', 'invoice': {'id': 'inv_1', 'payment': 'pay_1', 'status': 'AUTHORIZED', 'pdfUrl': 'https://nf.example.com/n1.pdf'}})
    s, _, p = req(bia, 'GET', pay_url)
    check('pago: página mostra a nota fiscal', 'Pix recebido' in p and 'https://nf.example.com/n1.pdf' in p)
    s, _, p = req(bia, 'GET', '/pagamentos')
    check('Meus pagamentos: CPF mascarado e cancelar', '•••.982.•••-25' in p and '52998224725' not in p and 'Cancelar assinatura' in p and 'n1.pdf' in p)

    until1 = q('SELECT plan_until FROM users WHERE id=?', bia_id)[0][0]
    s, _, b = hook({'id': 'evt_r2', 'event': 'PAYMENT_RECEIVED', 'payment': {'id': 'pay_r2', 'subscription': sub_gw, 'value': 14.9, 'status': 'RECEIVED'}})
    until2 = q('SELECT plan_until FROM users WHERE id=?', bia_id)[0][0]
    check('renovação: 2º ciclo sem pedido aberto soma 30 dias', json.loads(b)['status'] == 'pago' and until2 - until1 == 30 * DAY
          and q("SELECT count(*) FROM orders WHERE user_id=? AND status='paid' AND gateway='asaas'", bia_id)[0][0] == 2, (b, until2 - until1))

    # ---------- failed Pix Automático: reminders ----------
    T0 = (int(time.time() * 1000) // DAY + 1) * DAY + 15 * 3600000  # tomorrow 12:00 in Brasília
    set_clock(T0)
    hook({'id': 'evt_3', 'event': 'PAYMENT_CREATED', 'payment': {'id': 'pay_2', 'subscription': sub_gw, 'value': 14.9, 'status': 'PENDING'}})
    q('UPDATE users SET plan_until=? WHERE id=?', T0 + 3600000, bia_id)  # the paid month ends now, as in a real cycle
    s, _, b = hook({'id': 'evt_4', 'event': 'PAYMENT_OVERDUE', 'payment': {'id': 'pay_2', 'subscription': sub_gw, 'value': 14.9, 'status': 'OVERDUE'}})
    check('OVERDUE marca a assinatura', q('SELECT status FROM subscriptions WHERE user_id=?', bia_id)[0][0] == 'overdue', b)
    check('carência de 7 dias no Pro', q('SELECT plan_until FROM users WHERE id=?', bia_id)[0][0] == T0 + 7 * DAY)
    r = tick()
    check('OVERDUE dispara o lembrete da Drippy', {'uid': bia_id, 'kind': 'overdue'} in r.get('sent', []) and outbox(bia_em, '%Pix não caiu%') == 1, r)
    m = mails(bia_em)
    check('texto do lembrete com o botão Pagar', m and 'meu Pix não caiu aqui' in m[-1] and '/pagamentos/p/' in m[-1], m[-1:])
    s, _, p = req(bia, 'GET', '/painel')
    check('painel: faixa laranja para pagar', 'billband pay' in p and 'Meu Pix não caiu' in p)
    r = tick()
    check('no máximo 1 lembrete por dia', not r.get('sent') and outbox(bia_em, '%Pix%') == 1, r)
    set_clock(T0 + DAY); r = tick()
    check('dia seguinte: ainda não repete (só no 3º dia)', not r.get('sent'), r)
    set_clock(T0 + 3 * DAY); r = tick()
    check('3 dias depois: segundo lembrete', outbox(bia_em, '%lembrete do Pix%') == 1, r)
    set_clock(T0 + 7 * DAY); r = tick()
    check('fim da carência: avisa que voltou para o Free', outbox(bia_em, '%voltou para o Free%') == 1, r)
    check('assinatura cancelada no Asaas', q('SELECT status FROM subscriptions WHERE user_id=?', bia_id)[0][0] == 'canceled'
          and state()['authorizations'][auth[0]['id']]['status'] == 'CANCELLED' and state()['subscriptions'][sub_gw].get('deleted') is True)
    set_clock(T0 + 10 * DAY); r = tick()
    check('no máximo 3 por cobrança', q("SELECT count(*) FROM reminders WHERE user_id=? AND kind='overdue'", bia_id)[0][0] == 3 and not r.get('sent'), r)

    # ---------- hours ----------
    set_clock(T0 + 11 * DAY - 9 * 3600000)  # 03:00 in Brasília
    r = tick()
    check('fora das 9h às 21h nada sai', r.get('skipped') == 'fora do horário', r)

    # ---------- cafezinho for every plan ----------
    T = T0 + 12 * DAY; set_clock(T)
    fr, fr_em, fr_id = signup('free1'); pr, pr_em, pr_id = signup('pro1'); inf, inf_em, inf_id = signup('inf1')
    no, no_em, no_id = signup('nocafe'); yo, yo_em, yo_id = signup('novinho'); rn, rn_em, rn_id = signup('renova')
    s, _, p = req(no, 'GET', '/painel/seguranca')
    check('preferência do cafezinho na página de avisos', 'id="cafezinho"' in p and 'Não quero receber o cafezinho' in p)
    req(no, 'POST', '/painel/cafezinho/preferencia', {'_csrf': csrf_of(p), 'nao': '1'})
    check('no_cafe gravado', q('SELECT no_cafe FROM users WHERE id=?', no_id)[0][0] == 1)
    c = db()
    for uid in (fr_id, pr_id, inf_id, no_id): c.execute('UPDATE users SET created_at=?, cafe_at=? WHERE id=?', (T - 214 * DAY, T - 1000, uid))
    c.execute('UPDATE users SET created_at=?, cafe_at=? WHERE id=?', (T - 10 * DAY, T - 1000, yo_id))
    c.execute('UPDATE users SET created_at=?, cafe_at=? WHERE is_admin=1', (T - 400 * DAY, T - 1000))
    c.execute("UPDATE users SET plan_kind='mensal', plan_until=? WHERE id=?", (int(time.time() * 1000) + 30 * DAY, pr_id))
    c.execute("UPDATE users SET plan_kind='infinito', lifetime=1 WHERE id=?", (inf_id,))
    c.execute("UPDATE users SET plan_kind='mensal', plan_until=? WHERE id=?", (T + 2 * DAY, rn_id))
    for i in range(2): c.execute('INSERT INTO devices(id,user_id,name,os,token,created_at) VALUES(?,?,?,?,?,?)', (f'cd{i}', fr_id, f'PC{i}', 'Linux', f'cafe{i}', 0))
    c.execute('INSERT INTO devices(id,user_id,name,os,token,created_at) VALUES(?,?,?,?,?,?)', ('cd9', pr_id, 'PC', 'Linux', 'cafe9', 0))
    for i in range(3): c.execute('INSERT INTO api_tokens(id,user_id,name,token,created_at) VALUES(?,?,?,?,?)', (f'tk{i}', fr_id, 'IA', f'cafetok{i}', 0))
    c.execute("INSERT INTO calls VALUES('2026-10',?,10000)", (fr_id,)); c.execute("INSERT INTO calls VALUES('2026-11',?,8420)", (fr_id,))
    c.execute("INSERT INTO calls VALUES('2026-11',?,1)", (pr_id,))
    c.commit(); c.close()
    r = tick(); sent = {(x['uid'], x['kind']) for x in r.get('sent', [])}
    check('cafezinho vai para Free, Pro e Infinito', {(fr_id, 'cafe'), (pr_id, 'cafe'), (inf_id, 'cafe')} <= sent, r)
    check('cafezinho respeita no_cafe, conta nova e admin', not any(u in (no_id, yo_id) for u, _ in sent) and not any(k == 'cafe' and u not in (fr_id, pr_id, inf_id) for u, k in sent), r)
    check('lembrete de renovação 3 dias antes', (rn_id, 'renew') in sent and outbox(rn_em, '%vence logo%') == 1, r)
    dd = time.strftime('%d/%m', time.gmtime((T + 2 * DAY) / 1000 - 3 * 3600))
    check('texto da renovação com a data', any(f'seu Pro vence dia {dd}. Quer renovar?' in x for x in mails(rn_em)), mails(rn_em)[-1:])
    mf, mp, mi = mails(fr_em), mails(pr_em), mails(inf_em)
    check('Free: números com ponto de milhar e plural', any('Você usa o Kukylink há 214 dias e a gente nunca cobrou nada. Você já conectou 3 IAs, 2 dispositivos e fez 18.420 pedidos. Parece que gostou' in x for x in mf), mf[-1:])
    check('Pro: agradece e usa singular', any('há 214 dias (no plano Pro, obrigada por apoiar!), já conectou 1 dispositivo e fez 1 pedido. Parece que gostou' in x for x in mp), mp[-1:])
    check('Infinito: realeza e omite os zeros', any('há 214 dias e é da realeza do Kukylink 👑. Parece que gostou' in x for x in mi), mi[-1:])
    check('cafezinho tem link para /cafe e para desligar', any('/cafe' in x and '/painel/seguranca#cafezinho' in x for x in mf))
    check('cafe_at sorteado de novo para depois', q('SELECT cafe_at FROM users WHERE id=?', fr_id)[0][0] > T + 29 * DAY)
    check('admin não recebe cobrança nem cafezinho', q("SELECT count(*) FROM reminders r JOIN users u ON u.id=r.user_id WHERE u.is_admin=1")[0][0] == 0)
    r = tick(); check('cafezinho não repete', not r.get('sent'), r)
    s, _, p = req(fr, 'GET', '/painel')
    check('painel: faixa discreta do cafezinho', 'billband cafe' in p)
    req(fr, 'POST', '/painel/cafezinho/dispensar', {'_csrf': csrf_of(p)})
    s, _, p = req(fr, 'GET', '/painel')
    check('dispensar some com a faixa', 'billband' not in p)

    # ---------- Semanal: one-off Pix with a dynamic QR ----------
    s, _, p = req(ana, 'GET', '/pagamentos/semanal/dados')
    s, h, _ = req(ana, 'POST', '/pagamentos/semanal/dados', {'_csrf': csrf_of(p), 'nome': 'Ana Souza', 'cpf': '39053344705'})
    pays = [x for x in state()['payments'].values() if x.get('billingType') == 'PIX' and x.get('value') == 9.9]
    check('Semanal: cobrança Pix avulsa de R$ 9,90', s == 303 and len(pays) == 1 and pays[0]['externalReference'] == h['Location'].rsplit('/', 1)[1], (s, pays))
    q('DELETE FROM orders WHERE id=(SELECT order_id FROM billing_payments WHERE gw_payment=?)', pays[0]['id'])  # as cleanupOrders does after 7 days
    hook({'id': 'evt_s1', 'event': 'PAYMENT_RECEIVED', 'payment': {'id': pays[0]['id'], 'externalReference': pays[0]['externalReference'], 'value': 9.9}})
    u = q('SELECT plan_kind, plan_until FROM users WHERE id=?', ana_id)[0]
    check('Semanal pago depois da limpeza dos pedidos: 7 dias de Pro', u[0] == 'semanal' and abs(u[1] / 1000 - time.time() - 7 * 86400) < 120
          and q("SELECT count(*) FROM orders WHERE user_id=? AND plan='semanal' AND status='paid' AND gateway='asaas'", ana_id)[0][0] == 1, u)

    # ---------- item 2: paid, but the plan can't be given (Infinito sold out meanwhile) ----------
    gil, gil_em, gil_id = signup('gil')
    s, _, p = req(gil, 'GET', '/pagamentos/infinito/dados')
    s, h, _ = req(gil, 'POST', '/pagamentos/infinito/dados', {'_csrf': csrf_of(p), 'nome': 'Gil Souza', 'cpf': '39053344705'})
    gpay = [x for x in state()['payments'].values() if x.get('value') == 299.9][0]
    q("INSERT INTO settings(key,value) VALUES('infinito_sold','5') ON CONFLICT(key) DO UPDATE SET value='5'")
    s, _, b = hook({'id': 'evt_g1', 'event': 'PAYMENT_RECEIVED', 'payment': {'id': gpay['id'], 'externalReference': gpay['externalReference'], 'value': 299.9}})
    check('Infinito esgotado: pagamento vira erro, sem plano', json.loads(b)['status'] == 'erro' and q('SELECT lifetime FROM users WHERE id=?', gil_id)[0][0] == 0
          and q('SELECT status FROM billing_payments WHERE gw_payment=?', gpay['id'])[0][0] == 'erro', b)
    check('admins avisados para estornar', outbox(EMAIL, '%Asaas para devolver%', 1) >= 1)
    s, _, p = req(gil, 'GET', h['Location'])
    check('pessoa vê que o valor volta', 'vamos devolver' in p and 'devolver o valor inteiro' in p)
    s, _, b = hook({'id': 'evt_g2', 'event': 'PAYMENT_CONFIRMED', 'payment': {'id': gpay['id']}})
    check('erro não é reaplicado', json.loads(b)['status'] == 'repetido')
    q("UPDATE settings SET value='0' WHERE key='infinito_sold'")

    # ---------- item 3: a pending attempt is canceled at the gateway before a new one ----------
    dani, _, dani_id = signup('dani')
    s, _, p = req(dani, 'GET', '/pagamentos/mensal/dados')
    req(dani, 'POST', '/pagamentos/mensal/dados', {'_csrf': csrf_of(p), 'nome': 'Dani Souza', 'cpf': '39053344705'})
    a1 = [a for a in state()['authorizations'].values() if a['status'] == 'CREATED'][-1]
    urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{MOCK}/_fail', json.dumps({'method': 'DELETE', 'prefix': '/pix/automatic/authorizations', 'times': 1}).encode(), {'Content-Type': 'application/json'}))
    n_auth = len(state()['authorizations'])
    s, _, p2 = req(dani, 'POST', '/pagamentos/anual/dados', {'_csrf': csrf_of(p), 'nome': 'Dani Souza', 'cpf': '39053344705'})
    check('não cancelou a anterior no Asaas: não cria outra', s == 400 and 'tentativa anterior' in p2 and len(state()['authorizations']) == n_auth, s)
    s, h, _ = req(dani, 'POST', '/pagamentos/anual/dados', {'_csrf': csrf_of(p), 'nome': 'Dani Souza', 'cpf': '39053344705'})
    st = state(); a2 = [a for a in st['authorizations'].values() if a.get('frequency') == 'ANNUALLY'][-1]
    check('tentativa anterior cancelada no Asaas antes da nova', s == 303 and st['authorizations'][a1['id']]['status'] == 'CANCELLED'
          and st['subscriptions'][a1['subscriptionId']].get('deleted') is True and a2['status'] == 'CREATED', s)

    # ---------- item 4: first charge never paid: just cancel, no grace, no reminders ----------
    s, _, b = hook({'id': 'evt_d1', 'event': 'PAYMENT_OVERDUE', 'payment': {'id': 'pay_d1', 'subscription': a2['subscriptionId'], 'value': 119.9}})
    time.sleep(0.5)
    check('primeira cobrança vencida só cancela', json.loads(b)['status'] == 'abandonado' and q("SELECT status FROM subscriptions WHERE gw_auth=?", a2['id'])[0][0] == 'canceled'
          and q('SELECT plan_until FROM users WHERE id=?', dani_id)[0][0] is None and state()['authorizations'][a2['id']]['status'] == 'CANCELLED', b)
    tick()
    s, _, p = req(dani, 'GET', '/painel')
    check('sem lembrete nem faixa de cobrança', q('SELECT count(*) FROM reminders WHERE user_id=?', dani_id)[0][0] == 0 and 'billband pay' not in p)

    # ---------- item 5: paid before AUTHORIZATION_ACTIVATED ----------
    urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{MOCK}/_config', json.dumps({'noSubId': True}).encode(), {'Content-Type': 'application/json'}))
    eva, _, eva_id = signup('eva')
    s, _, p = req(eva, 'GET', '/pagamentos/mensal/dados')
    req(eva, 'POST', '/pagamentos/mensal/dados', {'_csrf': csrf_of(p), 'nome': 'Eva Souza', 'cpf': '39053344705'})
    a3 = [a for a in state()['authorizations'].values() if a['status'] == 'CREATED' and 'subscriptionId' not in a][-1]
    s, _, b = hook({'id': 'evt_e1', 'event': 'PAYMENT_RECEIVED', 'payment': {'id': 'pay_e1', 'subscription': 'sub_late_e', 'value': 14.9}})
    check('pago antes da ativação: guardado, não perdido', s == 200 and json.loads(b)['status'] == 'guardado' and q('SELECT plan_kind FROM users WHERE id=?', eva_id)[0][0] is None
          and q('SELECT count(*) FROM billing_pending')[0][0] == 1, b)
    s, _, b = hook({'id': 'evt_e2', 'event': 'PIX_AUTOMATIC_RECURRING_AUTHORIZATION_ACTIVATED', 'authorization': {'id': a3['id'], 'subscriptionId': 'sub_late_e', 'status': 'ACTIVE'}})
    check('ativação reprocessa o pagamento guardado', q('SELECT plan_kind FROM users WHERE id=?', eva_id)[0][0] == 'mensal' and q('SELECT count(*) FROM billing_pending')[0][0] == 0
          and q("SELECT count(*) FROM billing_events WHERE event_id='evt_e1'")[0][0] == 1, b)
    urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{MOCK}/_config', json.dumps({'noSubId': False}).encode(), {'Content-Type': 'application/json'}))

    # ---------- item 7: a charge the site could not finish is undone at the gateway ----------
    hugo, _, hugo_id = signup('hugo')
    urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{MOCK}/_fail', json.dumps({'method': 'GET', 'prefix': '/payments/', 'times': 1}).encode(), {'Content-Type': 'application/json'}))
    s, _, p = req(hugo, 'GET', '/pagamentos/semanal/dados')
    s, _, p2 = req(hugo, 'POST', '/pagamentos/semanal/dados', {'_csrf': csrf_of(p), 'nome': 'Hugo Souza', 'cpf': '39053344705'})
    orphan = [x for x in state()['payments'].values() if x.get('value') == 9.9 and x.get('deleted')]
    check('falha no meio: cobrança apagada no Asaas', s == 400 and len(orphan) == 1 and q('SELECT count(*) FROM billing_payments WHERE user_id=?', hugo_id)[0][0] == 0, s)

    # ---------- item 8: gateway orders on the admin page ----------
    dorder = q("SELECT id, txid FROM orders WHERE user_id=? AND status='pending' AND gateway='asaas'", dani_id)[0]
    s, _, p = req(adm, 'GET', '/admin/planos')
    check('pedido do Asaas não aparece para confirmar à mão', dorder[1] not in p.split('Últimos pagamentos')[0] and 'Asaas</span>' in p)
    req(adm, 'POST', f'/admin/planos/{dorder[0]}/confirmar', {'_csrf': csrf_of(p)})
    s, _, p2 = req(adm, 'GET', '/admin/planos')
    check('confirmar à mão é recusado', q('SELECT status FROM orders WHERE id=?', dorder[0])[0][0] == 'pending' and 'Asaas: ele se confirma sozinho' in p2)
    eorder = q("SELECT id FROM orders WHERE user_id=? AND status='paid' AND gateway='asaas'", eva_id)[0][0]
    req(adm, 'POST', f'/admin/planos/{eorder}/devolver', {'_csrf': csrf_of(p2)})
    s, _, p3 = req(adm, 'GET', '/admin/planos')
    check('devolver pedido do Asaas cancela a assinatura e avisa do estorno', 'painel do Asaas' in p3 and 'assinatura cancelada no Asaas' in p3
          and state()['authorizations'][a3['id']]['status'] == 'CANCELLED' and q('SELECT status FROM subscriptions WHERE gw_auth=?', a3['id'])[0][0] == 'canceled')

    # ---------- account without Pix Automático: one Pix per cycle ----------
    procs[0].terminate(); procs[0].wait()
    procs[0] = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'mock_asaas.py'), MOCK, '--no-pix-auto']); time.sleep(0.8)
    ca, _, ca_id = signup('carla')
    s, _, p = req(ca, 'GET', '/pagamentos/anual/dados')
    s, h, _ = req(ca, 'POST', '/pagamentos/anual/dados', {'_csrf': csrf_of(p), 'nome': 'Carla Lima', 'cpf': '390.533.447-05'})
    subs = list(state()['subscriptions'].values())
    s2, _, p = req(ca, 'GET', h.get('Location', '/'))
    check('sem Pix Automático: assinatura anual com Pix por ciclo', s == 303 and len(subs) == 1 and subs[0]['cycle'] == 'YEARLY' and subs[0]['billingType'] == 'PIX' and 'pix-h.asaas.com' in p, (s, subs))
    check('modo gravado como pix_cycle', q('SELECT mode FROM subscriptions WHERE user_id=?', ca_id)[0][0] == 'pix_cycle')
finally:
    for pr_ in procs: pr_.terminate()

print('\n' + ('TUDO OK' if not fails() else f'{fails()} FALHA(S)'))
sys.exit(1 if fails() else 0)
