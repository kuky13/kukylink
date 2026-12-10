"""Small HTTP helpers shared by the end-to-end tests."""
import html, http.cookiejar, json, re, urllib.error, urllib.parse, urllib.request

_fails = [0]


def fails():
    return _fails[0]


def check(name, cond, extra=''):
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else f'  -> {str(extra)[:400]}'))
    _fails[0] += 0 if cond else 1


class NoRedir(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def browser():
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()), NoRedir())


def req(base, op, method, path, data=None, headers=None, form=True):
    h, body = dict(headers or {}), None
    if data is not None:
        if form:
            body = urllib.parse.urlencode(data, doseq=True).encode(); h['Content-Type'] = 'application/x-www-form-urlencoded'
        else:
            body = json.dumps(data).encode(); h['Content-Type'] = 'application/json'
    r = urllib.request.Request(base + path, data=body, method=method, headers=h)
    try:
        resp = op.open(r, timeout=90)
        return resp.status, resp.headers, resp.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read().decode()


def csrf_of(page):
    m = re.search(r'name="_csrf" value="([^"]+)"', page) or re.search(r'data-csrf="([^"]+)"', page)
    return html.unescape(m.group(1)) if m else None
