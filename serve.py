#!/usr/bin/env python3
"""Serve a phone-friendly view of the git repos in a folder, or of one repo, and its notes file.

    python3 serve.py ~/repos --open
    python3 serve.py ~/repos/app --open

A folder's repos are its direct subdirectories with a .git; nothing deeper is looked at.

Nothing is cached: every request runs git, so a reload is always current.
The page lives in static/ and is read on every request too, so editing it needs
a reload; editing this file needs a restart.

Notes are plain text in notes.txt beside this script, or the file given with
--output (see agents.notes.md).
The page only ever adds a note or removes one exact note, never rewrites the
file from its own copy, so a note an agent deleted stays deleted.
"""

import argparse
import json
import mimetypes
import os
import random
import re
import shutil
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.realpath(os.path.join(HERE, "static"))
NOTES = None                # the notes file, set from --output in main()
HOME = os.path.expanduser("~")
HOST = "127.0.0.1"
PORT = 8765                 # the first port tried; the next free one is taken if busy
PORTS = 20                  # how many ports from PORT on are tried

PAGE = 100                  # commits per log request
TEXT_MAX = 2 * 1024 * 1024  # a file bigger than this is offered raw, not as text
PATCH_MAX = 8 * 1024 * 1024
UNTRACKED_MAX = 100         # untracked files shown in the uncommitted diff
US, RS = "\x1f", "\x1e"
SHA = re.compile(r"^[0-9a-f]{4,40}$")
REV = re.compile(r"^(?:[0-9a-f]{4,40}\^?|HEAD)$")   # what a note's [rev] can hold

notes_lock = threading.Lock()


