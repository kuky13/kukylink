"""Plan level in the header and friendly (Drippy) notices: the Free badge, Pro given by the admin shows "Pro · até dd/mm",
the order history in the plan card, the renewal strip near the end, and the "plano Pro ativado" e-mail rendered in
Drippy's voice (her picture, no security line) while security e-mails stay as they were.
Usage: python3 -I test/e2e_nivel.py BASE ADMIN_EMAIL ADMIN_PASSWORD DB_PATH SMTP_PORT MAILBOX_FILE (test/smtp_sink.py)"""
import email, email.policy, json, os, re, sqlite3, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(__file__))
from e2e_lib import check, fails, browser, req as _req, csrf_of

BASE, EMAIL, PW, DB, SMTP_PORT, BOX = sys.argv[1:7]
req = lambda op, m, p, d=None: _req(BASE, op, m, p, d)
db = lambda: sqlite3.connect(DB)
ADULT = {'nascimento': '1990-01-01', 'maior': '1', 'termos': '1'}
DASHES = (chr(0x2014), chr(0x2013))

adm = browser(); req(adm, 'POST', '/entrar', {'email': EMAIL, 'senha': PW})
s, _, p = req(adm, 'GET', '/painel')
check('admin vê selo Admin no topo', 'tierchip t-admin' in p and '>Admin</a>' in p, s)
check('menu de quem está logado tem Planos', '<a href="/planos">Planos</a>' in p.split('</nav>')[0])
req(adm, 'POST', '/admin/canais', {'_csrf': csrf_of(p), 'smtp_host': '127.0.0.1', 'smtp_port': SMTP_PORT, 'smtp_user': 'kukylink@test.local', 'smtp_pass': 'x', 'smtp_from': 'Kukylink <kukylink@test.local>'})

def invite():
    s, _, p = req(adm, 'GET', '/admin'); req(adm, 'POST', '/admin/convites', {'_csrf': csrf_of(p), 'usos': '1'})
    return re.findall(r'convite=([A-Z2-9]{4}-[A-Z2-9]{4})', req(adm, 'GET', '/admin')[2])[-1]

u = browser(); mail = f'nivel{int(time.time())}@test.local'
req(u, 'POST', '/criar-conta', {'convite': invite(), 'nome': 'Lia Teste', 'email': mail, 'senha': 'senhaforte123', **ADULT})
uid = db().execute('SELECT id FROM users WHERE email=?', (mail,)).fetchone()[0]
s, _, p = req(u, 'GET', '/painel')
check('conta nova vê selo Free', 'tierchip t-free' in p and 'href="/painel#plano"' in p, s)
check('cartão do plano tem a âncora #plano', 'id="plano"' in p)
check('sem pedidos, sem histórico', 'Meus pedidos' not in p)

# an order (stays pending) feeds the history
req(u, 'POST', '/planos/mensal/assinar', {'_csrf': csrf_of(p)})
s, _, p = req(u, 'GET', '/painel')
check('histórico de pedidos aparece', 'Meus pedidos (1)' in p and 'Mensal' in p and 'R$\xa014,90' in p and 'aguardando o Pix' in p, p[:200])

# admin gives Pro
open(BOX, 'a').close(); before = sum(1 for _ in open(BOX))
s, _, p = req(adm, 'GET', '/admin/planos')
req(adm, 'POST', '/admin/planos/dar', {'_csrf': csrf_of(p), 'email': mail, 'plano': 'mensal'})
s, _, p = req(u, 'GET', '/painel')
check('selo vira Pro com a data', re.search(r'tierchip t-pro[^>]*>Pro<span class="tc-x">· até \d\d/\d\d</span>', p) is not None, re.findall(r'<a class="tierchip.*?</a>', p))
check('com 30 dias, sem faixa de renovar', 'renewbar' not in p)

# near the end: 2 days left
c = db(); c.execute('UPDATE users SET plan_until=? WHERE id=?', (int(time.time() * 1000 + 2 * 86400e3 - 60e3), uid)); c.commit()
s, _, p = req(u, 'GET', '/painel')
check('faltando 2 dias aparece a faixa', 'class="renewbar"' in p and 'Seu Pro vence em 2 dias' in p and '<b>Renovar</b>' in p, s)

# Infinito badge
c.execute("UPDATE users SET lifetime=1, plan_kind='infinito' WHERE id=?", (uid,)); c.commit()
s, _, p = req(u, 'GET', '/painel')
check('selo Infinito dourado', 'tierchip t-inf' in p and 'Infinito ✦' in p)
c.execute("UPDATE users SET lifetime=0, plan_kind='mensal' WHERE id=?", (uid,)); c.commit()

def mails():
    out = []
    for line in list(open(BOX))[before:]:
        m = json.loads(line)
        if mail in m['to']:
            msg = email.message_from_string(m['data'], policy=email.policy.default)
            h = msg.get_body(('html',)); t = msg.get_body(('plain',))
            out.append((str(msg['subject']), h.get_content() if h else '', t.get_content() if t else ''))
    return out
def wait(f):
    for _ in range(40):
        got = [x for x in mails() if f(x[0])]
        if got: return got
        time.sleep(0.25)
    return []

# the "plano Pro ativado" e-mail reached the sink in Drippy's voice
got = wait(lambda sj: 'Pro ativado' in sj)
check('e-mail de plano ativado chegou', bool(got), [x[0] for x in mails()])
if got:
    subj, h, t = got[0]
    check('e-mail drippy tem a imagem da Drippy', '/static/mail/drippy-' in h and 'alt="Drippy"' in h, h[:300])
    check('e-mail drippy sem a palavra segurança', 'segurança' not in h.lower() and 'segurança' not in t.lower(), [l for l in h.split('\n') if 'seguran' in l.lower()][:3])
    check('e-mail drippy com saudação, assinatura e botão', 'Oi, Lia!' in h and 'Drippy 🐝' in h and 'Ver meu plano' in h and '/painel#plano' in h)
    check('rodapé com preferências', 'Você recebe isso porque tem conta no Kukylink' in h and 'Preferências' in h)
    check('sem travessão nem meia-risca', not any(d in h + t for d in DASHES))
    open(os.path.join(os.path.dirname(BOX), 'email_drippy.html'), 'w').write(h)

# a security e-mail stays sober (password change)
s, _, p = req(u, 'GET', '/painel')
req(u, 'POST', '/painel/senha', {'_csrf': csrf_of(p), 'atual': 'senhaforte123', 'nova': 'senhaforte456'})
sec = wait(lambda sj: 'senha' in sj.lower())
check('e-mail de segurança chegou', bool(sec), [x[0] for x in mails()])
if sec:
    check('e-mail de segurança continua sóbrio', 'e-mail automático de segurança' in sec[0][1] and 'alt="Drippy"' not in sec[0][1] and 'Ver a segurança da conta' in sec[0][1])
    open(os.path.join(os.path.dirname(BOX), 'email_seguranca.html'), 'w').write(sec[0][1])

# the pictures are served and small
for f in ('drippy-sorriso.jpg', 'drippy-coracao.jpg'):
    r = urllib.request.urlopen(BASE + '/static/mail/' + f, timeout=10); b = r.read()
    check(f'{f} servida e menor que 40 KB', r.status == 200 and b[:2] == b'\xff\xd8' and len(b) < 40000, len(b))

print('falhas:', fails()); sys.exit(1 if fails() else 0)
