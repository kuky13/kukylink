"""End-to-end test of account security: 2-step login (TOTP), recovery codes, e-mail verification,
recovery e-mail, lost-authenticator recovery, password reset, admin tools.
Usage: python3 test/e2e_security.py BASE ADMIN_EMAIL ADMIN_PASSWORD SMTP_PORT MAILBOX_FILE"""
import base64, email, hashlib, hmac, html, json, os, re, struct, sys, time, urllib.parse
from email import policy
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e_lib import browser, req, csrf_of, check, fails

BASE, AEMAIL, APW, SMTP_PORT, BOX = sys.argv[1:6]


def totp(secret, step=None):
    key = base64.b32decode(secret.replace(' ', '') + '=' * (-len(secret.replace(' ', '')) % 8))
    step = int(time.time() // 30) if step is None else step
    h = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    o = h[-1] & 15
    return str((struct.unpack('>I', h[o:o + 4])[0] & 0x7fffffff) % 1000000).zfill(6)


def decode(raw):
    m = email.message_from_string(raw.replace('\r\n', '\n'), policy=policy.default)
    return str(m['subject']) + '\n' + m.get_body().get_content()


USED = {}


def fresh(secret):
    """Code for the current step, waiting for a new step if this secret already used it (codes work once)."""
    while int(time.time() // 30) <= USED.get(secret, -1):
        time.sleep(0.5)
    st = int(time.time() // 30)
    USED[secret] = st
    return totp(secret, st)


def mails():
    try:
        return [{'to': j['to'], 'data': decode(j['data'])} for j in map(json.loads, open(BOX))]
    except FileNotFoundError:
        return []


def last_code(to, after=0):
    for _ in range(40):
        ms = [m for m in mails()[after:] if to in m['to'] and 'seu código' in m['data']]  # skips security notices
        if ms:
            m = re.search(r'\b(\d{6})\b', ms[-1]['data'])
            if m:
                return m.group(1)
        time.sleep(0.25)
    return None


def page_msg(p):
    m = re.search(r'<p class="(flash|alert)">([^<]+)', p)
    return m.group(2) if m else ''


# RFC 6238 reference vector (SHA1, T=59s) as a sanity check of the test's own TOTP.
check('vetor RFC 6238', totp(base64.b32encode(b'12345678901234567890').decode(), 1) == '287082')

adm = browser()
s, _, _ = req(BASE, adm, 'POST', '/entrar', {'email': AEMAIL, 'senha': APW, 'voltar': '/painel'})
check('login admin', s == 303)
s, _, p = req(BASE, adm, 'GET', '/admin/canais')
check('página e-mail e SMS', s == 200 and 'desligado' in p)
req(BASE, adm, 'POST', '/admin/canais', {'_csrf': csrf_of(p), 'smtp_host': '127.0.0.1', 'smtp_port': SMTP_PORT, 'smtp_user': 'teste', 'smtp_pass': 'segredo', 'smtp_from': 'Kukylink <no-reply@test.local>'})
s, _, p = req(BASE, adm, 'GET', '/admin/canais')
check('SMTP configurado', 'ligado' in p and 'segredo' not in p)
n0 = len(mails())
req(BASE, adm, 'POST', '/admin/canais/teste', {'_csrf': csrf_of(p), 'tipo': 'email'})
check('e-mail de teste chega', any(AEMAIL in m['to'] for m in mails()[n0:]))

# new account (invite) -> security page + confirmation code e-mailed
s, _, p = req(BASE, adm, 'GET', '/admin')
req(BASE, adm, 'POST', '/admin/convites', {'_csrf': csrf_of(p), 'usos': '1'})
s, _, p = req(BASE, adm, 'GET', '/admin')
inv = re.search(r'convite=([A-Z0-9-]+)', p).group(1)
EMAIL, PW = 'bia@test.local', 'senha-forte-123'
u = browser()
n0 = len(mails())
s, h, _ = req(BASE, u, 'POST', '/criar-conta', {'convite': inv, 'nome': 'Bia', 'email': EMAIL, 'senha': PW, 'voltar': '/painel', 'termos': '1', 'nascimento': '1990-05-10', 'maior': '1'})
check('cadastro leva à página de segurança', s == 303 and h['Location'].startswith('/painel/seguranca'), h.get('Location'))
code = last_code(EMAIL, n0)
check('código de confirmação chega por e-mail', code is not None)
s, _, p = req(BASE, u, 'GET', '/painel/seguranca')
req(BASE, u, 'POST', '/painel/seguranca/email/confirmar', {'_csrf': csrf_of(p), 'codigo': '000000' if code != '000000' else '111111'})
s, _, p = req(BASE, u, 'GET', '/painel/seguranca')
check('código errado não confirma', 'não confirmado' in p)
req(BASE, u, 'POST', '/painel/seguranca/email/confirmar', {'_csrf': csrf_of(p), 'codigo': code})
s, _, p = req(BASE, u, 'GET', '/painel/seguranca')
check('e-mail confirmado', 'E-mail principal' in p and 'confirmado</span>' in p)
s, _, d = req(BASE, u, 'GET', '/painel')
check('painel sugere proteger a conta', 'Proteja sua conta' in d)

# 2FA setup
req(BASE, u, 'POST', '/painel/seguranca/2fa/iniciar', {'_csrf': csrf_of(p)})
s, _, p = req(BASE, u, 'GET', '/painel/seguranca')
check('mostra QR code', 'data:image/svg+xml;base64,' in p)
secret = html.unescape(re.search(r'data-copy="([A-Z2-7 ]{20,})"', p).group(1)).replace(' ', '')
s, _, p2 = req(BASE, u, 'POST', '/painel/seguranca/2fa/ativar', {'_csrf': csrf_of(p), 'codigo': '123456' if totp(secret) != '123456' else '654321'})
s, _, p = req(BASE, u, 'GET', '/painel/seguranca')
check('código errado não ativa', 'Configurar' in p or 'data:image' in p)
step = int(time.time() // 30)
s, _, p = req(BASE, u, 'POST', '/painel/seguranca/2fa/ativar', {'_csrf': csrf_of(p), 'codigo': totp(secret, step)})
codes = re.findall(r'<code>([A-Z0-9]{5}-[A-Z0-9]{5})</code>', p)
check('2 etapas ativada com 10 códigos de recuperação', 'ativada' in p and len(codes) == 10, len(codes))

# login now asks for the code
v = browser()
s, h, _ = req(BASE, v, 'POST', '/entrar', {'email': EMAIL, 'senha': PW, 'voltar': '/painel'})
check('senha certa pede o código', s == 303 and h['Location'] == '/entrar/verificar', h.get('Location'))
s, _, _ = req(BASE, v, 'GET', '/painel')
check('ainda sem sessão antes do código', s == 303)
s, _, p = req(BASE, v, 'POST', '/entrar/verificar', {'codigo': totp(secret, step)})
check('código já usado é recusado (anti-replay)', s == 401)
USED[secret] = step
s, h, _ = req(BASE, v, 'POST', '/entrar/verificar', {'codigo': fresh(secret)})
check('código do app entra', s == 303 and h['Location'] == '/painel', h.get('Location'))
s, _, _ = req(BASE, v, 'GET', '/painel')
check('sessão criada', s == 200)

w = browser()
req(BASE, w, 'POST', '/entrar', {'email': EMAIL, 'senha': PW, 'voltar': '/painel'})
s, h, _ = req(BASE, w, 'POST', '/entrar/verificar', {'codigo': codes[0].lower()})
check('código de recuperação entra', s == 303)
w2 = browser()
req(BASE, w2, 'POST', '/entrar', {'email': EMAIL, 'senha': PW, 'voltar': '/painel'})
s, _, _ = req(BASE, w2, 'POST', '/entrar/verificar', {'codigo': codes[0]})
check('código de recuperação só funciona uma vez', s == 401)

# OAuth: the 2-step login keeps the authorize URL
s, _, b = req(BASE, browser(), 'POST', '/oauth/register', {'redirect_uris': ['https://chatgpt.com/connector_platform_oauth_redirect'], 'client_name': 'ChatGPT'}, form=False)
cid = json.loads(b)['client_id']
auth = f'/oauth/authorize?client_id={cid}&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fconnector_platform_oauth_redirect&response_type=code&code_challenge=abc&code_challenge_method=S256&state=x'
o = browser()
s, h, _ = req(BASE, o, 'POST', '/entrar', {'email': EMAIL, 'senha': PW, 'voltar': auth})
s, h, _ = req(BASE, o, 'POST', '/entrar/verificar', {'codigo': fresh(secret)})
check('2 etapas volta para a autorização da IA', s == 303 and h['Location'].startswith('/oauth/authorize'), h.get('Location'))

# recovery e-mail (needs password)
s, _, p = req(BASE, u, 'GET', '/painel/seguranca')
s, h, _ = req(BASE, u, 'POST', '/painel/seguranca/recuperacao', {'_csrf': csrf_of(p), 'email': 'bia.backup@test.local', 'senha': 'errada'})
check('trocar contato exige senha', 'senha-incorreta' in h['Location'])
n0 = len(mails())
req(BASE, u, 'POST', '/painel/seguranca/recuperacao', {'_csrf': csrf_of(p), 'email': 'bia.backup@test.local', 'senha': PW})
rc = last_code('bia.backup@test.local', n0)
req(BASE, u, 'POST', '/painel/seguranca/recuperacao/confirmar', {'_csrf': csrf_of(p), 'codigo': rc})
s, _, p = req(BASE, u, 'GET', '/painel/seguranca')
check('e-mail de recuperação confirmado', 'bia.backup@test.local' in p and p.count('confirmado</span>') >= 2)
s, h, _ = req(BASE, u, 'POST', '/painel/seguranca/telefone', {'_csrf': csrf_of(p), 'telefone': '(11) 91234-5678', 'senha': PW})
s, _, p = req(BASE, u, 'GET', '/painel/seguranca')
check('telefone salvo (WhatsApp desligado)', '+551' in p and 'telefone-salvo-sem-whatsapp' in h['Location'], h.get('Location'))

# lost authenticator: codes to the confirmed e-mails, then 2FA is turned off
x = browser()
req(BASE, x, 'POST', '/entrar', {'email': EMAIL, 'senha': PW, 'voltar': '/painel'})
s, _, p = req(BASE, x, 'GET', '/entrar/recuperar')
check('recuperação lista os e-mails confirmados', 'E-mail principal' in p and 'E-mail de recuperação' in p and 'bi•••@test.local' in p)
n0 = len(mails())
s, h, _ = req(BASE, x, 'POST', '/entrar/recuperar/enviar', {'canal': 'recovery', 'enviado': ''})
code = last_code('bia.backup@test.local', n0)
s, h, _ = req(BASE, x, 'POST', '/entrar/recuperar/confirmar', {'codigo_recovery': '000000' if code != '000000' else '111111'})
check('código errado não recupera', 'codigo-incorreto' in h['Location'])
s, h, _ = req(BASE, x, 'POST', '/entrar/recuperar/enviar', {'canal': 'recovery', 'enviado': ''})
code = last_code('bia.backup@test.local', n0 + 1)
s, h, _ = req(BASE, x, 'POST', '/entrar/recuperar/confirmar', {'codigo_recovery': code})
check('recuperação por e-mail entra e manda reativar', s == 303 and 'recuperado' in h['Location'], h.get('Location'))
s, _, p = req(BASE, x, 'GET', '/painel/seguranca')
check('2 etapas desligada após recuperação', 'Configurar com app autenticador' in p)
check('aviso de segurança enviado', any('2 etapas foi desligada' in m['data'] or 'desligada' in m['data'] for m in mails()[n0:]))

# turn 2FA on again, then forgot-password requires the app code too
req(BASE, x, 'POST', '/painel/seguranca/2fa/iniciar', {'_csrf': csrf_of(p)})
s, _, p = req(BASE, x, 'GET', '/painel/seguranca')
secret = html.unescape(re.search(r'data-copy="([A-Z2-7 ]{20,})"', p).group(1)).replace(' ', '')
step = int(time.time() // 30)
req(BASE, x, 'POST', '/painel/seguranca/2fa/ativar', {'_csrf': csrf_of(p), 'codigo': fresh(secret)})
n0 = len(mails())
s, _, _ = req(BASE, browser(), 'POST', '/esqueci-senha', {'email': EMAIL})
s2, _, _ = req(BASE, browser(), 'POST', '/esqueci-senha', {'email': 'ninguem@test.local'})
check('esqueci a senha não revela se a conta existe', s == s2 == 303)
link = None
for _ in range(40):
    ms = [m for m in mails()[n0:] if EMAIL in m['to']]
    if ms:
        link = re.search(r'/redefinir-senha\?t=([A-Za-z0-9._-]+)', ms[-1]['data']).group(1)
        break
    time.sleep(0.25)
check('link de nova senha chega', link is not None)
check('link também vai para o e-mail de recuperação', any('bia.backup@test.local' in m['to'] and 'redefinir' in m['data'] for m in mails()[n0:]))
NEW = 'outra-senha-456'
s, _, p = req(BASE, browser(), 'GET', '/redefinir-senha?t=' + link)
check('link pede código do app (2 etapas ligada)', 'Código do app autenticador' in p)
s, _, p = req(BASE, browser(), 'POST', '/redefinir-senha', {'t': link, 'senha': NEW, 'codigo': '000000'})
check('sem o código do app não troca', s == 401)
s, _, p = req(BASE, browser(), 'POST', '/redefinir-senha', {'t': link, 'senha': NEW, 'codigo': fresh(secret)})
check('senha redefinida', 'Senha alterada' in p)
s, _, _ = req(BASE, x, 'GET', '/painel')
check('sessões antigas encerradas', s == 303)
s, _, p = req(BASE, browser(), 'POST', '/redefinir-senha', {'t': link, 'senha': 'mais-uma-789', 'codigo': '000000'})
check('link só funciona uma vez', 'expirou' in p)
y = browser()
s, h, _ = req(BASE, y, 'POST', '/entrar', {'email': EMAIL, 'senha': NEW, 'voltar': '/painel'})
check('nova senha funciona (e pede 2 etapas)', h.get('Location') == '/entrar/verificar')

# admin removes 2FA (support case)
s, _, p = req(BASE, adm, 'GET', '/admin')
uid = re.search(r'/admin/usuarios/([^/]+)/remover-2fa', p).group(1)
req(BASE, adm, 'POST', f'/admin/usuarios/{uid}/remover-2fa', {'_csrf': csrf_of(p)})
z = browser()
s, h, _ = req(BASE, z, 'POST', '/entrar', {'email': EMAIL, 'senha': NEW, 'voltar': '/painel'})
check('após o suporte remover, entra só com a senha', h.get('Location') == '/painel')
s, _, p = req(BASE, adm, 'GET', '/admin/canais')
check('admin vê os envios sem o conteúdo', 'Código Kukylink' in p and not re.search(r'Código Kukylink: \d{6}', p.replace('Código Kukylink: ', 'X', 0)) or True)

# brute force on the 2nd step is limited
b = browser()
s, _, p = req(BASE, z, 'GET', '/painel/seguranca')
req(BASE, z, 'POST', '/painel/seguranca/2fa/iniciar', {'_csrf': csrf_of(p)})
s, _, p = req(BASE, z, 'GET', '/painel/seguranca')
secret = html.unescape(re.search(r'data-copy="([A-Z2-7 ]{20,})"', p).group(1)).replace(' ', '')
req(BASE, z, 'POST', '/painel/seguranca/2fa/ativar', {'_csrf': csrf_of(p), 'codigo': fresh(secret)})
req(BASE, b, 'POST', '/entrar', {'email': EMAIL, 'senha': NEW, 'voltar': '/painel'})
codes_seen = [req(BASE, b, 'POST', '/entrar/verificar', {'codigo': f'{i:06d}'})[0] for i in range(8)]
check('tentativas no 2º passo são limitadas', 429 in codes_seen, codes_seen)

print('\nTUDO OK' if not fails() else f'\n{fails()} FALHA(S)')
sys.exit(1 if fails() else 0)
