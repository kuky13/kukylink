"""Fake Mercado Pago API for tests (only the endpoints the site uses, shaped like the documented answers).
Usage: python3 -I test/mock_mercadopago.py PORT   (base URL for the site: http://127.0.0.1:PORT)
Routes: GET /users/me, POST /v1/payments, GET /v1/payments/{id}, POST /v1/payments/{id}/refunds, POST /preapproval,
GET|PUT /preapproval/{id}, GET /authorized_payments/{id}. Requests without "Authorization: Bearer APP_USR-..." get 401.
Test helpers (no auth):
  GET  /_state                          everything created plus the log of calls
  POST /_fail   {method, prefix, times} the next matching calls answer 500
  POST /_config {site, secret, needDoc, noSubs, noSemi, unverified, refundNeedsAmount}
        site/secret: where webhooks go and the secret that signs them; needDoc: Pix without payer.identification answers 400;
        noSubs: POST /preapproval refused (account not verified); noSemi: frequency 6 refused
  POST /_charge {preapproval_id, status: approved|rejected, amount?}  creates an authorized payment (and its payment) for a subscription
  POST /_set    {kind: payment|preapproval|authorized, id, fields}    changes a stored resource
  POST /_send   {type, id, rid?, ts?, secret?, sig?, noSig?, noQuery?, body?}  sends the signed notice to the site, returns the answer
       manifest: id:<data.id lowercase>;request-id:<x-request-id>;ts:<ts>;  v1 = HMAC-SHA256 hex with the secret
  POST /_simulate/{payment id}          (what KUKYLINK_MP_MOCK=1 allows) marks the Pix approved and sends the notice
"""
import hashlib, hmac, json, re, sys, threading, time, urllib.error, urllib.parse, urllib.request, uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1])
S = {'payments': {}, 'preapprovals': {}, 'authorized': {}, 'calls': [], 'sent': []}
FAIL = []; CONF = {'site': None, 'secret': None, 'needDoc': False, 'noSubs': False, 'noSemi': False, 'unverified': False, 'refundNeedsAmount': False}
LOCK = threading.Lock(); SEQ = [5500000000]
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
UUID4 = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
err = lambda code, msg, cause=None: (code, {'message': msg, 'error': 'bad_request', 'status': code, 'cause': cause or []})


