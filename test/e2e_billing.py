"""Automatic billing end to end (AbacatePay mock): gateway off keeps the manual Pix; `node admin.mjs abacatepay` creates the webhook
and the products; the one-off Pix (QR on our page), the subscription checkout (hosted page), the webhook (secret + HMAC with the
public key, idempotency, any order), failed / canceled / refunded / disputed charges, the fallback when subscriptions are not
available, the Drippy reminders (max 1 a day, 3 per charge, 9h to 21h) and the yearly cafezinho for Free, Pro and Infinito.
The server must run with KUKYLINK_TEST_CLOCK=1, ABACATEPAY_BASE=http://127.0.0.1:MOCK_PORT/v2 and KUKYLINK_ABACATEPAY_DIR=KEY_DIR
(no key file yet).
Usage: python3 -I test/e2e_billing.py BASE ADMIN_EMAIL ADMIN_PASSWORD DB_PATH KEY_DIR MOCK_PORT SMTP_PORT"""
import email, email.policy, json, os, re, sqlite3, stat, subprocess, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(__file__))
from e2e_lib import check, fails, browser, req as _req, csrf_of

BASE, EMAIL, PW, DB, KD, MOCK, SMTP = sys.argv[1:8]
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
BOX = os.path.join(KD, 'mail.jsonl')
MB = f'http://127.0.0.1:{MOCK}'
procs = [subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'mock_abacatepay.py'), MOCK]),
         subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'smtp_sink.py'), SMTP, BOX])]
time.sleep(0.8)
req = lambda op, m, p, d=None, h=None, form=True: _req(BASE, op, m, p, d, h, form)
def q(sql, *a):
    c = sqlite3.connect(DB, timeout=10); r = c.execute(sql, a).fetchall(); c.commit(); c.close(); return r
def mock(path, body=None):
    r = urllib.request.Request(MB + path, json.dumps(body).encode() if body is not None else None, {'Content-Type': 'application/json'})
    return json.loads(urllib.request.urlopen(r, timeout=30).read())
state = lambda: mock('/_state')
def send(event, data, **kw):  # webhook signed like the real one; returns (status, json body) of the site
    r = mock('/_send', {'event': event, 'data': data, **kw})[0]
    try: return r['status'], json.loads(r['body'])
    except ValueError: return r['status'], {}
ADULT = {'nascimento': '1990-01-01', 'maior': '1', 'termos': '1'}
DAY = 86400000
KEY = 'abc_dev_' + 'kukylinkteste' * 3
ENV = {**os.environ, 'DRIPPY_DB': DB, 'KUKYLINK_ABACATEPAY_DIR': KD, 'ABACATEPAY_BASE': MB + '/v2', 'KUKYLINK_BASE_URL': BASE}
def admin_cmd(*args, stdin=''):
    p = subprocess.run(['node', 'admin.mjs', *args], cwd=ROOT, env=ENV, input=stdin, capture_output=True, text=True, timeout=60)
    return p.returncode, p.stdout + p.stderr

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
def buy(b, plan):  # confirmation page, then the checkout; returns (status, Location)
    s, _, p = req(b, 'GET', f'/pagamentos/{plan}/dados')
    s, h, body = req(b, 'POST', f'/pagamentos/{plan}/dados', {'_csrf': csrf_of(p)})
    return s, h.get('Location', ''), body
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
def tr(t, status='PAID'):  # data of a transparent.* event
    return {'transparent': {'id': t['id'], 'externalId': t['externalId'], 'amount': t['amount'], 'paidAmount': t['amount'], 'platformFee': 80,
                            'status': status, 'frequency': 'ONE_TIME', 'receiptUrl': None, 'metadata': t.get('metadata', {})},
            'customer': None, 'payerInformation': {'method': 'PIX'}}
