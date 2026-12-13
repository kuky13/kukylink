"""Automatic billing end to end (Mercado Pago mock): gateway off keeps the manual Pix; `node admin.mjs mercadopago` saves token, secret
and mode; the one-off Pix (QR on our page, CPF asked only when the API wants it and never stored), the subscription through the
hosted init_point (no plan, tied to our payment id), signed notices (x-signature manifest, replay window, the body never trusted:
the resource is fetched), failed / canceled / refunded / disputed charges, wrong amounts, the fallbacks to a one-off Pix (6 months
refused, account not verified), the Drippy reminders (max 1 a day, 3 per charge, 9h to 21h) and the yearly cafezinho.
The server must run with KUKYLINK_TEST_CLOCK=1, KUKYLINK_MP_MOCK=1, MERCADOPAGO_BASE=http://127.0.0.1:MOCK_PORT and
KUKYLINK_MERCADOPAGO_DIR=KEY_DIR (no token file yet).
Usage: python3 -I test/e2e_billing.py BASE ADMIN_EMAIL ADMIN_PASSWORD DB_PATH KEY_DIR MOCK_PORT SMTP_PORT"""
import email, email.policy, json, os, re, sqlite3, stat, subprocess, sys, time, urllib.request, uuid
sys.path.insert(0, os.path.dirname(__file__))
from e2e_lib import check, fails, browser, req as _req, csrf_of

BASE, EMAIL, PW, DB, KD, MOCK, SMTP = sys.argv[1:8]
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
BOX = os.path.join(KD, 'mail.jsonl')
MB = f'http://127.0.0.1:{MOCK}'
procs = [subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'mock_mercadopago.py'), MOCK]),
         subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'smtp_sink.py'), SMTP, BOX])]
time.sleep(0.8)
req = lambda op, m, p, d=None, h=None, form=True: _req(BASE, op, m, p, d, h, form)
def q(sql, *a):
    c = sqlite3.connect(DB, timeout=10); r = c.execute(sql, a).fetchall(); c.commit(); c.close(); return r
def mock(path, body=None):
    r = urllib.request.Request(MB + path, json.dumps(body).encode() if body is not None else None, {'Content-Type': 'application/json'})
    return json.loads(urllib.request.urlopen(r, timeout=30).read())
state = lambda: mock('/_state')
def send(type_, did, **kw):  # notice signed like the real one; returns (status, json body) of the site
    r = mock('/_send', {'type': type_, 'id': str(did), **kw})[0]
    try: return r['status'], json.loads(r['body'])
    except ValueError: return r['status'], {}