class Fail(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


def tilde(path):
    return "~" + path[len(HOME):] if path == HOME or path.startswith(HOME + os.sep) else path


# --- git -------------------------------------------------------------------

def git(repo, *args, ok=(0,)):
    # --no-optional-locks: never take the index lock out from under an agent's git
    r = subprocess.run(["git", "--no-optional-locks", "-c", "core.quotepath=off",
                        "-C", repo] + list(args), capture_output=True)
    if r.returncode not in ok:
        return ""
    return r.stdout.decode("utf-8", "replace")


def is_repo(path):
    return os.path.exists(os.path.join(path, ".git"))


def repo_path(root, only, name):
    path = os.path.join(root, name)
    if "/" in name or name.startswith(".") or (only and name != only) or not is_repo(path):
        raise Fail(404, "no repo named " + name)
    return path


def web_url(remote):
    u = remote.strip()
    if not u:
        return None
    m = re.match(r"^(?:git@|ssh://git@)([^:/]+)[:/](.+?)(?:\.git)?$", u)
    if m:
        return "https://%s/%s" % (m.group(1), m.group(2))
    u = re.sub(r"\.git$", "", u)
    return u if u.startswith("http") else None


def has_head(repo):
    return bool(git(repo, "rev-parse", "-q", "--verify", "HEAD").strip())


def status(repo):
    """{path: two-letter porcelain code} for everything git status lists."""
    out = {}
    for e in git(repo, "status", "--porcelain", "-z", "-uall").split("\0"):
        if len(e) > 3:
            out[e[3:]] = e[:2]
    return out


def repos(root, only):
    found = []
    for name in [only] if only else sorted(os.listdir(root)):
        path = os.path.join(root, name)
        if not is_repo(path):
            continue
        last = git(path, "log", "-1", "--format=%ad" + US + "%s",
                   "--date=format:%Y-%m-%d %H:%M").strip().split(US)
        found.append({
            "n": name,
            "b": git(path, "symbolic-ref", "--short", "-q", "HEAD").strip() or "detached",
            "u": web_url(git(path, "config", "--get", "remote.origin.url")),
            "dirty": len(status(path)),
            "last": last[0] if len(last) == 2 else "",
            "tip": last[1] if len(last) == 2 else "",
        })
    found.sort(key=lambda r: r["last"], reverse=True)
    return found


def repo_info(path, name):
    email = git(path, "config", "user.email").strip()
    raw = git(path, "for-each-ref", "--sort=-committerdate",
              "--format=%(refname:short)" + US + "%(HEAD)" + US +
              "%(committerdate:format:%Y-%m-%d)" + US + "%(contents:subject)", "refs/heads")
    branches = []
    for line in raw.splitlines():
        p = line.split(US)
        if len(p) < 4:
            continue
        own = 0
        if email:
            n = git(path, "rev-list", "--count", "--author=" + email, "refs/heads/" + p[0]).strip()
            own = int(n) if n.isdigit() else 0
        branches.append({"n": p[0], "head": p[1] == "*", "last": p[2], "tip": p[3], "own": own,
                         "count": int(git(path, "rev-list", "--count", "refs/heads/" + p[0]).strip() or 0)})
    st = status(path)
    return {
        "n": name,
        "b": git(path, "symbolic-ref", "--short", "-q", "HEAD").strip() or "detached",
        "u": web_url(git(path, "config", "--get", "remote.origin.url")),
        "who": git(path, "config", "user.name").strip(),
        "br": branches,
        "dirty": len(st),
        "files": len([p for p in git(path, "ls-files", "-z").split("\0") if p]),
    }


LOG_FMT = "%H" + US + "%h" + US + "%an" + US + "%ad" + US + "%P" + US + "%s" + US + "%b" + RS


def parse_log(raw):
    out = []
    for chunk in raw.split(RS):
        p = chunk.strip("\n").split(US)
        if len(p) < 7:
            continue
        date, _, clock = p[3].partition(" ")
        out.append({"H": p[0], "h": p[1], "a": p[2], "d": date, "t": clock,
                    "mg": len(p[4].split()) > 1, "s": p[5], "b": p[6].strip()})
    return out


def numstat(path, hashes):
    """{hash: [[path, added, deleted, binary], ...]} for those commits."""
    if not hashes:
        return {}
    raw = git(path, "log", "--no-walk=unsorted", "--numstat", "-M", "--format=" + RS + "%H",
              "--end-of-options", *hashes)
    out = {}
    for chunk in raw.split(RS):
        lines = chunk.strip("\n").split("\n")
        if not lines or not lines[0]:
            continue
        files = []
        for line in lines[1:]:
            bits = line.split("\t")
            if len(bits) != 3:
                continue
            a, d, f = bits
            if " => " in f:     # a rename: {old => new}/tail, or old => new
                if "{" in f:
                    f = re.sub(r"\{[^{}]*=> ?([^{}]*)\}", r"\1", f).replace("//", "/").lstrip("/")
                else:
                    f = f.split(" => ", 1)[1]
            binary = a == "-"
            files.append([f, 0 if binary else int(a), 0 if binary else int(d), binary])
        out[lines[0]] = files
    return out


def log(path, ref, q, file, skip):
    ref = "refs/heads/" + ref if ref else "HEAD"   # no branch: whatever is checked out
    if not git(path, "rev-parse", "-q", "--verify", "--end-of-options", ref).strip():
        raise Fail(404, "no branch " + ref[11:] if ref != "HEAD" else "no commits yet")
    args = ["log", "--format=" + LOG_FMT, "--date=format:%Y-%m-%d %H:%M", "--end-of-options", ref]
    if file:
        args += ["--", file]
    commits = parse_log(git(path, *args))
    if q:
        q = q.lower()
        commits = [c for c in commits if q in (c["H"] + " " + c["a"] + " " + c["s"] + " " + c["b"]).lower()]
    page = commits[skip:skip + PAGE]
    stats = numstat(path, [c["H"] for c in page])
    for c in page:
        c["f"] = stats.get(c["H"], [])
    return {"total": len(commits), "skip": skip, "c": page}


def commit(path, sha, with_patch=True):
    if not SHA.match(sha):
        raise Fail(400, "not a commit hash: " + sha)
    meta = parse_log(git(path, "log", "-1", "--format=" + LOG_FMT, "--date=format:%Y-%m-%d %H:%M",
                         "--end-of-options", sha))
    if not meta:
        raise Fail(404, "no commit " + sha)
    c = meta[0]
    if not with_patch:
        return c
    # a merge is shown against its first parent, so every patch reads the same way
    patch = git(path, "show", "--format=", "--patch", "-M", "--no-color",
                "--diff-merges=first-parent", "--end-of-options", c["H"])
    c["cut"] = len(patch) > PATCH_MAX
    c["p"] = patch[:PATCH_MAX]
    c["pushed"] = bool(git(path, "branch", "-r", "--contains", c["H"]).strip())
    c["u"] = web_url(git(path, "config", "--get", "remote.origin.url"))
    return c


def wip(path):
    """Everything not committed yet, as one patch: tracked changes, then new files."""
    base = "HEAD" if has_head(path) else git(path, "hash-object", "-t", "tree", "/dev/null").strip()
    patch = git(path, "diff", "-M", "--no-color", base)
    new = [p for p in git(path, "ls-files", "--others", "--exclude-standard", "-z").split("\0") if p]
    for f in new[:UNTRACKED_MAX]:
        try:
            if os.path.getsize(os.path.join(path, f)) > TEXT_MAX:
                continue
        except OSError:
            continue
        # --no-index exits 1 when the files differ, which they always do here
        patch += git(path, "diff", "--no-color", "--no-index", "--", "/dev/null", f, ok=(0, 1))
    return {"p": patch[:PATCH_MAX], "cut": len(patch) > PATCH_MAX,
            "untracked": len(new), "shown": min(len(new), UNTRACKED_MAX)}


def tree(path):
    st = status(path)
    tracked = [p for p in git(path, "ls-files", "-z").split("\0") if p]
    new = [p for p in git(path, "ls-files", "--others", "--exclude-standard", "-z").split("\0") if p]
    files = []
    for p in sorted(set(tracked) | set(new)):
        try:
            size = os.path.getsize(os.path.join(path, p))
        except OSError:
            size = -1       # tracked but deleted on disk
        files.append([p, size, st.get(p, "").strip()])
    return {"f": files}


def inside(path, rel):
    full = os.path.realpath(os.path.join(path, rel))
    base = os.path.realpath(path)
    if not full.startswith(base + os.sep) or (full + os.sep).startswith(os.path.join(base, ".git") + os.sep):
        raise Fail(404, "no file " + rel)
    return full


def read_blob(path, rev, rel):
    """One file as it was at a commit, for filling in the lines a diff leaves out,
    or at a note's rev, for the lines it is on."""
    if not REV.match(rev):
        raise Fail(400, "not a commit hash: " + rev)
    spec = rev + ":" + rel
    size = git(path, "cat-file", "-s", "--end-of-options", spec).strip()
    if not size.isdigit():
        raise Fail(404, "no file %s at %s" % (rel, rev[:8]))
    size = int(size)
    if size > TEXT_MAX:
        return {"kind": "big", "size": size}
    data = subprocess.run(["git", "--no-optional-locks", "-C", path, "cat-file", "blob", spec],
                          capture_output=True).stdout
    if b"\0" in data[:8192]:
        return {"kind": "bin", "size": size}
    return {"kind": "text", "size": size, "text": data.decode("utf-8", "replace")}


def read_file(path, rel):
    full = inside(path, rel)
    if not os.path.isfile(full):
        raise Fail(404, "no file " + rel)
    size = os.path.getsize(full)
    kind = (mimetypes.guess_type(full)[0] or "")
    if kind.startswith("image/"):
        return {"kind": "img", "size": size}
    if size > TEXT_MAX:
        return {"kind": "big", "size": size}
    with open(full, "rb") as fh:
        data = fh.read()
    if b"\0" in data[:8192]:
        return {"kind": "bin", "size": size}
    return {"kind": "text", "size": size, "text": data.decode("utf-8", "replace")}


# --- notes -----------------------------------------------------------------

OPEN = re.compile(r"^<note-([0-9a-z]+)>$")
ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789"


def blocks(text):
    """The notes in the file, and any other text, in order.

    A note is an address line, <note-ID> on the next line, then everything up to
    </note-ID>. Text that is not a note runs to the next blank line."""
    lines = [l.rstrip() for l in text.split("\n")]
    opens = lambda i: i < len(lines) and OPEN.match(lines[i])
    out, i = [], 0
    while i < len(lines):
        if not lines[i]:
            i += 1
            continue
        m = opens(i + 1)
        if m:
            close = "</note-%s>" % m.group(1)
            j = i + 2
            while j < len(lines) and lines[j] != close:
                j += 1
            j += 1
        else:
            j = i + 1
            while j < len(lines) and lines[j] and not opens(j + 1):
                j += 1
        out.append("\n".join(lines[i:j]).strip("\n"))
        i = j
    return out


def own_id(note, others):
    """The note, with its ID changed if another note or its own text uses it."""
    lines = note.split("\n")
    m = len(lines) > 2 and OPEN.match(lines[1])
    if not m or lines[-1] != "</note-%s>" % m.group(1):
        raise Fail(400, "a note is an address line, <note-ID>, its text, then </note-ID>")
    taken = "\n".join(others + lines[2:-1])
    nid = m.group(1)
    while "note-" + nid in taken:
        nid = "".join(random.choice(ID_CHARS) for _ in range(4))
    lines[1], lines[-1] = "<note-%s>" % nid, "</note-%s>" % nid
    return "\n".join(lines)


def norm(block):
    return "\n".join(l.rstrip() for l in block.strip("\n").split("\n"))


def read_notes():
    try:
        with open(NOTES, encoding="utf-8") as fh:
            return fh.read()
    except FileNotFoundError:
        return ""


def change_notes(remove, add):
    with notes_lock:
        have = blocks(read_notes())
        at = len(have)
        if remove is not None:
            hits = [i for i, b in enumerate(have) if b == norm(remove)]
            if not hits:
                raise Fail(409, "that note is no longer in the file — it was changed or removed")
            at = hits[0]
            del have[at]
        if add:
            have.insert(at, own_id(norm(add), have))
        text = "\n\n".join(have) + ("\n" if have else "")
        tmp = NOTES + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, NOTES)
        return text