def sub_ev(ref, subs, pay=None, amount=1490, status='ACTIVE', **extra):  # data of a subscription.* event
    d = {'subscription': {'id': subs, 'amount': amount, 'method': 'PIX', 'status': status, 'frequency': 'MONTHLY'},
         'customer': {'id': 'cust_x', 'email': 'x@test.local'},
         'checkout': {'id': 'bill_' + ref[:8], 'externalId': ref, 'frequency': 'SUBSCRIPTION', 'status': 'PAID', 'receiptUrl': None, 'metadata': {}}}
    if pay: d['payment'] = {'id': pay, 'externalId': ref, 'amount': amount, 'paidAmount': amount, 'status': 'PAID', 'receiptUrl': None}
    d.update(extra); return d
def pix_of(ref): return [t for t in state()['transparents'].values() if t['externalId'] == ref]
until = lambda uid: q('SELECT plan_until FROM users WHERE id=?', uid)[0][0]

try:
    s, _, p = req(adm, 'GET', '/admin/canais')
    req(adm, 'POST', '/admin/canais', {'_csrf': csrf_of(p), 'smtp_host': '127.0.0.1', 'smtp_port': SMTP, 'smtp_user': 'teste', 'smtp_pass': 'segredo', 'smtp_from': 'Kukylink <no-reply@test.local>'})

    # ---------- gateway off: manual Pix exactly as before ----------
    ana, ana_em, ana_id = signup('ana')
    s, _, p = req(ana, 'GET', '/planos')
    check('semanal custa R$ 9,90', 'R$\xa09,90' in p and '65% OFF' in p, re.findall(r'\d+% OFF', p))
    check('FAQ: nota fiscal pelo suporte', 'Preciso de nota fiscal?' in p and 'É só pedir pelo <a href="/suporte">suporte</a>' in p)
    s, h, _ = req(ana, 'POST', '/planos/mensal/assinar', {'_csrf': csrf_of(p)})
    check('desligado: assinar vai para o Pix manual', s == 303 and '/planos/pedido/' in h['Location'], h.get('Location'))
    s, _, p = req(ana, 'GET', h['Location'])
    check('desligado: QR estático com o valor', '540514.90' in p and 'Já paguei' in p)
    s, _, _ = req(browser(), 'POST', '/pagamentos/webhook', {'id': 'x', 'event': 'transparent.completed'}, form=False)
    check('desligado: webhook recusa', s == 401, s)
    s, _, p = req(browser(), 'GET', '/')
    check('rodapé sem empresa configurada', 'CNPJ' not in p)

    # ---------- admin.mjs abacatepay ----------
    rc, out = admin_cmd('abacatepay', stdin=KEY + '\n')
    st = state(); whs = list(st['webhooks'].values()); prods = {p['externalId']: p for p in st['products'].values()}
    sec = open(os.path.join(KD, 'abacatepay.secret')).read().strip()
    check('admin abacatepay: liga e não mostra chave nem segredo', rc == 0 and 'Modo Teste' in out and KEY not in out and sec not in out, out)
    check('arquivos com permissão 600', all(stat.S_IMODE(os.stat(os.path.join(KD, f)).st_mode) == 0o600 for f in ('abacatepay.key', 'abacatepay.secret', 'abacatepay.products.json')))
    check('webhook criado com o segredo na URL e os 10 eventos', len(whs) == 1 and whs[0]['endpoint'] == f'{BASE}/pagamentos/webhook?webhookSecret={sec}'
          and whs[0]['secret'] == sec and len(sec) >= 32 and len(whs[0]['events']) == 10 and 'subscription.renewed' in whs[0]['events'], whs)
    check('3 produtos com preço e ciclo', prods.get('kukylink-mensal', {}).get('price') == 1490 and prods['kukylink-mensal']['cycle'] == 'MONTHLY'
          and prods.get('kukylink-semestral', {}).get('cycle') == 'SEMIANNUALLY' and prods.get('kukylink-anual', {}).get('price') == 11990 and prods['kukylink-anual']['cycle'] == 'ANNUALLY', prods)
    rc, out = admin_cmd('abacatepay', stdin=KEY + '\n')
    st = state(); whs2 = list(st['webhooks'].values()); sec = open(os.path.join(KD, 'abacatepay.secret')).read().strip()
    check('rodar de novo troca o webhook e reaproveita os produtos', rc == 0 and len(whs2) == 1 and whs2[0]['id'] != whs[0]['id'] and len(st['products']) == 3
          and sec in whs2[0]['endpoint'], (out, whs2))
    rc, out = admin_cmd('abacatepay', 'status')
    j = json.loads(out.splitlines()[0])
    check('status: ambiente e webhook, sem segredos', j['ligado'] and j['ambiente'] == 'teste' and j['webhook'] == whs2[0]['id'] and KEY not in out and sec not in out, out)
    rc, out = admin_cmd('abacatepay', stdin='chave_errada\n')
    check('chave recusada pela AbacatePay não muda nada', rc != 0 and 'recusou' in out and open(os.path.join(KD, 'abacatepay.secret')).read().strip() == sec, out)

    # ---------- footer ----------
    rc, out = admin_cmd('empresa', '11.222.333/0001-00', 'contato@test.local', '11912345678')
    check('empresa: CNPJ inválido recusado', rc != 0 and 'CNPJ inválido' in out, out)
    rc, out = admin_cmd('empresa', '11.222.333/0001-81', 'contato@test.local', '(11) 91234-5678')
    s, _, p = req(browser(), 'GET', '/planos')
    check('rodapé com CNPJ, e-mail e WhatsApp', rc == 0 and 'CNPJ 11.222.333/0001-81' in p and 'mailto:contato@test.local' in p and 'https://wa.me/5511912345678' in p and '(11) 91234-5678' in p, out)

    # ---------- Semanal: one-off Pix on our page ----------
    bia, bia_em, bia_id = signup('bia')
    s, _, p = req(bia, 'GET', '/planos')
    s, h, _ = req(bia, 'POST', '/planos/semanal/assinar', {'_csrf': csrf_of(p)})
    check('ligado: assinar vai para a confirmação', s == 303 and h['Location'] == '/pagamentos/semanal/dados', h.get('Location'))
    s, _, p = req(bia, 'GET', '/pagamentos/semanal/dados')
    check('confirmação: AbacatePay, só nome e e-mail, sem CPF', 'AbacatePay' in p and bia_em in p and 'sem CPF' in p and 'name="cpf"' not in p, s)
    s, loc, _ = buy(bia, 'semanal')
    check('gera o Pix e abre a nossa página', s == 303 and loc.startswith('/pagamentos/p/'), (s, loc))
    pid = loc.rsplit('/', 1)[1]; bpix = pix_of(pid)
    check('Pix avulso de R$ 9,90 com nosso externalId e sem customer', len(bpix) == 1 and bpix[0]['amount'] == 990 and bpix[0]['description'] == 'Kukylink Pro Semanal'
          and bpix[0]['customer'] is None and bpix[0]['metadata'].get('plan') == 'semanal', bpix)
    s, _, p = req(bia, 'GET', loc)
    check('página: QR (data:), copia e cola e recarga sozinha', '<img src="data:image/png;base64,' in p and bpix[0]['brCode'] in p and f'data-wait-src="/pagamentos/estado/{pid}"' in p, s)
    check('sem botão de simular para quem não é admin', 'Simular pagamento' not in p)
    s, _, p = req(bia, 'GET', '/painel')
    check('painel mostra o Pix esperando', 'billband pay' in p and loc in p)
    s, _, _ = req(signup('intrusa')[0], 'GET', loc)
    check('outra conta não vê a cobrança', s == 404, s)

    s, b = send('transparent.completed', tr(bpix[0]), secret='errado' * 8)
    check('webhook com segredo errado: 401', s == 401, s)
    s, b = send('transparent.completed', tr(bpix[0]), sig='AAAA' + 'x' * 40)
    check('webhook com assinatura HMAC errada: 401', s == 401, s)
    s, b = send('transparent.completed', tr(bpix[0]), noQuery=True, noHeader=True)
    check('webhook sem segredo: 401', s == 401, s)
    s, _, _ = req(browser(), 'POST', f'/pagamentos/webhook?webhookSecret={sec}', {'id': 'big', 'event': 'x', 'pad': 'x' * 70000}, form=False)
    check('corpo grande demais recusado', s == 413, s)
    check('nada foi aplicado antes das duas provas', q('SELECT plan_kind FROM users WHERE id=?', bia_id)[0][0] is None)
    s, b = send('transparent.completed', tr(bpix[0]), id='log_bia1')
    u = q('SELECT plan_kind, plan_until FROM users WHERE id=?', bia_id)[0]
    check('webhook pago (segredo + HMAC) ativa o Semanal', s == 200 and b.get('status') == 'pago' and u[0] == 'semanal' and abs(u[1] / 1000 - time.time() - 7 * 86400) < 120, (s, b, u))
    check('pedido pago pela AbacatePay', q("SELECT count(*) FROM orders WHERE user_id=? AND status='paid' AND by='abacatepay' AND gateway='abacatepay'", bia_id)[0][0] == 1)
    s, b = send('transparent.completed', tr(bpix[0]), id='log_bia1')
    s2, b2 = send('transparent.completed', tr(bpix[0]), id='log_bia2')
    check('evento repetido não reaplica', b.get('status') == 'repetido' and b2.get('status') == 'repetido' and until(bia_id) == u[1], (b, b2))
    check('Pro ativado avisa a pessoa', outbox(bia_em, '%Pro ativado%', 1) == 1)
    s, _, p = req(bia, 'GET', loc)
    check('pago: página agradece e fala da nota pelo suporte', 'Pix recebido' in p and 'Precisa de nota fiscal?' in p and '/suporte' in p)
    s, _, p = req(bia, 'GET', '/pagamentos')
    check('Meus pagamentos: linha da nota fiscal, sem CPF', 'Precisa de nota fiscal?' in p and 'CPF' not in p and 'pago' in p)

    # ---------- simulate-payment: admin only (Test Mode) ----------
    s, loc_a, _ = buy(ana, 'semanal'); apid = loc_a.rsplit('/', 1)[1]; apix = pix_of(apid)[0]
    s, _, p = req(ana, 'GET', loc_a)
    req(ana, 'POST', loc_a + '/simular', {'_csrf': csrf_of(p)})
    check('simular: pessoa comum não consegue', state()['transparents'][apix['id']]['status'] == 'PENDING'
          and not any(c['path'] == '/transparents/simulate-payment' for c in state()['calls']))
    s, _, p = req(adm, 'GET', loc_a)
    check('admin vê o botão no Modo Teste', s == 200 and 'Simular pagamento (teste)' in p, s)
    s, h, _ = req(adm, 'POST', loc_a + '/simular', {'_csrf': csrf_of(p)})
    for _ in range(20):
        if q('SELECT plan_kind FROM users WHERE id=?', ana_id)[0][0] == 'semanal': break
        time.sleep(0.25)
    check('admin simula: a API marca pago e o webhook libera o plano', s == 303 and state()['transparents'][apix['id']]['status'] == 'PAID'
          and q('SELECT plan_kind FROM users WHERE id=?', ana_id)[0][0] == 'semanal' and q('SELECT status FROM billing_payments WHERE id=?', apid)[0][0] == 'paid')

    # ---------- refund by webhook ----------
    ua = until(ana_id)
    s, b = send('transparent.refunded', tr(apix, 'REFUNDED'))
    check('transparent.refunded: devolvido, plano retirado, admin avisado', b.get('status') == 'devolvido' and q('SELECT status FROM billing_payments WHERE id=?', apid)[0][0] == 'refunded'
          and until(ana_id) <= ua - 6 * DAY and q("SELECT status FROM orders WHERE id=(SELECT order_id FROM billing_payments WHERE id=?)", apid)[0][0] == 'refunded'
          and outbox(EMAIL, '%pagamento devolvido%', 1) >= 1, b)
    s, b = send('transparent.disputed', tr(bpix[0], 'UNDER_DISPUTE'))
    check('transparent.disputed: em contestação e admin avisado', b.get('status') == 'disputa' and outbox(EMAIL, '%contestado no banco%', 1) >= 1, b)

    # ---------- admin refunds a one-off Pix order: the API gives the money back ----------
    q("UPDATE billing_payments SET status='paid' WHERE id=?", pid)  # back from the dispute, to test the admin button
    border = q('SELECT order_id FROM billing_payments WHERE id=?', pid)[0][0]
    s, _, p = req(adm, 'GET', '/admin/planos')
    req(adm, 'POST', f'/admin/planos/{border}/devolver', {'_csrf': csrf_of(p)})
    s, _, p = req(adm, 'GET', '/admin/planos')
    rf = [c for c in state()['calls'] if c['path'] == '/transparents/refund']
    check('admin devolve: reembolso pela API com {id}', len(rf) == 1 and rf[0]['body'] == {'id': bpix[0]['id']} and 'devolvido pela AbacatePay' in p, rf)

    # ---------- Mensal: subscription checkout on the gateway's page ----------
    ca, ca_em, ca_id = signup('carla')
    s, loc, _ = buy(ca, 'mensal')
    st = state(); subs = list(st['subscriptions'].values())
    cref = q('SELECT id FROM billing_payments WHERE user_id=?', ca_id)[0][0]
    check('Mensal: vai para o checkout da AbacatePay', s == 303 and loc.startswith('https://app.abacatepay.com/pay/bill_'), (s, loc))
    check('checkout com produto, cliente, PIX e nosso externalId', len(subs) == 1 and subs[0]['items'] == [{'id': prods['kukylink-mensal']['id'], 'quantity': 1}]
          and subs[0]['methods'] == ['PIX'] and subs[0]['externalId'] == cref and subs[0]['completionUrl'] == BASE + '/pagamentos/obrigado'
          and subs[0]['retryPolicy'] == {'maxRetry': 3, 'retryEvery': 2}, subs)
    cust = [c for c in st['customers'].values() if c['email'] == ca_em]
    check('cliente só com e-mail e nome', len(cust) == 1 and cust[0]['taxId'] is None and cust[0]['name'] == 'Carla Silva', cust)
    s, _, p = req(ca, 'GET', '/pagamentos/obrigado')
    check('página de obrigado com a nota pelo suporte', s == 200 and 'Precisa de nota fiscal?' in p)
    s, b = send('subscription.completed', sub_ev(cref, 'subs_c1', 'pay_c1'))
    uc = until(ca_id)
    check('subscription.completed: Pro Mensal e assinatura ativa', b.get('status') == 'pago' and q('SELECT plan_kind FROM users WHERE id=?', ca_id)[0][0] == 'mensal'
          and q('SELECT status, gw_sub FROM subscriptions WHERE user_id=?', ca_id)[0] == ('active', 'subs_c1') and abs(uc / 1000 - time.time() - 30 * 86400) < 120, b)
    s, b = send('subscription.renewed', sub_ev(cref, 'subs_c1', 'pay_c1'))
    check('renewed da mesma cobrança não concede em dobro', b.get('status') == 'repetido' and until(ca_id) == uc, b)
    d = sub_ev(cref, 'subs_c1'); d['checkout']['status'] = 'PAID'
    s, b = send('checkout.completed', d)
    check('checkout.completed SUBSCRIPTION ignorado', b.get('status') == 'ignorado' and until(ca_id) == uc, b)
    s, b = send('subscription.renewed', sub_ev(cref, 'subs_c1', 'pay_c2'))
    check('renovação: nova cobrança soma 30 dias', b.get('status') == 'pago' and until(ca_id) - uc == 30 * DAY
          and q("SELECT count(*) FROM orders WHERE user_id=? AND status='paid' AND gateway='abacatepay'", ca_id)[0][0] == 2, b)
    s, _, p = req(ca, 'GET', '/pagamentos')
    check('Meus pagamentos: assinatura e cancelar', 'Pix Automático' in p and 'Cancelar assinatura' in p)

    # ---------- payment_failed with the plan running: grace + reminders ----------
    T0 = (int(time.time() * 1000) // DAY + 1) * DAY + 15 * 3600000  # tomorrow 12:00 in Brasília
    set_clock(T0)
    q('UPDATE users SET plan_until=? WHERE id=?', T0 + 3600000, ca_id)  # the paid month ends now, as in a real cycle
    s, b = send('subscription.payment_failed', sub_ev(cref, 'subs_c1', 'pay_c3', retryNumber=1, rejectCode='insufficient_funds'))
    check('payment_failed marca a assinatura como atrasada', b.get('status') == 'vencido' and q('SELECT status FROM subscriptions WHERE user_id=?', ca_id)[0][0] == 'overdue', b)
    check('carência de 7 dias no Pro', until(ca_id) == T0 + 7 * DAY)
    s, b = send('subscription.payment_failed', sub_ev(cref, 'subs_c1', 'pay_c3', retryNumber=2))
    check('nova tentativa da mesma cobrança não estica a carência', until(ca_id) == T0 + 7 * DAY, b)
    r = tick()
    check('lembrete da Drippy sai', {'uid': ca_id, 'kind': 'overdue'} in r.get('sent', []) and outbox(ca_em, '%Pix não caiu%') == 1, r)
    m = mails(ca_em)
    check('texto do lembrete com o botão Pagar', m and 'meu Pix não caiu aqui' in m[-1] and '/pagamentos/p/' in m[-1], m[-1:])
    s, _, p = req(ca, 'GET', '/painel')
    check('painel: faixa laranja para pagar', 'billband pay' in p and 'Meu Pix não caiu' in p)
    s, _, p = req(ca, 'GET', re.search(r'href="(/pagamentos/p/[^"]+)"', p.split('billband pay')[1]).group(1))
    check('página da cobrança atrasada explica o Pix Automático', 'Pix Automático desta cobrança não passou' in p)
    r = tick()
    check('no máximo 1 lembrete por dia', not r.get('sent') and outbox(ca_em, '%Pix%') == 1, r)
    set_clock(T0 + DAY); r = tick()
    check('dia seguinte: ainda não repete', not r.get('sent'), r)
    set_clock(T0 + 3 * DAY); r = tick()
    check('3 dias depois: segundo lembrete', outbox(ca_em, '%lembrete do Pix%') == 1, r)
    set_clock(T0 + 7 * DAY); r = tick()
    check('fim da carência: voltou para o Free', outbox(ca_em, '%voltou para o Free%') == 1, r)
    cc = [c for c in state()['calls'] if c['path'] == '/subscriptions/cancel']
    check('assinatura cancelada na AbacatePay com {id: subs_}', q('SELECT status FROM subscriptions WHERE user_id=?', ca_id)[0][0] == 'canceled'
          and {'id': 'subs_c1'} in [c['body'] for c in cc], cc)
    set_clock(T0 + 10 * DAY); r = tick()
    check('no máximo 3 por cobrança', q("SELECT count(*) FROM reminders WHERE user_id=? AND kind='overdue'", ca_id)[0][0] == 3 and not r.get('sent'), r)
    set_clock(T0 + 11 * DAY - 9 * 3600000)  # 03:00 in Brasília
    r = tick()
    check('fora das 9h às 21h nada sai', r.get('skipped') == 'fora do horário', r)

    # ---------- payment_failed on the first charge: just cancel ----------
    dani, _, dani_id = signup('dani')
    buy(dani, 'mensal'); dref = q('SELECT id FROM billing_payments WHERE user_id=?', dani_id)[0][0]
    s, b = send('subscription.payment_failed', sub_ev(dref, 'subs_d1', 'pay_d1', retryNumber=3))
    time.sleep(0.5)
    check('primeira cobrança falhou: só cancela', b.get('status') == 'abandonado' and q('SELECT status FROM subscriptions WHERE user_id=?', dani_id)[0][0] == 'canceled'
          and until(dani_id) is None and {'id': 'subs_d1'} in [c['body'] for c in state()['calls'] if c['path'] == '/subscriptions/cancel'], b)
    tick()
    s, _, p = req(dani, 'GET', '/painel')
    check('sem lembrete nem faixa de cobrança', q('SELECT count(*) FROM reminders WHERE user_id=?', dani_id)[0][0] == 0 and 'billband pay' not in p)

    # ---------- subscription.cancelled (and events in any order) ----------
    eva, _, eva_id = signup('eva')
    buy(eva, 'mensal'); eref = q('SELECT id FROM billing_payments WHERE user_id=?', eva_id)[0][0]
    s, b = send('subscription.renewed', sub_ev(eref, 'subs_e1', 'pay_e1'))  # renewed before completed
    s2, b2 = send('subscription.completed', sub_ev(eref, 'subs_e1', 'pay_e1'))
    check('renewed antes do completed: concede uma vez só', b.get('status') == 'pago' and b2.get('status') == 'repetido'
          and q("SELECT count(*) FROM orders WHERE user_id=? AND status='paid'", eva_id)[0][0] == 1, (b, b2))
    s, b = send('subscription.cancelled', sub_ev(eref, 'subs_e1', status='CANCELLED', cancelledDueTo='Cancelada pelo cliente no portal'))
    s2, _, p = req(eva, 'GET', '/pagamentos')
    check('subscription.cancelled encerra a assinatura', b.get('status') == 'cancelado' and q('SELECT status FROM subscriptions WHERE user_id=?', eva_id)[0][0] == 'canceled'
          and 'Nenhuma assinatura ativa' in p, b)
    s, b = send('subscription.renewed', sub_ev('nao-existe', 'subs_zz', 'pay_zz'))
    check('evento sem dono fica guardado', b.get('status') == 'guardado' and q('SELECT count(*) FROM billing_pending')[0][0] == 1, b)

    # ---------- paid, but the plan can't be given (Infinito sold out meanwhile) ----------
    gil, gil_em, gil_id = signup('gil')
    s, gloc, _ = buy(gil, 'infinito'); gpix = pix_of(gloc.rsplit('/', 1)[1])[0]
    check('Infinito: Pix avulso', gpix['amount'] == 29990 and gpix['description'] == 'Kukylink Infinito', gpix)
    q("INSERT INTO settings(key,value) VALUES('infinito_sold','5') ON CONFLICT(key) DO UPDATE SET value='5'")
    s, b = send('transparent.completed', tr(gpix))
    check('Infinito esgotado: estado erro, sem plano', b.get('status') == 'erro' and q('SELECT lifetime FROM users WHERE id=?', gil_id)[0][0] == 0
          and q('SELECT status FROM billing_payments WHERE gw_payment=?', gpix['id'])[0][0] == 'erro', b)
    check('admins avisados para devolver', outbox(EMAIL, '%AbacatePay para devolver%', 1) >= 1)
    s, _, p = req(gil, 'GET', gloc)
    check('pessoa vê que o valor volta', 'vamos devolver' in p and 'devolver o valor inteiro' in p)
    s, b = send('transparent.completed', tr(gpix))
    check('erro não é reaplicado', b.get('status') == 'repetido')
    q("UPDATE settings SET value='0' WHERE key='infinito_sold'")

    # ---------- subscriptions not available for the store: one-off Pix for the cycle ----------
    mock('/_config', {'noSubs': True})
    hugo, _, hugo_id = signup('hugo')
    n_subs = len(state()['subscriptions'])
    s, hloc, _ = buy(hugo, 'anual')
    hp = pix_of(hloc.rsplit('/', 1)[1]) if hloc.startswith('/pagamentos/p/') else []
    s2, _, p = req(hugo, 'GET', hloc) if hp else (0, 0, '')
    check('sem assinatura liberada: Pix avulso do Anual', s == 303 and len(hp) == 1 and hp[0]['amount'] == 11990 and len(state()['subscriptions']) == n_subs
          and 'renovação automática ainda não está liberada' in p and not q('SELECT count(*) FROM subscriptions WHERE user_id=?', hugo_id)[0][0], (s, hloc))
    mock('/_config', {'noSubs': False})

    # ---------- gateway orders on the admin page ----------
    ivo, _, ivo_id = signup('ivo')
    s, iloc, _ = buy(ivo, 'semanal')
    iorder = q("SELECT id, txid FROM orders WHERE user_id=? AND status='pending' AND gateway='abacatepay'", ivo_id)[0]
    s, _, p = req(adm, 'GET', '/admin/planos')
    check('pedido da AbacatePay não aparece para confirmar à mão', iorder[1] not in p.split('Últimos pagamentos')[0] and 'AbacatePay</span>' in p)
    req(adm, 'POST', f'/admin/planos/{iorder[0]}/confirmar', {'_csrf': csrf_of(p)})
    s, _, p2 = req(adm, 'GET', '/admin/planos')
    check('confirmar à mão é recusado', q('SELECT status FROM orders WHERE id=?', iorder[0])[0][0] == 'pending' and 'AbacatePay: ele se confirma sozinho' in p2)

    # ---------- expired Pix ----------
    iid = iloc.rsplit('/', 1)[1]
    q('UPDATE billing_payments SET expires_at=? WHERE id=?', int(time.time() * 1000) - 1000, iid)
    s, _, p = req(ivo, 'GET', iloc)
    check('Pix expirado: página oferece outro', 'Esse Pix expirou' in p and 'Gerar outro Pix' in p)
    s, loc2, _ = buy(ivo, 'semanal')
    check('novo Pix depois de expirar', s == 303 and loc2 != iloc and q('SELECT status FROM billing_payments WHERE id=?', iid)[0][0] == 'canceled' and len(pix_of(loc2.rsplit('/', 1)[1])) == 1, loc2)

    # ---------- cafezinho for every plan ----------
    T = T0 + 12 * DAY; set_clock(T)
    fr, fr_em, fr_id = signup('free1'); pr, pr_em, pr_id = signup('pro1'); inf, inf_em, inf_id = signup('inf1')
    no, no_em, no_id = signup('nocafe'); yo, yo_em, yo_id = signup('novinho'); rn, rn_em, rn_id = signup('renova')
    s, _, p = req(no, 'GET', '/painel/seguranca')
    check('preferência do cafezinho na página de avisos', 'id="cafezinho"' in p and 'Não quero receber o cafezinho' in p)
    req(no, 'POST', '/painel/cafezinho/preferencia', {'_csrf': csrf_of(p), 'nao': '1'})
    check('no_cafe gravado', q('SELECT no_cafe FROM users WHERE id=?', no_id)[0][0] == 1)
    c = sqlite3.connect(DB, timeout=10)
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

    # ---------- off ----------
    rc, out = admin_cmd('abacatepay', 'off')
    s, _, p = req(ivo, 'GET', '/planos')
    s, h, _ = req(ivo, 'POST', '/planos/mensal/assinar', {'_csrf': csrf_of(p)})
    check('abacatepay off: volta o Pix manual', rc == 0 and s == 303 and '/planos/pedido/' in h.get('Location', ''), (out, h.get('Location')))
finally:
    for pr_ in procs: pr_.terminate()

print('\n' + ('TUDO OK' if not fails() else f'{fails()} FALHA(S)'))
sys.exit(1 if fails() else 0)
