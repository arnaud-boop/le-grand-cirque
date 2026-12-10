"""Local test server: serves the site and imitates the GitHub contents API under /__gh/.
Usage: python3 fake_github.py <site dir> <data dir> <port>"""
import http.server, json, base64, hashlib, os, sys, urllib.parse

SITE, DATA, PORT = sys.argv[1], os.path.realpath(sys.argv[2]), int(sys.argv[3])
PREFIX = '/__gh/repos/test/data'


def blob_sha(b):
    return hashlib.sha1(b'blob %d\0' % len(b) + b).hexdigest()


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=SITE, **k)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.command, self.path))

    def send_json(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def gh(self):
        if self.headers.get('Authorization') != 'Bearer test-token':
            return self.send_json(401, {'message': 'Bad credentials'})
        rest = urllib.parse.urlparse(self.path).path[len(PREFIX):]
        if rest in ('', '/'):
            return self.send_json(200, {'full_name': 'test/data'})
        if not rest.startswith('/contents/'):
            return self.send_json(404, {})
        rel = urllib.parse.unquote(rest[len('/contents/'):])
        p = os.path.realpath(os.path.join(DATA, rel))
        if not p.startswith(DATA):
            return self.send_json(400, {})
        if self.command == 'GET':
            if os.path.isdir(p):   # folder listing, like the GitHub contents API
                return self.send_json(200, [{'name': n, 'path': rel.rstrip('/') + '/' + n,
                                             'type': 'file' if os.path.isfile(os.path.join(p, n)) else 'dir'}
                                            for n in sorted(os.listdir(p))])
            if not os.path.isfile(p):
                return self.send_json(404, {'message': 'Not Found'})
            b = open(p, 'rb').read()
            if 'raw' in self.headers.get('Accept', ''):
                self.send_response(200)
                self.send_header('Content-Type', 'application/vnd.github.raw+json')
                self.send_header('Content-Length', str(len(b)))
                self.end_headers()
                self.wfile.write(b)
                return
            return self.send_json(200, {'path': rel, 'sha': blob_sha(b), 'encoding': 'base64',
                                        'content': base64.encodebytes(b).decode()})
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        cur = blob_sha(open(p, 'rb').read()) if os.path.isfile(p) else None
        if self.command == 'PUT':
            if cur and body.get('sha') != cur:
                return self.send_json(409 if body.get('sha') else 422, {'message': 'sha mismatch'})
            b = base64.b64decode(body['content'])
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, 'wb').write(b)
            sys.stderr.write('  commit: %s\n' % body.get('message'))
            return self.send_json(200 if cur else 201, {'content': {'path': rel, 'sha': blob_sha(b)}})
        if self.command == 'DELETE':
            if not cur:
                return self.send_json(404, {})
            if body.get('sha') != cur:
                return self.send_json(409, {})
            os.remove(p)
            sys.stderr.write('  commit: %s\n' % body.get('message'))
            return self.send_json(200, {'content': None})

    def do_GET(self):
        return self.gh() if self.path.startswith(PREFIX) else super().do_GET()

    def do_PUT(self):
        return self.gh()

    def do_DELETE(self):
        return self.gh()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


http.server.ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
