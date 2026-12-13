"""Oficina end to end: Pro-only posts, previews with a lock for Free and visitors, protected attachments,
admin approve/refuse, /blog redirects, path traversal and XSS in the markdown.
Usage: python3 -I test/e2e_blog.py BASE ADMIN_EMAIL ADMIN_PASSWORD BLOG_DIR
(BLOG_DIR must be the server's DRIPPY_BLOG_DIR; the test writes its own posts there)"""
import os, re, sys, urllib.parse
sys.path.insert(0, os.path.dirname(__file__))
from e2e_lib import check, fails, browser, req as _req, csrf_of

BASE, EMAIL, PW, DIR = sys.argv[1:5]
req = lambda op, m, p, d=None: _req(BASE, op, m, p, d)
ADULT = {'nascimento': '1990-01-01', 'maior': '1', 'termos': '1'}
os.makedirs(os.path.join(DIR, 'files'), exist_ok=True)

SECRET = 'Frase secreta do corpo que só Pro lê.'
XSS = '<script>alert(1)</script> [clique](javascript:alert(2)) ![x](../../etc/passwd) **forte** <img src=x onerror=alert(3)>'
def write(slug, status, body, extra=''):
    with open(os.path.join(DIR, slug + '.md'), 'w') as f:
        f.write(f'titulo: Post {slug}\nresumo: Resumo de {slug}\ntags: teste, e2e\nstatus: {status}\ndata: 2026-12-01\n{extra}---\n\n{body}\n')
with open(os.path.join(DIR, 'files', 'anexo-e2e.txt'), 'w') as f: f.write('conteudo do anexo')
with open(os.path.join(DIR, 'files', 'nao-citado.txt'), 'w') as f: f.write('nao deveria sair')
write('e2e-publicado', 'publicado', f'Primeiro parágrafo aberto.\n\n{SECRET}\n\n[baixar](files/anexo-e2e.txt)\n\n{XSS}\n\nhttps://youtu.be/dQw4w9WgXcQ')
write('e2e-rascunho', 'rascunho', 'Corpo do rascunho.')
write('e2e-recusar', 'rascunho', 'Vai ser recusado.')

adm = browser(); req(adm, 'POST', '/entrar', {'email': EMAIL, 'senha': PW})
def invite():
    s, _, p = req(adm, 'GET', '/admin'); req(adm, 'POST', '/admin/convites', {'_csrf': csrf_of(p), 'usos': '1'})
    return re.findall(r'convite=([A-Z2-9]{4}-[A-Z2-9]{4})', req(adm, 'GET', '/admin')[2])[-1]
def signup(name):
    b = browser(); email = f'{name}@test.local'
    req(b, 'POST', '/criar-conta', {'convite': invite(), 'nome': name.title(), 'email': email, 'senha': 'senhaforte123', **ADULT})
    return b, email

# redirects from the old /blog address
s, h, _ = req(browser(), 'GET', '/blog')
check('/blog redireciona 301 para /oficina', s == 301 and h['Location'] == '/oficina', (s, h.get('Location')))
s, h, _ = req(browser(), 'GET', '/blog/e2e-publicado')
check('/blog/slug redireciona 301 para /oficina/slug', s == 301 and h['Location'] == '/oficina/e2e-publicado', (s, h.get('Location')))

# visitor
anon = browser()
s, _, p = req(anon, 'GET', '/oficina')
check('lista pública mostra publicado com cadeado', s == 200 and 'Post e2e-publicado' in p and 'Exclusivo para Pro' in p and 'olock' in p, s)
check('rascunho não aparece na lista', 'e2e-rascunho' not in p)
s, _, p = req(anon, 'GET', '/oficina/e2e-publicado')
check('sem login: prévia sem o corpo e convite para entrar', s == 200 and 'Primeiro parágrafo aberto' in p and SECRET not in p and '/entrar?voltar=/oficina' in p, s)
s, _, _ = req(anon, 'GET', '/oficina/e2e-rascunho')
check('sem login: rascunho dá 404', s == 404, s)
s, _, _ = req(anon, 'GET', '/oficina/arquivo/e2e-publicado/anexo-e2e.txt')
check('sem login: anexo bloqueado', s in (403, 404), s)

# Free account
free, _ = signup('livre')
s, _, p = req(free, 'GET', '/oficina/e2e-publicado')
check('Free: prévia com cadeado, sem o corpo', s == 200 and SECRET not in p and 'Ver planos' in p, s)
s, _, _ = req(free, 'GET', '/oficina/arquivo/e2e-publicado/anexo-e2e.txt')
check('Free: anexo bloqueado', s == 403, s)