def deliver(type_, rid, rid_hdr=None, ts=None, secret=None, sig=None, no_sig=False, no_query=False, body=None):
    if not CONF['site'] or not (CONF['secret'] or secret): return []
    sec = secret if secret is not None else CONF['secret']
    ts = str(ts if ts is not None else int(time.time() * 1000)); rh = rid_hdr or str(uuid.uuid4())
    manifest = f'id:{str(rid).lower()};request-id:{rh};ts:{ts};'
    v1 = hmac.new(sec.encode(), manifest.encode(), hashlib.sha256).hexdigest()
    raw = json.dumps(body if body is not None else {'id': 123, 'live_mode': True, 'type': type_, 'action': type_ + '.updated', 'data': {'id': str(rid)}}).encode()
    q = '' if no_query else '?' + urllib.parse.urlencode({'data.id': rid, 'type': type_})
    h = {'Content-Type': 'application/json', 'x-request-id': rh}
    if not no_sig: h['x-signature'] = sig if sig is not None else f'ts={ts},v1={v1}'
    try:
        r = urllib.request.urlopen(urllib.request.Request(CONF['site'] + '/pagamentos/webhook' + q, raw, h, method='POST'), timeout=30)
        out = {'status': r.status, 'body': r.read().decode()}
    except urllib.error.HTTPError as e:
        out = {'status': e.code, 'body': e.read().decode()}
    S['sent'].append({'type': type_, 'id': str(rid), 'status': out['status']})
    return [out]


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def out(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)

    def body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return json.loads(self.rfile.read(n) or b'{}') if n else {}

    def route(self, method):
        u = urllib.parse.urlsplit(self.path); path = u.path
        b = self.body() if method in ('POST', 'PUT') else {}
        if path == '/_state': return self.out(200, S)
        if path == '/_fail': FAIL.append(b); return self.out(200, {})
        if path == '/_config': CONF.update(b); return self.out(200, CONF)
        if path == '/_send':
            return self.out(200, deliver(b['type'], b['id'], b.get('rid'), b.get('ts'), b.get('secret'), b.get('sig'), b.get('noSig', False), b.get('noQuery', False), b.get('body')))
        if path == '/_charge': return self.out(*self.charge(b))
        if path == '/_set':
            coll = {'payment': 'payments', 'preapproval': 'preapprovals', 'authorized': 'authorized'}[b['kind']]
            S[coll][str(b['id'])].update(b['fields']); return self.out(200, S[coll][str(b['id'])])
        if path.startswith('/_simulate/'):
            p = S['payments'].get(path.rsplit('/', 1)[1])
            if not p: return self.out(*err(404, 'Payment not found'))
            p['status'] = 'approved'
            threading.Timer(0.2, deliver, ('payment', p['id'])).start()
            return self.out(200, p)
        if not (self.headers.get('Authorization') or '').startswith('Bearer APP_USR-'): return self.out(401, {'message': 'invalid_token', 'status': 401})
        with LOCK:
            S['calls'].append({'method': method, 'path': path, 'body': b, 'idem': self.headers.get('X-Idempotency-Key')})
            for f in FAIL:
                if f['method'] == method and path.startswith(f['prefix']) and f.get('times', 1) > 0:
                    f['times'] = f.get('times', 1) - 1
                    return self.out(500, {'message': 'falha de teste', 'status': 500})
            return self.out(*self.handle_api(method, path, b))

    def charge(self, b):
        with LOCK:
            pre = S['preapprovals'].get(b['preapproval_id'])
            if not pre: return err(404, 'preapproval not found')
            SEQ[0] += 1; ap = str(SEQ[0]); amount = b.get('amount', pre['auto_recurring']['transaction_amount'])
            a = {'id': int(ap), 'preapproval_id': pre['id'], 'status': 'processed' if b.get('status', 'approved') == 'approved' else 'recycling',
                 'transaction_amount': amount, 'retry_attempt': b.get('retry', 1), 'payment': {'id': None, 'status': b.get('status', 'approved')}}
            SEQ[0] += 1; pid = str(SEQ[0])
            S['payments'][pid] = {'id': int(pid), 'status': b.get('status', 'approved'), 'transaction_amount': amount, 'external_reference': pre['external_reference'],
                                  'payment_method_id': 'visa', 'transaction_amount_refunded': 0}
            a['payment']['id'] = int(pid)
            S['authorized'][ap] = a
            return 200, {'authorized_payment': ap, 'payment': pid}

    def handle_api(self, method, path, b):
        if method == 'GET' and path == '/users/me': return 200, {'id': 1234, 'nickname': 'TESTUSER1234', 'site_id': 'MLB'}
        if method == 'POST' and path == '/v1/payments':
            idem = self.headers.get('X-Idempotency-Key') or ''
            if not UUID4.match(idem): return err(400, 'X-Idempotency-Key header is required (uuid v4)', [{'code': 'idempotency'}])
            for p in S['payments'].values():
                if p.get('idem') == idem: return 201, p
            if b.get('payment_method_id') != 'pix' or not isinstance(b.get('transaction_amount'), (int, float)): return err(400, 'transaction_amount invalid')
            if not re.match(r'^[A-Za-z0-9_-]{1,64}$', b.get('external_reference') or ''): return err(400, 'external_reference invalid')
            if not (b.get('payer') or {}).get('email'): return err(400, 'payer.email is required')
            if re.search(r'[^\x20-\x7eÀ-ÿ]', b.get('description') or ''): return err(400, 'description invalid')
            try: exp = datetime.fromisoformat(b['date_of_expiration']).timestamp()
            except Exception: return err(400, 'date_of_expiration invalid')
            if not (time.time() + 29 * 60 < exp < time.time() + 30 * 86400): return err(400, 'date_of_expiration out of range')
            if CONF['needDoc'] and not ((b['payer'].get('identification') or {}).get('number')):
                return err(400, 'Invalid user identification number', [{'code': 2067, 'description': 'Invalid user identification number'}])
            SEQ[0] += 1; pid = str(SEQ[0])
            p = {'id': int(pid), 'status': 'pending', 'transaction_amount': b['transaction_amount'], 'external_reference': b['external_reference'], 'description': b.get('description'),
                 'date_of_expiration': b['date_of_expiration'], 'notification_url': b.get('notification_url'), 'payer': b['payer'], 'idem': idem, 'transaction_amount_refunded': 0,
                 'point_of_interaction': {'transaction_data': {'qr_code': '00020126580014br.gov.bcb.pix0136mock-' + pid + '5204000053039865802BR5909KUKYLINK6009SAO PAULO62070503***6304ABCD',
                                                               'qr_code_base64': PNG, 'ticket_url': 'https://www.mercadopago.com.br/payments/' + pid + '/ticket'}}}
            S['payments'][pid] = p; return 201, p
        m = re.match(r'^/v1/payments/(\w+)(/refunds)?$', path)
        if m:
            p = S['payments'].get(m.group(1))
            if not p: return err(404, 'Payment not found')
            if method == 'GET' and not m.group(2): return 200, p
            if method == 'POST' and m.group(2):
                if not UUID4.match(self.headers.get('X-Idempotency-Key') or ''): return err(400, 'X-Idempotency-Key header is required')
                if p['status'] != 'approved': return err(400, 'Only approved payments can be refunded')
                if CONF['refundNeedsAmount'] and not b.get('amount'): return err(400, 'amount is required')
                p['status'] = 'refunded'; p['transaction_amount_refunded'] = p['transaction_amount']
                return 201, {'id': 999, 'payment_id': p['id'], 'amount': p['transaction_amount'], 'status': 'approved'}
        if method == 'POST' and path == '/preapproval':
            ar = b.get('auto_recurring') or {}
            if CONF['unverified']: return err(403, 'Not allowed: rejected_by_regulations_personal_data', [{'code': 'rejected_by_regulations_personal_data', 'description': 'account not verified'}])
            if CONF['noSubs']: return err(400, 'Cannot operate subscriptions')
            if CONF['noSemi'] and ar.get('frequency') == 6: return err(400, 'auto_recurring.frequency invalid')
            if b.get('status') != 'pending' or b.get('plan_id'): return err(400, 'this mock only takes pending preapprovals without a plan')
            for k in ('reason', 'external_reference', 'payer_email', 'back_url'):
                if not b.get(k): return err(400, f'{k} is required')
            if not str(b['back_url']).startswith('http'): return err(400, 'back_url must be a URL')
            if ar.get('frequency_type') != 'months' or ar.get('currency_id') != 'BRL' or not isinstance(ar.get('transaction_amount'), (int, float)) or not isinstance(ar.get('frequency'), int):
                return err(400, 'auto_recurring invalid')
            pid = uuid.uuid4().hex
            p = {'id': pid, 'status': 'pending', 'reason': b['reason'], 'external_reference': b['external_reference'], 'payer_email': b['payer_email'], 'back_url': b['back_url'],
                 'auto_recurring': ar, 'init_point': 'https://www.mercadopago.com.br/subscriptions/checkout?preapproval_id=' + pid}
            S['preapprovals'][pid] = p; return 201, p
        m = re.match(r'^/preapproval/(\w+)$', path)
        if m:
            p = S['preapprovals'].get(m.group(1))
            if not p: return err(404, 'preapproval not found')
            if method == 'GET': return 200, p
            if method == 'PUT':
                if b.get('status') != 'cancelled': return err(400, 'only status cancelled is supported here')
                if p['status'] == 'cancelled': return err(400, 'Cannot modify a cancelled preapproval')
                p['status'] = 'cancelled'; return 200, p
        m = re.match(r'^/authorized_payments/(\w+)$', path)
        if m and method == 'GET':
            a = S['authorized'].get(m.group(1))
            return (200, a) if a else err(404, 'authorized payment not found')
        return err(404, 'Route not found ' + path)

    def do_GET(self): self.route('GET')
    def do_POST(self): self.route('POST')
    def do_PUT(self): self.route('PUT')


ThreadingHTTPServer.allow_reuse_address = True
ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