# --- http ------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    def send(self, code, body, kind):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def json(self, code, obj):
        self.send(code, json.dumps(obj, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def notes(self, text):
        return {"path": tilde(NOTES), "root": tilde(self.server.root), "text": text}

    def ours(self):
        # a page on some other site can resolve its own name to 127.0.0.1 and read
        # what it fetches; refusing any other Host header shuts that out
        port = self.server.server_port
        return self.headers.get("Host") in ("%s:%d" % (HOST, port), "localhost:%d" % port)

    def do_GET(self):
        if not self.ours():
            return self.json(403, {"error": "unexpected Host header"})
        url = urlsplit(self.path)
        parts = [unquote(p) for p in url.path.split("/")[1:]]
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        root, only = self.server.root, self.server.only
        try:
            if url.path in ("/", "/index.html"):
                return self.static("index.html")
            if parts[0] == "static":
                return self.static("/".join(parts[1:]))
            if parts[0] == "raw" and len(parts) > 2:
                full = inside(repo_path(root, only, parts[1]), "/".join(parts[2:]))
                if not os.path.isfile(full):
                    raise Fail(404, "no file")
                with open(full, "rb") as fh:
                    data = fh.read()
                return self.send(200, data, mimetypes.guess_type(full)[0] or "application/octet-stream")
            if parts[0] != "api":
                raise Fail(404, "not found")
            what = parts[1:]
            if what == ["repos"]:
                return self.json(200, {"root": tilde(root), "only": only, "repos": repos(root, only)})
            if what == ["notes"]:
                return self.json(200, self.notes(read_notes()))
            if len(what) >= 2 and what[0] == "repo":
                path = repo_path(root, only, what[1])
                rest = what[2:]
                if not rest:
                    return self.json(200, repo_info(path, what[1]))
                if rest == ["commits"]:   # not "log": content blockers drop /log? URLs
                    return self.json(200, log(path, q.get("ref", ""), q.get("q", "").strip(),
                                              q.get("path", ""), int(q.get("skip", "0") or 0)))
                if rest == ["commit"]:
                    return self.json(200, commit(path, q.get("sha", ""), q.get("patch") != "0"))
                if rest == ["wip"]:
                    return self.json(200, wip(path))
                if rest == ["tree"]:
                    return self.json(200, tree(path))
                if rest == ["file"]:
                    if q.get("rev"):
                        return self.json(200, read_blob(path, q["rev"], q.get("path", "")))
                    return self.json(200, read_file(path, q.get("path", "")))
            raise Fail(404, "not found")
        except Fail as e:
            self.json(e.code, {"error": str(e)})
        except Exception as e:
            import traceback
            traceback.print_exc()
            self.json(500, {"error": "%s: %s" % (type(e).__name__, e)})

    def static(self, rel):
        full = os.path.realpath(os.path.join(STATIC, rel))
        if not full.startswith(STATIC + os.sep) or not os.path.isfile(full):
            raise Fail(404, "not found")
        kind = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if kind in ("text/javascript", "application/javascript") or full.endswith((".js", ".mjs")):
            kind = "text/javascript"
        if kind.startswith("text/"):
            kind += "; charset=utf-8"
        with open(full, "rb") as fh:
            self.send(200, fh.read(), kind)

    def do_POST(self):
        if not self.ours():
            return self.json(403, {"error": "unexpected Host header"})
        if self.path != "/api/notes":
            return self.json(404, {"error": "not found"})
        # any page open in the browser can post here; only this one may write.
        # A cross-site JSON post needs a preflight this server never answers.
        port = self.server.server_port
        if self.headers.get("Origin") not in ("http://%s:%d" % (HOST, port), "http://localhost:%d" % port):
            return self.json(403, {"error": "this origin may not write notes"})
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.json(415, {"error": "expected application/json"})
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if size > 1024 * 1024:
                raise Fail(413, "note too large")
            body = json.loads(self.rfile.read(size))
            remove, add = body.get("remove"), body.get("add")
            for v in (remove, add):
                if v is not None and not isinstance(v, str):
                    raise Fail(400, "remove and add must be strings")
            if remove is None and not add:
                raise Fail(400, "nothing to do")
            self.json(200, self.notes(change_notes(remove, add)))
        except Fail as e:
            self.json(e.code, dict(self.notes(read_notes()), error=str(e)))
        except (ValueError, OSError) as e:
            self.json(400, {"error": str(e)})

    def log_message(self, fmt, *args):
        pass


def main():
    ap = argparse.ArgumentParser(description="Serve the repos in a folder, or one repo, on %s." % HOST)
    ap.add_argument("repos", help="a repo, or a folder whose subdirectories are repos, e.g. ~/repos")
    ap.add_argument("--open", action="store_true", help="open the page in the browser")
    ap.add_argument("--port", type=int,
                    help="listen on this port only; default the first free one from %d" % PORT)
    ap.add_argument("-o", "--output", default=os.path.join(HERE, "notes.txt"),
                    help="the notes file, default notes.txt beside this script")
    args = ap.parse_args()
    global NOTES
    NOTES = os.path.abspath(os.path.expanduser(args.output))
    if not os.path.isdir(os.path.dirname(NOTES)):
        sys.exit("no such directory for the notes: " + args.output)
    root = os.path.abspath(os.path.expanduser(args.repos))
    if not os.path.isdir(root):
        sys.exit("no such directory: " + args.repos)
    # a repo is served as the only repo of its parent folder, so every path and
    # note stays <root>/<repo>/<file> either way
    only = None
    if is_repo(root):
        root, only = os.path.split(root)
    # the same port each time keeps open tabs working across a restart and the
    # page's settings (localStorage is per origin), so the first free one from
    # PORT is taken rather than any free one
    ports = [args.port] if args.port else range(PORT, PORT + PORTS)
    for port in ports:
        try:
            server = ThreadingHTTPServer((HOST, port), Handler)
            break
        except OSError as e:
            error = e
    else:
        tried = str(args.port) if args.port else "%d-%d" % (PORT, PORT + PORTS - 1)
        sys.exit("cannot listen on %s:%s — %s" % (HOST, tried, error.strerror))
    server.root, server.only = root, only
    url = "http://%s:%d/" % (HOST, server.server_port)
    what = "repo " + tilde(os.path.join(root, only)) if only else "repos in " + tilde(root)
    print("vibe-tracker on %s · %s · notes in %s" % (url, what, tilde(NOTES)), flush=True)
    if args.open:
        opener = shutil.which("termux-open-url") or shutil.which("xdg-open")
        if opener:
            subprocess.Popen([opener, url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