# Pro account
pro, pro_email = signup('editora')
s, _, p = req(adm, 'GET', '/admin/planos')
req(adm, 'POST', '/admin/planos/dar', {'_csrf': csrf_of(p), 'email': pro_email, 'plano': 'mensal'})
s, _, p = req(pro, 'GET', '/oficina/e2e-publicado')
check('Pro lê o post inteiro', s == 200 and SECRET in p and 'Exclusivo para Pro' not in p, s)
check('XSS escapado', '<script>alert' not in p and '&lt;script&gt;' in p and 'onerror=alert' not in p.replace('&lt;img src=x onerror=alert(3)&gt;', '') and 'javascript:' not in p, re.findall(r'.{60}alert.{60}', p)[:3])
check('imagem fora de files/ não vira <img>', '/etc/passwd' not in p)
check('negrito e cartão do YouTube', '<strong>forte</strong>' in p and 'class="ytcard"' in p and '<iframe' not in p)
s, h, b = req(pro, 'GET', '/oficina/arquivo/e2e-publicado/anexo-e2e.txt')
check('Pro baixa o anexo', s == 200 and b == 'conteudo do anexo' and 'attachment' in h.get('Content-Disposition', ''), (s, h.get('Content-Disposition')))
s, _, _ = req(pro, 'GET', '/oficina/arquivo/e2e-publicado/nao-citado.txt')
check('arquivo não citado no post dá 404', s == 404, s)
for bad in ['..%2F..%2Fetc%2Fpasswd', '..%2Fe2e-rascunho.md', '%2E%2E%2Fe2e-publicado.md', '.htaccess', 'anexo-e2e.txt%00.png']:
    s, _, b = req(pro, 'GET', '/oficina/arquivo/e2e-publicado/' + bad)
    check(f'path traversal bloqueado ({bad})', s in (400, 404) and 'root:' not in b, s)
s, _, _ = req(pro, 'GET', '/oficina/arquivo/..%2Fe2e-rascunho/x.txt')
check('slug com traversal dá 404', s in (400, 404), s)

# admin: approve and refuse
s, _, p = req(adm, 'GET', '/admin/oficina')
check('admin lista todos, rascunho antes do publicado', s == 200 and p.find('e2e-rascunho') < p.find('e2e-publicado') and 'Oficina' in p, s)
s, _, p = req(adm, 'GET', '/admin/oficina/e2e-rascunho')
check('admin vê prévia renderizada', s == 200 and 'Corpo do rascunho' in p and 'Aprovar e publicar' in p, s)
s, _, _ = req(adm, 'POST', '/admin/oficina/e2e-rascunho/publicar', {'_csrf': 'errado'})
check('publicar sem CSRF é recusado', s == 403, s)
s, _, _ = req(free, 'POST', '/admin/oficina/e2e-rascunho/publicar', {'_csrf': 'x'})
check('Free não publica', s in (403, 404), s)
req(adm, 'POST', '/admin/oficina/e2e-rascunho/publicar', {'_csrf': csrf_of(p)})
s, _, p2 = req(anon, 'GET', '/oficina')
check('aprovar publica (aparece na lista)', 'Post e2e-rascunho' in p2)
check('arquivo diz publicado', 'status: publicado' in open(os.path.join(DIR, 'e2e-rascunho.md')).read())
s, _, p = req(adm, 'GET', '/admin/oficina/e2e-recusar')
req(adm, 'POST', '/admin/oficina/e2e-recusar/publicar', {'_csrf': csrf_of(p)})
req(adm, 'POST', '/admin/oficina/e2e-recusar/recusar', {'_csrf': csrf_of(p), 'motivo': 'Fora do tema'})
s, _, p2 = req(anon, 'GET', '/oficina')
check('recusar some da lista', 'Post e2e-recusar' not in p2)
s, _, _ = req(pro, 'GET', '/oficina/e2e-recusar')
check('recusado dá 404 até para Pro', s == 404, s)
txt = open(os.path.join(DIR, 'e2e-recusar.md')).read()
check('motivo guardado', 'status: recusado' in txt and 'motivo: Fora do tema' in txt)

# editing through the form
s, _, p = req(adm, 'GET', '/admin/oficina/e2e-rascunho')
req(adm, 'POST', '/admin/oficina/e2e-rascunho/salvar', {'_csrf': csrf_of(p), 'titulo': 'Título editado', 'resumo': 'r', 'tags': 'a, b', 'capa': '../x', 'corpo': '## Novo\n\nTexto novo'})
s, _, p = req(pro, 'GET', '/oficina/e2e-rascunho')
check('editar texto salva e renderiza', 'Título editado' in p and '<h2>Novo</h2>' in p, s)
check('capa com caminho inválido é descartada', 'capa:' not in open(os.path.join(DIR, 'e2e-rascunho.md')).read())

# /planos lists the perk; menu has the link
s, _, p = req(anon, 'GET', '/planos')
check('/planos cita a Oficina no Pro', 'Oficina</a>: posts e canal exclusivos' in p)
check('menu tem o link Dicas Pro', '<a href="/oficina">Dicas Pro</a>' in p)

for f in ['e2e-publicado.md', 'e2e-rascunho.md', 'e2e-recusar.md', 'files/anexo-e2e.txt', 'files/nao-citado.txt']:
    try: os.remove(os.path.join(DIR, f))
    except FileNotFoundError: pass
print(f'\n{fails()} falha(s)')
sys.exit(1 if fails() else 0)
