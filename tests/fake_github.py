"""Local fake of the GitHub Contents API, backed by a directory. For testing Lemma's web app.

Usage:
  py tests/fake_github.py <root_dir> [--port 8766]

Serves GET, PUT and DELETE on /repos/<owner>/<name>/contents/<path>. Needs "Authorization: Bearer test-token".
"""
import argparse
import base64
import hashlib
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

TOKEN = "test-token"
ROOT = None  # set in main()


def sha_of(data):
    return hashlib.sha1(data).hexdigest()


class Handler(BaseHTTPRequestHandler):
    server_version = "FakeGitHub/1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.command, self.path))

    def _send(self, status, body=None, ctype="application/json"):
        data = b"" if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode("utf-8"))
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-GitHub-Api-Version, Accept")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, DELETE, OPTIONS")
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if data:
            self.wfile.write(data)

    def _target(self):
        """Return (file_path, rel) or None when the URL is not a contents path inside ROOT."""
        parts = urlsplit(self.path).path.split("/")
        # ['', 'repos', owner, name, 'contents', ...rest]
        if len(parts) < 6 or parts[1] != "repos" or parts[4] != "contents":
            return None
        rel = unquote("/".join(parts[5:])).strip("/")
        if not rel:
            return None
        target = (ROOT / rel).resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            return None
        return target, rel

    def _authed(self):
        if self.headers.get("Authorization") == "Bearer " + TOKEN:
            return True
        self._send(401, {"message": "Bad credentials"})
        return False

    def do_OPTIONS(self):
        self._send(204)

    def do_GET(self):
        if not self._authed():
            return
        found = self._target()
        if not found:
            return self._send(404, {"message": "Not Found"})
        target, rel = found
        if target.is_dir():
            entries = []
            for child in sorted(target.iterdir(), key=lambda p: p.name):
                if child.is_dir():
                    entries.append({"name": child.name, "path": rel + "/" + child.name, "type": "dir",
                                    "sha": sha_of(child.name.encode("utf-8"))})
                else:
                    entries.append({"name": child.name, "path": rel + "/" + child.name, "type": "file",
                                    "sha": sha_of(child.read_bytes())})
            return self._send(200, entries)
        if not target.is_file():
            return self._send(404, {"message": "Not Found"})
        data = target.read_bytes()
        if "raw" in self.headers.get("Accept", ""):
            return self._send(200, data, "text/plain; charset=utf-8")
        big = len(data) > 1024 * 1024   # the real API leaves the content out over 1 MB
        return self._send(200, {
            "name": target.name, "path": rel, "type": "file", "sha": sha_of(data), "size": len(data),
            "content": "" if big else base64.b64encode(data).decode("ascii"), "encoding": "none" if big else "base64",
        })

    def do_PUT(self):
        if not self._authed():
            return
        found = self._target()
        if not found:
            return self._send(404, {"message": "Not Found"})
        target, rel = found
        if target.is_dir():
            return self._send(422, {"message": "Is a directory"})
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            data = base64.b64decode(body["content"], validate=True)
        except (ValueError, KeyError, TypeError):
            return self._send(422, {"message": "Invalid request body"})
        sha = body.get("sha")
        if target.is_file():
            if not sha:
                return self._send(422, {"message": "sha wasn't supplied"})
            if sha != sha_of(target.read_bytes()):
                return self._send(409, {"message": "is at a different sha"})
            status = 200
        else:
            if sha:
                return self._send(409, {"message": "is at a different sha"})
            status = 201
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        except OSError:
            return self._send(422, {"message": "Cannot write path"})
        return self._send(status, {"content": {"path": rel, "sha": sha_of(data)},
                                   "commit": {"message": body.get("message", "")}})


    def do_DELETE(self):
        if not self._authed():
            return
        found = self._target()
        if not found:
            return self._send(404, {"message": "Not Found"})
        target, rel = found
        if not target.is_file():
            return self._send(404, {"message": "Not Found"})
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, TypeError):
            return self._send(422, {"message": "Invalid request body"})
        if body.get("sha") != sha_of(target.read_bytes()):
            return self._send(409, {"message": "is at a different sha"})
        target.unlink()
        return self._send(200, {"content": None, "commit": {"message": body.get("message", "")}})


def main():
    global ROOT
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--port", type=int, default=8766)
    args = ap.parse_args()
    ROOT = Path(args.root).resolve()
    if not ROOT.is_dir():
        sys.exit("not a directory: %s" % ROOT)
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print("fake GitHub on http://127.0.0.1:%d serving %s" % (args.port, ROOT), file=sys.stderr)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