ADULT = {'nascimento': '1990-01-01', 'maior': '1', 'termos': '1'}
DAY = 86400000
TOKEN = 'APP_USR-' + 'kukylinkteste' * 3
SEC = 'segredo-do-webhook-' + 'z' * 24
CPF = '529.982.247-25'; CPF_D = '52998224725'
ENV = {**os.environ, 'DRIPPY_DB': DB, 'KUKYLINK_MERCADOPAGO_DIR': KD, 'MERCADOPAGO_BASE': MB, 'KUKYLINK_BASE_URL': BASE}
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
def buy(b, plan, **extra):  # confirmation page, then the checkout; returns (status, Location, body)
    s, _, p = req(b, 'GET', f'/pagamentos/{plan}/dados')
    s, h, body = req(b, 'POST', f'/pagamentos/{plan}/dados', {'_csrf': csrf_of(p), **extra})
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
def pix_of(ref): return [t for t in state()['payments'].values() if t['external_reference'] == ref]
def setp(kind, i, **f): return mock('/_set', {'kind': kind, 'id': str(i), 'fields': f})
def approve(p): setp('payment', p['id'], status='approved')
def charge(pre, status='approved', **kw): return mock('/_charge', {'preapproval_id': pre, 'status': status, **kw})
def pre_of(ref): return [p for p in state()['preapprovals'].values() if p['external_reference'] == ref][0]
def stray_pix(ref, amount):  # a payment created straight at the mock (not by the site), for notices about things we do not know
    r = urllib.request.Request(MB + '/v1/payments', json.dumps({'transaction_amount': amount, 'payment_method_id': 'pix', 'external_reference': ref,
        'description': 'x', 'payer': {'email': 'x@test.local'}, 'date_of_expiration': time.strftime('%Y-%m-%dT%H:%M:%S.000-03:00', time.gmtime(time.time() + 7200 - 3 * 3600))}).encode(),
        {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN, 'X-Idempotency-Key': str(uuid.uuid4())})
    return json.loads(urllib.request.urlopen(r, timeout=30).read())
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
    s, _, _ = req(browser(), 'POST', '/pagamentos/webhook?data.id=1&type=payment', {'type': 'payment'}, {'x-signature': 'ts=1,v1=' + '0' * 64}, form=False)
    check('desligado: aviso recusado', s == 401, s)
    s, _, p = req(browser(), 'GET', '/')
    check('rodapé sem empresa configurada', 'CNPJ' not in p)

    # ---------- admin.mjs mercadopago ----------
    rc, out = admin_cmd('mercadopago', stdin=f'{TOKEN}\n{SEC}\nteste\n')
    mock('/_config', {'site': BASE, 'secret': SEC})
    check('admin mercadopago: liga, imprime as instruções e não mostra token nem segredo', rc == 0 and 'modo teste' in out and TOKEN not in out and SEC not in out
          and BASE + '/pagamentos/webhook' in out and 'subscription_authorized_payment' in out and 'payment' in out, out)
    files = {f: os.path.join(KD, 'mercadopago.' + f) for f in ('token', 'secret', 'mode')}
    check('arquivos com permissão 600 e modo gravado', all(stat.S_IMODE(os.stat(f).st_mode) == 0o600 for f in files.values()) and open(files['mode']).read().strip() == 'teste')
    check('o token foi conferido em /users/me', any(c['path'] == '/users/me' for c in state()['calls']))
    rc, out = admin_cmd('mercadopago', 'status')
    j = json.loads(out.splitlines()[0])
    check('status: modo e liga, sem segredos', j['ligado'] and j['modo'] == 'teste' and j['token'] and j['segredo_webhook'] and TOKEN not in out and SEC not in out, out)
    rc, out = admin_cmd('mercadopago', stdin='TEST-ruim\nsegredo\nteste\n')
    check('token recusado pelo Mercado Pago não muda nada', rc != 0 and 'recusou' in out and open(files['token']).read().strip() == TOKEN, out)
    rc, out = admin_cmd('mercadopago', stdin=f'{TOKEN}\nsegredo\nquase\n')
    check('modo inválido recusado', rc != 0 and 'modo' in out and open(files['secret']).read().strip() == SEC, out)

    # ---------- footer ----------
    rc, out = admin_cmd('empresa', '11.222.333/0001-00', 'contato@test.local', '11912345678')
    check('empresa: CNPJ inválido recusado', rc != 0 and 'CNPJ inválido' in out, out)
    rc, out = admin_cmd('empresa', '11.222.333/0001-81', 'contato@test.local', '(11) 91234-5678')
    s, _, p = req(browser(), 'GET', '/planos')
    check('rodapé com CNPJ, e-mail e WhatsApp', rc == 0 and 'CNPJ 11.222.333/0001-81' in p and 'mailto:contato@test.local' in p and 'https://wa.me/5511912345678' in p and '(11) 91234-5678' in p, out)
    check('FAQ: assinatura no cartão, sem Pix Automático', 'assinatura no cartão' in p and 'Pix Autom' not in p and 'Mercado Pago' in p)

    # ---------- Semanal: one-off Pix on our page ----------
    bia, bia_em, bia_id = signup('bia')
    s, _, p = req(bia, 'GET', '/planos')
    s, h, _ = req(bia, 'POST', '/planos/semanal/assinar', {'_csrf': csrf_of(p)})
    check('ligado: assinar vai para a confirmação', s == 303 and h['Location'] == '/pagamentos/semanal/dados', h.get('Location'))
    s, _, p = req(bia, 'GET', '/pagamentos/semanal/dados')
    check('confirmação: Mercado Pago, e-mail, sem campo de CPF', 'Mercado Pago' in p and bia_em in p and 'name="cpf"' not in p, s)
    s, loc, _ = buy(bia, 'semanal')
    check('gera o Pix e abre a nossa página', s == 303 and loc.startswith('/pagamentos/p/'), (s, loc))
    pid = loc.rsplit('/', 1)[1]; bpix = pix_of(pid)
    call = [c for c in state()['calls'] if c['path'] == '/v1/payments' and c['method'] == 'POST'][-1]
    check('Pix avulso: valor em reais, pix, nossa referência, e-mail, sem CPF, notificação', len(bpix) == 1 and bpix[0]['transaction_amount'] == 9.9 and call['body']['payment_method_id'] == 'pix'
          and call['body']['external_reference'] == pid and call['idem'] == pid and call['body']['payer'] == {'email': bia_em} and call['body']['description'] == 'Kukylink Pro Semanal'
          and call['body']['notification_url'] == BASE + '/pagamentos/webhook' and call['body']['date_of_expiration'].endswith('-03:00'), call)
    s, _, p = req(bia, 'GET', loc)
    qr = bpix[0]['point_of_interaction']['transaction_data']
    check('página: QR (data:), copia e cola e recarga sozinha', '<img src="data:image/png;base64,' in p and qr['qr_code'] in p and f'data-wait-src="/pagamentos/estado/{pid}"' in p, s)
    check('sem botão de simular para quem não é admin', 'Simular pagamento' not in p)
    s, _, p = req(bia, 'GET', '/painel')
    check('painel mostra o Pix esperando', 'billband pay' in p and loc in p)
    s, _, _ = req(signup('intrusa')[0], 'GET', loc)
    check('outra conta não vê a cobrança', s == 404, s)

    approve(bpix[0])
    cases = {'segredo errado': dict(secret='errado' * 8), 'assinatura errada': dict(sig='ts=%d,v1=%s' % (time.time() * 1000, 'a' * 64)), 'sem assinatura': dict(noSig=True),
             'sem data.id na query': dict(noQuery=True), 'ts de 11 minutos atrás': dict(ts=int(time.time() * 1000) - 11 * 60000), 'lixo': dict(sig='abc')}
    for name, kw in cases.items():
        s, b = send('payment', bpix[0]['id'], **kw)
        check(f'aviso com {name}: 401', s == 401, (s, b))
    os.rename(files['secret'], files['secret'] + '.bak')
    s, b = send('payment', bpix[0]['id'])
    os.rename(files['secret'] + '.bak', files['secret'])
    check('aviso sem arquivo de segredo: 401', s == 401, (s, b))
    s, _, _ = req(browser(), 'POST', '/pagamentos/webhook?data.id=1', {'type': 'payment', 'pad': 'x' * 40000}, form=False)
    check('corpo grande demais recusado', s == 413, s)
    check('nada foi aplicado antes da verificação', q('SELECT plan_kind FROM users WHERE id=?', bia_id)[0][0] is None)
    s, b = send('payment', '999999999')
    check('id que a API não conhece: 200 ignorado, sem erro', s == 200 and b.get('status') == 'ignorado', (s, b))
    s, b = send('chargebacks', 'xyz')
    check('tipo desconhecido: 200 ignorado', s == 200 and b.get('status') == 'ignorado', (s, b))
    s, b = send('payment', bpix[0]['id'], body={'type': 'payment', 'data': {'id': '1'}, 'status': 'approved', 'transaction_amount': 1})
    u = q('SELECT plan_kind, plan_until FROM users WHERE id=?', bia_id)[0]
    check('aviso válido: consulta a API e ativa o Semanal (o corpo não conta)', s == 200 and b.get('status') == 'pago' and u[0] == 'semanal' and abs(u[1] / 1000 - time.time() - 7 * 86400) < 120, (s, b, u))
    check('pedido pago pelo Mercado Pago', q("SELECT count(*) FROM orders WHERE user_id=? AND status='paid' AND by='mercadopago' AND gateway='mercadopago'", bia_id)[0][0] == 1)
    s, b = send('payment', bpix[0]['id'])
    s2, b2 = send('payment', bpix[0]['id'], rid='outra-entrega')
    check('evento repetido não reaplica', b.get('status') == 'repetido' and b2.get('status') == 'repetido' and until(bia_id) == u[1], (b, b2))
    check('Pro ativado avisa a pessoa', outbox(bia_em, '%Pro ativado%', 1) == 1)
    s, _, p = req(bia, 'GET', loc)
    check('pago: página agradece e fala da nota pelo suporte', 'Pix recebido' in p and 'Precisa de nota fiscal?' in p and '/suporte' in p)
    s, _, p = req(bia, 'GET', '/pagamentos')
    check('Meus pagamentos: linha da nota fiscal, sem CPF', 'Precisa de nota fiscal?' in p and 'CPF' not in p and 'pago' in p)

    # ---------- simulate: admin only, only against the mock ----------
    s, loc_a, _ = buy(ana, 'semanal'); apid = loc_a.rsplit('/', 1)[1]; apix = pix_of(apid)[0]
    s, _, p = req(ana, 'GET', loc_a)
    req(ana, 'POST', loc_a + '/simular', {'_csrf': csrf_of(p)})
    check('simular: pessoa comum não consegue', state()['payments'][str(apix['id'])]['status'] == 'pending')
    s, _, p = req(adm, 'GET', loc_a)
    check('admin vê o botão (modo teste + mock)', s == 200 and 'Simular pagamento (teste)' in p, s)
    open(files['mode'], 'w').write('producao\n')
    s, _, p2 = req(adm, 'GET', loc_a)
    check('modo producao: sem botão de simular', 'Simular pagamento' not in p2)
    open(files['mode'], 'w').write('teste\n')
    s, h, _ = req(adm, 'POST', loc_a + '/simular', {'_csrf': csrf_of(p)})
    for _ in range(20):
        if q('SELECT plan_kind FROM users WHERE id=?', ana_id)[0][0] == 'semanal': break
        time.sleep(0.25)
    check('admin simula: o aviso libera o plano', s == 303 and state()['payments'][str(apix['id'])]['status'] == 'approved'
          and q('SELECT plan_kind FROM users WHERE id=?', ana_id)[0][0] == 'semanal' and q('SELECT status FROM billing_payments WHERE id=?', apid)[0][0] == 'paid')

    # ---------- refund and dispute by notice ----------
    ua = until(ana_id)
    setp('payment', apix['id'], status='refunded')
    s, b = send('payment', apix['id'])
    check('payment refunded: devolvido, plano retirado, admin avisado', b.get('status') == 'devolvido' and q('SELECT status FROM billing_payments WHERE id=?', apid)[0][0] == 'refunded'
          and until(ana_id) <= ua - 6 * DAY and q("SELECT status FROM orders WHERE id=(SELECT order_id FROM billing_payments WHERE id=?)", apid)[0][0] == 'refunded'
          and outbox(EMAIL, '%pagamento devolvido%', 1) >= 1, b)
    setp('payment', bpix[0]['id'], status='in_mediation')
    s, b = send('payment', bpix[0]['id'])
    check('payment in_mediation: em contestação e admin avisado', b.get('status') == 'disputa' and outbox(EMAIL, '%contestado no banco%', 1) >= 1, b)

    # ---------- admin refunds a one-off Pix order: the API gives the money back ----------
    setp('payment', bpix[0]['id'], status='approved')
    q("UPDATE billing_payments SET status='paid' WHERE id=?", pid)  # back from the dispute, to test the admin button
    border = q('SELECT order_id FROM billing_payments WHERE id=?', pid)[0][0]
    s, _, p = req(adm, 'GET', '/admin/planos')
    req(adm, 'POST', f'/admin/planos/{border}/devolver', {'_csrf': csrf_of(p)})
    s, _, p = req(adm, 'GET', '/admin/planos')
    rf = [c for c in state()['calls'] if c['path'] == f"/v1/payments/{bpix[0]['id']}/refunds"]
    check('admin devolve: reembolso total pela API, corpo vazio e chave de idempotência', len(rf) == 1 and rf[0]['body'] == {} and re.match(r'^[0-9a-f-]{36}$', rf[0]['idem'] or '')
          and 'devolvido pelo Mercado Pago' in p, rf)
    # the API may ask for the amount: then the whole amount goes in reais
    mock('/_config', {'refundNeedsAmount': True})
    hel, _, hel_id = signup('helena')
    s, hl, _ = buy(hel, 'semanal'); hpix = pix_of(hl.rsplit('/', 1)[1])[0]; approve(hpix); send('payment', hpix['id'])
    horder = q('SELECT order_id FROM billing_payments WHERE user_id=?', hel_id)[0][0]
    s, _, p = req(adm, 'GET', '/admin/planos')
    req(adm, 'POST', f'/admin/planos/{horder}/devolver', {'_csrf': csrf_of(p)})
    rf = [c for c in state()['calls'] if c['path'] == f"/v1/payments/{hpix['id']}/refunds"]
    check('reembolso pede o valor: tenta de novo com o total em reais', len(rf) == 2 and rf[1]['body'] == {'amount': 9.9} and state()['payments'][str(hpix['id'])]['status'] == 'refunded', rf)
    mock('/_config', {'refundNeedsAmount': False})

    # ---------- Mensal: subscription through the hosted init_point ----------
    ca, ca_em, ca_id = signup('carla')
    s, loc, _ = buy(ca, 'mensal')
    cref = q('SELECT id FROM billing_payments WHERE user_id=?', ca_id)[0][0]
    pre = pre_of(cref)
    check('Mensal: vai para o init_point do Mercado Pago', s == 303 and loc == pre['init_point'] and loc.startswith('https://www.mercadopago.com.br/'), (s, loc))
    pc = [c for c in state()['calls'] if c['path'] == '/preapproval' and c['method'] == 'POST'][-1]['body']
    check('preapproval pendente, sem plano, amarrado ao nosso id', pc['reason'] == 'Kukylink Pro Mensal' and pc['external_reference'] == cref and pc['payer_email'] == ca_em and pc['status'] == 'pending'
          and pc['back_url'] == BASE + '/pagamentos/obrigado' and pc['auto_recurring'] == {'frequency': 1, 'frequency_type': 'months', 'transaction_amount': 14.9, 'currency_id': 'BRL'} and 'plan_id' not in pc, pc)
    check('nenhum dado de cartão nem CPF no pedido', not re.search(r'card|cpf|identification', json.dumps(pc), re.I))
    s, _, p = req(ca, 'GET', '/pagamentos/obrigado')
    check('página de obrigado com a nota pelo suporte', s == 200 and 'Precisa de nota fiscal?' in p and 'Mercado Pago' in p)
    s, _, p = req(ca, 'GET', '/pagamentos/p/' + cref)
    check('cobrança da assinatura: link para o init_point', pre['init_point'] in p and 'Pix Autom' not in p)
    setp('preapproval', pre['id'], status='authorized')
    s, b = send('subscription_preapproval', pre['id'])
    check('preapproval authorized sozinho não dá plano', b.get('status') == 'ignorado' and q('SELECT plan_kind FROM users WHERE id=?', ca_id)[0][0] is None, b)
    ch = charge(pre['id'])
    s, b = send('subscription_authorized_payment', ch['authorized_payment'])
    uc = until(ca_id)
    check('authorized_payment aprovado: Pro Mensal e assinatura ativa', b.get('status') == 'pago' and q('SELECT plan_kind FROM users WHERE id=?', ca_id)[0][0] == 'mensal'
          and q('SELECT status, gw_sub, mode FROM subscriptions WHERE user_id=?', ca_id)[0] == ('active', pre['id'], 'auto') and abs(uc / 1000 - time.time() - 30 * 86400) < 120, b)
    s, b = send('subscription_authorized_payment', ch['authorized_payment'], rid='de-novo')
    s2, b2 = send('payment', ch['payment'])
    check('a mesma cobrança por outro caminho não concede em dobro', b.get('status') == 'repetido' and b2.get('status') == 'repetido' and until(ca_id) == uc, (b, b2))
    ch2 = charge(pre['id'])
    s, b = send('payment', ch2['payment'])
    s2, b2 = send('subscription_authorized_payment', ch2['authorized_payment'])
    check('renovação: nova cobrança soma 30 dias, uma vez só', b.get('status') == 'pago' and b2.get('status') == 'repetido' and until(ca_id) - uc == 30 * DAY
          and q("SELECT count(*) FROM orders WHERE user_id=? AND status='paid' AND gateway='mercadopago'", ca_id)[0][0] == 2, (b, b2))
    s, _, p = req(ca, 'GET', '/pagamentos')
    check('Meus pagamentos: assinatura no cartão e cancelar', 'cartão' in p and 'Cancelar assinatura' in p and 'Pix Autom' not in p)

    # ---------- a charge fails with the plan running: grace + reminders ----------
    T0 = (int(time.time() * 1000) // DAY + 1) * DAY + 15 * 3600000  # tomorrow 12:00 in Brasília
    set_clock(T0)
    q('UPDATE users SET plan_until=? WHERE id=?', T0 + 3600000, ca_id)  # the paid month ends now, as in a real cycle
    ch3 = charge(pre['id'], 'rejected')
    s, b = send('subscription_authorized_payment', ch3['authorized_payment'])
    check('cobrança recusada marca a assinatura como atrasada', b.get('status') == 'vencido' and q('SELECT status FROM subscriptions WHERE user_id=?', ca_id)[0][0] == 'overdue', b)
    check('carência de 7 dias no Pro', until(ca_id) == T0 + 7 * DAY)
    ref1 = q('SELECT overdue_ref FROM subscriptions WHERE user_id=?', ca_id)[0][0]
    set_clock(T0 + DAY)
    ch4 = charge(pre['id'], 'rejected', retry=2)
    s, b = send('subscription_authorized_payment', ch4['authorized_payment'])
    check('nova tentativa do Mercado Pago não estica a carência nem zera os lembretes', until(ca_id) == T0 + 7 * DAY and q('SELECT overdue_ref FROM subscriptions WHERE user_id=?', ca_id)[0][0] == ref1, b)
    set_clock(T0)
    r = tick()
    check('lembrete da Drippy sai', {'uid': ca_id, 'kind': 'overdue'} in r.get('sent', []) and outbox(ca_em, '%a cobrança não passou%') == 1, r)
    m = mails(ca_em)
    check('texto do lembrete com o botão Pagar', m and 'cobrança da sua assinatura não passou' in m[-1] and '/pagamentos/p/' in m[-1], m[-1:])
    s, _, p = req(ca, 'GET', '/painel')
    check('painel: faixa laranja para pagar', 'billband pay' in p and 'cobrança do seu plano não passou' in p)
    s, _, p = req(ca, 'GET', re.search(r'href="(/pagamentos/p/[^"]+)"', p.split('billband pay')[1]).group(1))
    check('página da cobrança atrasada fala do cartão e do Pix', 'cobrança desta assinatura não passou' in p and 'pague um período por Pix' in p)
    r = tick()
    check('no máximo 1 lembrete por dia', not r.get('sent') and outbox(ca_em, '%cobrança%') == 1, r)
    set_clock(T0 + DAY); r = tick()
    check('dia seguinte: ainda não repete', not r.get('sent'), r)
    set_clock(T0 + 3 * DAY); r = tick()
    check('3 dias depois: segundo lembrete', outbox(ca_em, '%lembrete da cobrança%') == 1, r)
    set_clock(T0 + 7 * DAY); r = tick()
    check('fim da carência: voltou para o Free', outbox(ca_em, '%voltou para o Free%') == 1, r)
    cc = [c for c in state()['calls'] if c['method'] == 'PUT' and c['path'] == '/preapproval/' + pre['id']]
    check('assinatura cancelada no Mercado Pago com {status: cancelled}', q('SELECT status FROM subscriptions WHERE user_id=?', ca_id)[0][0] == 'canceled'
          and {'status': 'cancelled'} in [c['body'] for c in cc], cc)
    set_clock(T0 + 10 * DAY); r = tick()
    check('no máximo 3 por cobrança', q("SELECT count(*) FROM reminders WHERE user_id=? AND kind='overdue'", ca_id)[0][0] == 3 and not r.get('sent'), r)
    set_clock(T0 + 11 * DAY - 9 * 3600000)  # 03:00 in Brasília
    r = tick()
    check('fora das 9h às 21h nada sai', r.get('skipped') == 'fora do horário', r)

    # ---------- the first charge is declined: Mercado Pago retries, nothing is canceled or chased ----------
    dani, _, dani_id = signup('dani')
    buy(dani, 'mensal'); dref = q('SELECT id FROM billing_payments WHERE user_id=?', dani_id)[0][0]; dpre = pre_of(dref)
    s, b = send('subscription_authorized_payment', charge(dpre['id'], 'rejected')['authorized_payment'])
    time.sleep(0.5)
    check('primeira cobrança recusada: continua pendente, sem cancelar nem plano', b.get('status') == 'aguardando' and q('SELECT status FROM subscriptions WHERE user_id=?', dani_id)[0][0] == 'pending'
          and until(dani_id) is None and state()['preapprovals'][dpre['id']]['status'] == 'pending', b)
    tick()
    s, _, p = req(dani, 'GET', '/painel')
    check('sem lembrete nem faixa de cobrança', q('SELECT count(*) FROM reminders WHERE user_id=?', dani_id)[0][0] == 0 and 'billband pay' not in p)
    s, b = send('subscription_authorized_payment', charge(dpre['id'], 'approved', retry=2)['authorized_payment'])
    check('a retentativa aprovada ativa a assinatura', b.get('status') == 'pago' and q('SELECT status FROM subscriptions WHERE user_id=?', dani_id)[0][0] == 'active'
          and q('SELECT plan_kind FROM users WHERE id=?', dani_id)[0][0] == 'mensal', b)
    dora, _, dora_id = signup('dora')
    buy(dora, 'mensal'); doref = q('SELECT id FROM billing_payments WHERE user_id=?', dora_id)[0][0]; dopre = pre_of(doref)
    send('subscription_authorized_payment', charge(dopre['id'], 'rejected')['authorized_payment'])
    setp('preapproval', dopre['id'], status='cancelled')
    s, b = send('subscription_preapproval', dopre['id'])
    check('Mercado Pago cancela depois das recusas: assinatura encerrada, sem plano', b.get('status') == 'cancelado' and q('SELECT status FROM subscriptions WHERE user_id=?', dora_id)[0][0] == 'canceled'
          and until(dora_id) is None, b)

    # ---------- canceled by the person at Mercado Pago, and our own cancel ----------
    eva, _, eva_id = signup('eva')
    buy(eva, 'mensal'); eref = q('SELECT id FROM billing_payments WHERE user_id=?', eva_id)[0][0]; epre = pre_of(eref)
    setp('preapproval', epre['id'], status='authorized')
    s, b = send('subscription_authorized_payment', charge(epre['id'])['authorized_payment'])
    check('Eva paga a primeira cobrança', b.get('status') == 'pago' and q("SELECT count(*) FROM orders WHERE user_id=? AND status='paid'", eva_id)[0][0] == 1, b)
    setp('preapproval', epre['id'], status='cancelled')
    s, b = send('subscription_preapproval', epre['id'])
    s2, _, p = req(eva, 'GET', '/pagamentos')
    check('preapproval cancelled encerra a assinatura', b.get('status') == 'cancelado' and q('SELECT status FROM subscriptions WHERE user_id=?', eva_id)[0][0] == 'canceled'
          and 'Nenhuma assinatura ativa' in p, b)
    lia, _, lia_id = signup('lia')
    buy(lia, 'mensal'); lref = q('SELECT id FROM billing_payments WHERE user_id=?', lia_id)[0][0]; lpre = pre_of(lref)
    send('subscription_authorized_payment', charge(lpre['id'])['authorized_payment'])
    s, _, p = req(lia, 'GET', '/pagamentos')
    s, h, _ = req(lia, 'POST', '/pagamentos/assinatura/cancelar', {'_csrf': csrf_of(p)})
    s2, _, p = req(lia, 'GET', '/pagamentos')
    check('cancelar em Meus pagamentos: cancela no Mercado Pago e aqui', state()['preapprovals'][lpre['id']]['status'] == 'cancelled' and 'Nenhuma assinatura ativa' in p and until(lia_id) > time.time() * 1000)
    ghost = stray_pix('nao-existe-aqui', 9.9); approve(ghost)
    s, b = send('payment', ghost['id'])
    check('pagamento sem dono fica guardado', b.get('status') == 'guardado' and q('SELECT count(*) FROM billing_pending')[0][0] == 1, b)

    # ---------- the amount read back does not match the plan: nothing is given ----------
    gus, gus_em, gus_id = signup('gus')
    s, gl, _ = buy(gus, 'semanal'); gp = pix_of(gl.rsplit('/', 1)[1])[0]
    setp('payment', gp['id'], status='approved', transaction_amount=1.0)
    s, b = send('payment', gp['id'])
    check('valor divergente: estado erro, sem plano, admin avisado', b.get('status') == 'erro' and q('SELECT plan_kind FROM users WHERE id=?', gus_id)[0][0] is None
          and q('SELECT status FROM billing_payments WHERE gw_payment=?', gp['id'])[0][0] == 'erro' and outbox(EMAIL, '%Mercado Pago para devolver%', 1) >= 1, b)

    # ---------- paid, but the plan can't be given (Infinito sold out meanwhile) ----------
    gil, gil_em, gil_id = signup('gil')
    s, gloc, _ = buy(gil, 'infinito'); gpix = pix_of(gloc.rsplit('/', 1)[1])[0]
    check('Infinito: Pix avulso', gpix['transaction_amount'] == 299.9 and gpix['description'] == 'Kukylink Infinito', gpix)
    q("INSERT INTO settings(key,value) VALUES('infinito_sold','5') ON CONFLICT(key) DO UPDATE SET value='5'")
    approve(gpix)
    s, b = send('payment', gpix['id'])
    check('Infinito esgotado: estado erro, sem plano', b.get('status') == 'erro' and q('SELECT lifetime FROM users WHERE id=?', gil_id)[0][0] == 0
          and q('SELECT status FROM billing_payments WHERE gw_payment=?', gpix['id'])[0][0] == 'erro', b)
    s, _, p = req(gil, 'GET', gloc)
    check('pessoa vê que o valor volta', 'vamos devolver' in p and 'devolver o valor inteiro' in p)
    s, b = send('payment', gpix['id'])
    check('erro não é reaplicado', b.get('status') == 'repetido')
    q("UPDATE settings SET value='0' WHERE key='infinito_sold'")

    # ---------- subscriptions refused: one-off Pix for the cycle ----------
    mock('/_config', {'noSemi': True})
    n_pre = len(state()['preapprovals'])
    sol, _, sol_id = signup('sol')
    s, sloc, _ = buy(sol, 'semestral')
    sp = pix_of(sloc.rsplit('/', 1)[1]) if sloc.startswith('/pagamentos/p/') else []
    tried = [c for c in state()['calls'] if c['path'] == '/preapproval' and c['body'].get('auto_recurring', {}).get('frequency') == 6]
    s2, _, p = req(sol, 'GET', sloc) if sp else (0, 0, '')
    check('Semestral não aceito (6 meses): cai para Pix avulso do período', s == 303 and len(sp) == 1 and sp[0]['transaction_amount'] == 69.9 and len(tried) == 1
          and len(state()['preapprovals']) == n_pre and 'renovação automática ainda não está liberada' in p and not q('SELECT count(*) FROM subscriptions WHERE user_id=?', sol_id)[0][0], (s, sloc))
    mock('/_config', {'noSemi': False, 'unverified': True})
    hugo, _, hugo_id = signup('hugo')
    s, hloc, _ = buy(hugo, 'anual')
    hp = pix_of(hloc.rsplit('/', 1)[1]) if hloc.startswith('/pagamentos/p/') else []
    s2, _, p = req(hugo, 'GET', hloc) if hp else (0, 0, '')
    check('conta não verificada para assinaturas: cai para Pix avulso do Anual', s == 303 and len(hp) == 1 and hp[0]['transaction_amount'] == 119.9 and len(state()['preapprovals']) == n_pre
          and 'renovação automática ainda não está liberada' in p and not q('SELECT count(*) FROM subscriptions WHERE user_id=?', hugo_id)[0][0], (s, hloc))
    mock('/_config', {'unverified': False})

    # ---------- the API asks for the CPF: asked once, sent only to Mercado Pago, never stored ----------
    mock('/_config', {'needDoc': True})
    cpf, cpf_em, cpf_id = signup('cesar')
    s, loc_, body = buy(cpf, 'semanal')
    check('API pediu o documento: a página pede o CPF', s == 400 and 'name="cpf"' in body and 'não guardamos' in body and not q('SELECT count(*) FROM billing_payments WHERE user_id=? AND qr_payload IS NOT NULL', cpf_id)[0][0], (s, body[:200]))
    s, loc_, body = buy(cpf, 'semanal', cpf='111.111.111-11')
    check('CPF inválido é recusado aqui mesmo', s == 400 and 'CPF não parece certo' in body and not any(c['body'].get('payer', {}).get('identification') for c in state()['calls'] if c['path'] == '/v1/payments'))
    s, loc_, body = buy(cpf, 'semanal', cpf=CPF)
    cp = pix_of(loc_.rsplit('/', 1)[1]) if loc_.startswith('/pagamentos/p/') else []
    check('com o CPF: o Pix é gerado e o CPF só vai para o Mercado Pago', s == 303 and len(cp) == 1 and cp[0]['payer'].get('identification') == {'type': 'CPF', 'number': CPF_D}, (s, body[:200]))
    approve(cp[0]); send('payment', cp[0]['id'])
    mock('/_config', {'needDoc': False})
    c = sqlite3.connect(DB, timeout=10); dump = '\n'.join(c.iterdump()); c.close()
    logs = ''
    try: logs = open(os.path.join(KD, 'srv.log'), errors='replace').read()
    except FileNotFoundError: pass
    check('CPF não está em nenhuma tabela, no log do servidor nem no e-mail', CPF_D not in dump and CPF not in dump and CPF_D not in logs and CPF not in logs
          and not any(CPF_D in x or CPF in x for x in mails(cpf_em)), len(dump))

    # ---------- gateway orders on the admin page ----------
    ivo, _, ivo_id = signup('ivo')
    s, iloc, _ = buy(ivo, 'semanal')
    iorder = q("SELECT id, txid FROM orders WHERE user_id=? AND status='pending' AND gateway='mercadopago'", ivo_id)[0]
    s, _, p = req(adm, 'GET', '/admin/planos')
    check('pedido do Mercado Pago não aparece para confirmar à mão', iorder[1] not in p.split('Últimos pagamentos')[0] and 'Mercado Pago</span>' in p)
    req(adm, 'POST', f'/admin/planos/{iorder[0]}/confirmar', {'_csrf': csrf_of(p)})
    s, _, p2 = req(adm, 'GET', '/admin/planos')
    check('confirmar à mão é recusado', q('SELECT status FROM orders WHERE id=?', iorder[0])[0][0] == 'pending' and 'Mercado Pago: ele se confirma sozinho' in p2)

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
    rc, out = admin_cmd('mercadopago', 'off')
    s, _, p = req(ivo, 'GET', '/planos')
    s, h, _ = req(ivo, 'POST', '/planos/mensal/assinar', {'_csrf': csrf_of(p)})
    check('mercadopago off: volta o Pix manual', rc == 0 and s == 303 and '/planos/pedido/' in h.get('Location', ''), (out, h.get('Location')))
finally:
    for pr_ in procs: pr_.terminate()

print('\n' + ('TUDO OK' if not fails() else f'{fails()} FALHA(S)'))
sys.exit(1 if fails() else 0)
