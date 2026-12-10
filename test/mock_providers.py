"""Fake Google + Discord OAuth providers and fake WhatsApp / Discord bot services, for test/e2e_social.py.
Usage: python3 test/mock_providers.py PORT TOKEN_FILE
Paths: /g/* Google, /d/* Discord, /wa/* WhatsApp service, /dc/* Discord bot service,
/_set (POST {"p": "g"|"d", "profile": {...}}) and /_log (GET) to drive and inspect it."""
import base64, hashlib, json, secrets, sys, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, TOKEN_FILE = int(sys.argv[1]), sys.argv[2]
TOKEN = secrets.token_urlsafe(24)
open(TOKEN_FILE, 'w').write(TOKEN)
SECRETS = {'g': 'gsecret', 'd': 'dsecret'}
profiles, codes, tokens, log = {}, {}, {}, []


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def out(self, code, obj=None, headers=None):
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        body = json.dumps(obj if obj is not None else {}).encode()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n).decode() if n else ''
        if 'json' in (self.headers.get('Content-Type') or ''):
            return json.loads(raw or '{}')
        return {k: v[0] for k, v in urllib.parse.parse_qs(raw).items()}

    def bearer_ok(self):
        return self.headers.get('Authorization') == 'Bearer ' + TOKEN

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == '/_log':
            return self.out(200, log)
        p = u.path.split('/')[1]
        if u.path.endswith('/auth') and p in SECRETS:
            code = secrets.token_hex(8)
            codes[code] = {'p': p, 'challenge': q.get('code_challenge'), 'redirect': q['redirect_uri'], 'client_id': q.get('client_id')}
            log.append({'kind': 'auth', 'p': p, 'q': q})
            loc = q['redirect_uri'] + '?' + urllib.parse.urlencode({'code': code, 'state': q.get('state', '')})
            return self.out(302, {}, {'Location': loc})
        if u.path.endswith('/userinfo') and p in SECRETS:
            t = tokens.get((self.headers.get('Authorization') or '')[7:])
            return self.out(200, t) if t else self.out(401, {'error': 'bad token'})
        if u.path in ('/wa/status', '/dc/status'):
            if not self.bearer_ok():
                return self.out(401, {'error': 'unauthorized'})
            return self.out(200, {'state': 'open', 'me': '5511900000000', 'tag': 'Kukylink#0001', 'guildName': 'Kukylink'})
        self.out(404, {'error': 'not found'})

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        b = self.body()
        if u.path == '/_set':
            profiles[b['p']] = b['profile']
            return self.out(200, {'ok': True})
        p = u.path.split('/')[1]
        if u.path.endswith('/token') and p in SECRETS:
            c = codes.pop(b.get('code'), None)
            if not c or c['p'] != p or b.get('client_secret') != SECRETS[p] or b.get('redirect_uri') != c['redirect']:
                return self.out(400, {'error': 'invalid_grant'})
            if c['challenge']:
                v = base64.urlsafe_b64encode(hashlib.sha256(b.get('code_verifier', '').encode()).digest()).rstrip(b'=').decode()
                if v != c['challenge']:
                    return self.out(400, {'error': 'invalid_grant', 'error_description': 'pkce'})
            at = secrets.token_hex(12)
            tokens[at] = profiles.get(p, {})
            log.append({'kind': 'token', 'p': p})
            return self.out(200, {'access_token': at, 'token_type': 'Bearer'})
        if u.path.startswith('/wa/') or u.path.startswith('/dc/'):
            if not self.bearer_ok():
                return self.out(401, {'error': 'unauthorized'})
            log.append({'kind': u.path, 'body': b})
            return self.out(200, {'ok': True})
        self.out(404, {'error': 'not found'})


ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
