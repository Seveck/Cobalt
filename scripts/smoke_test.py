#!/usr/bin/env python3
"""End-to-end smoke test of a built Cobalt binary, the way AIs and people use it.

Runs on Linux, macOS and Windows in a throwaway home folder (never the real one):

  python3 scripts/smoke_test.py --exe target/debug/cobalt --models <dir with multilingual-e5-small>

On Linux run it inside `dbus-run-session` (and `xvfb-run` without a display) so the background
Cobalt it starts does not meet another running Cobalt. Exits non-zero on the first failure.
"""

import argparse
import http.server
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok)))
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  -- ' + detail) if detail and not ok else ''}", flush=True)
    if not ok:
        raise SystemExit(f"smoke test failed: {name}: {detail}")


# A local stand-in for the GitHub "latest release" API (debug builds read COBALT_DEV_UPDATE_API).
FAKE_RELEASE = {
    "tag_name": "v9.9.9",
    "html_url": "https://github.com/Seveck/Cobalt/releases",
    "body": "Smoke test release",
    "published_at": "2026-01-01T00:00:00Z",
    "draft": False,
    "prerelease": False,
}


class _FakeReleaseHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps(FAKE_RELEASE).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


_fake_server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _FakeReleaseHandler)
threading.Thread(target=_fake_server.serve_forever, daemon=True).start()
FAKE_RELEASE_API = f"http://127.0.0.1:{_fake_server.server_address[1]}/releases/latest"


class Env:
    def __init__(self, exe, root):
        self.exe = str(exe)
        self.home = root / "home"
        self.cobalt_home = self.home / ".cobalt"
        self.project = root / "project"
        for d in (self.home, self.cobalt_home, self.project):
            d.mkdir(parents=True, exist_ok=True)
        env = dict(os.environ)
        env.update(
            HOME=str(self.home),
            USERPROFILE=str(self.home),
            APPDATA=str(self.home / "AppData" / "Roaming"),
            LOCALAPPDATA=str(self.home / "AppData" / "Local"),
            XDG_CONFIG_HOME=str(self.home / ".config"),
            COBALT_HOME=str(self.cobalt_home),
            COBALT_DEV_AUTO_SETUP="1",
            COBALT_DEV_PRETEND_VERSION="0.1.0",
            COBALT_DEV_UPDATE_API=FAKE_RELEASE_API,
            RUST_LOG="warn",
        )
        self.env = env
        self.daemon = None

    def run(self, *args, stdin=None):
        return subprocess.run(
            [self.exe, *args],
            input=stdin,
            capture_output=True,
            env=self.env,
            cwd=self.project,
            timeout=120,
        )

    def start_daemon(self):
        (self.cobalt_home / "daemon.token").unlink(missing_ok=True)
        log = open(self.cobalt_home.parent / "daemon.log", "ab")
        self.daemon = subprocess.Popen(
            [self.exe, "--headless"], env=self.env, cwd=self.project, stdout=log, stderr=log
        )
        deadline = time.time() + 180
        token = self.cobalt_home / "daemon.token"
        while time.time() < deadline:
            if token.exists() and self.daemon.poll() is None:
                time.sleep(2)
                return
            if self.daemon.poll() is not None:
                raise SystemExit(f"Cobalt exited early ({self.daemon.returncode}); see daemon.log")
            time.sleep(1)
        raise SystemExit("Cobalt did not start in 180 s")

    def stop_daemon(self):
        if self.daemon and self.daemon.poll() is None:
            self.daemon.terminate()
            try:
                self.daemon.wait(timeout=30)
            except subprocess.TimeoutExpired:
                self.daemon.kill()
                self.daemon.wait(timeout=30)
        self.daemon = None
        time.sleep(2)


class Session:
    """One MCP session over `cobalt --mcp-stdio`, like an AI client."""

    def __init__(self, env, client="claude-code"):
        self.p = subprocess.Popen(
            [env.exe, "--mcp-stdio"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=env.env,
            cwd=env.project,
        )
        self.next_id = 0
        self.request("initialize", {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": client, "version": "1"},
        })
        self.send_raw(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}).encode())

    def send_raw(self, line):
        self.p.stdin.write(line + b"\n")
        self.p.stdin.flush()

    def read(self, want):
        while True:
            line = self.p.stdout.readline()
            if not line:
                raise SystemExit("MCP session closed without an answer")
            msg = json.loads(line)
            if msg.get("id") == want:
                return msg

    def request(self, method, params, raw_encoding=None):
        self.next_id += 1
        msg = {"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params}
        text = json.dumps(msg, ensure_ascii=False)
        self.send_raw(text.encode(raw_encoding or "utf-8"))
        return self.read(self.next_id)

    def call(self, tool, args, raw_encoding=None):
        res = self.request("tools/call", {"name": tool, "arguments": args}, raw_encoding)
        result = res.get("result", {})
        text = "".join(c.get("text", "") for c in result.get("content", []))
        return result.get("structuredContent") or {}, text, bool(result.get("isError"))

    def close(self):
        try:
            self.p.stdin.close()
            self.p.wait(timeout=20)
        except Exception:
            self.p.kill()


def hits(structured):
    return structured.get("results") or []


# The search model a new install uses (Eco default, cobalt_core::engine::MODEL_GRANITE_97M_R2).
DEFAULT_MODEL = "granite-embedding-97m-multilingual-r2"


def seed_models(env, models, model_id=DEFAULT_MODEL):
    """Copies the installed search model into the throwaway home (no download)."""
    target = env.cobalt_home / "models" / model_id
    if not target.exists():
        shutil.copytree(models / model_id, target)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", required=True)
    ap.add_argument("--models", required=True, help=f"folder holding {DEFAULT_MODEL}/")
    ap.add_argument("--keep", action="store_true", help="keep the throwaway home")
    a = ap.parse_args()
    exe = Path(a.exe).resolve()
    root = Path(tempfile.mkdtemp(prefix="cobalt-smoke-"))
    env = Env(exe, root)
    print(f"throwaway home: {root}", flush=True)
    try:
        run_all(env, Path(a.models))
    finally:
        env.stop_daemon()
        if not a.keep:
            shutil.rmtree(root, ignore_errors=True)
    print(f"\nALL {len(RESULTS)} CHECKS PASSED on {sys.platform}")


def run_all(env, models):
    # 1. The command line answers without opening a window.
    out = env.run("--version")
    check("--version prints the version", out.returncode == 0 and out.stdout.decode().startswith("Cobalt "), out.stdout.decode())
    out = env.run("--help")
    check("--help lists --connect", out.returncode == 0 and "--connect" in out.stdout.decode(), out.stdout.decode())
    out = env.run("--connect", "nobody")
    check("--connect rejects an unknown AI", out.returncode == 2)

    # 2. `cobalt --connect` sets an AI up completely (Codex: TOML config + AGENTS.md).
    out = env.run("--connect", "codex")
    text = out.stdout.decode()
    codex = env.home / ".codex"
    check("--connect codex succeeds", out.returncode == 0 and "now connected" in text, text + out.stderr.decode())
    config = (codex / "config.toml").read_text(encoding="utf-8")
    check("codex: MCP entry written", "[mcp_servers.cobalt]" in config and "--mcp-stdio" in config, config)
    check("codex: instructions written", (codex / "AGENTS.md").exists())
    check("codex: session hooks written", "cobalt" in config and "--hook" in config, config)
    out = env.run("--connect", "codex")
    check("--connect again changes nothing", out.returncode == 0 and "Nothing changed" in out.stdout.decode(), out.stdout.decode())

    # 3. An AI that connected itself halfway (like `claude mcp add`) is completed on first contact.
    (env.home / ".claude").mkdir(exist_ok=True)
    (env.home / ".claude.json").write_text(json.dumps({"mcpServers": {"cobalt": {
        "type": "stdio", "command": env.exe, "args": ["--mcp-stdio"]}}}), encoding="utf-8")
    seed_models(env, models)
    env.start_daemon()
    s = Session(env, "claude-code")
    deadline = time.time() + 30
    settings = env.home / ".claude" / "settings.json"
    while time.time() < deadline and not settings.exists():
        time.sleep(1)
    check("half-connected AI: session hooks added", settings.exists())
    hooks = json.loads(settings.read_text(encoding="utf-8")).get("hooks", {})
    check("half-connected AI: SessionStart and Stop hooks", "SessionStart" in hooks and "Stop" in hooks, str(hooks))
    check("half-connected AI: instructions added", (env.home / ".claude" / "CLAUDE.md").exists())
    s.close()

    # 4. Saving and searching with accents (UTF-8, unaccented, legacy Windows code page, mangled).
    notes = [
        "Decisión: la autenticación usa sesiones con cookie, no JWT, porque el cliente es una única web.",
        "Corrección: la migración de categorías fallaba por una tilde mal codificada en «Electrónica».",
        "Preferencia: las páginas de configuración muestran el botón «Guardar» abajo a la derecha.",
        "Decisión: los precios se guardan en céntimos (enteros) para evitar errores de redondeo.",
    ]
    s = Session(env)
    deadline = time.time() + 240
    while True:
        st, text, err = s.call("save_memory", {"content": notes[0], "category": "decision", "confidence": 1, "project": "global"})
        if not err or time.time() > deadline:
            break
        time.sleep(3)
    check("save with accents", not err, text)
    for n in notes[1:]:
        st, text, err = s.call("save_memory", {"content": n, "category": "decision", "confidence": 1, "project": "global"})
        check("save with accents", not err, text)
    s.close()

    def top(query, encoding=None):
        sess = Session(env)
        st, text, err = sess.call("search_memory", {"query": query, "project": "global"}, encoding)
        sess.close()
        r = hits(st)
        return r, (r[0].get("content") or "") if r else "", text

    for query, expect, enc in [
        ("decisión autenticación", "autenticación usa sesiones", None),
        ("decision autenticacion", "autenticación usa sesiones", None),
        ("decisión autenticación", "autenticación usa sesiones", "cp1252"),
        ("decisi?n autenticaci?n", "autenticación usa sesiones", None),
        ("tilde Electrónica", "Electrónica", None),
        ("céntimos redondeo", "céntimos", None),
    ]:
        r, first, text = top(query, enc)
        check(f"search {query!r}{' (' + enc + ')' if enc else ''}", expect in first, text[:300])

    # 5. Several results, the session repeat marker and refetching by id.
    s = Session(env)
    st, text, _ = s.call("search_memory", {"query": "decisión", "project": "global"})
    many = hits(st)
    check("search returns several results", len(many) >= 2, text[:300])
    st2, text2, _ = s.call("search_memory", {"query": "decisión", "project": "global"})
    again = hits(st2)
    check("repeat in the same session is marked already sent", any(h.get("already_sent") for h in again), text2[:300])
    ids = [h["id"] for h in many[:2]]
    st3, text3, _ = s.call("search_memory", {"ids": ids, "project": "global"})
    check("refetch by id returns the text", all(h.get("content") for h in hits(st3)) and len(hits(st3)) == 2, text3[:300])
    s.close()

    # 6. Optional coordinate tool: `status` is understood as `list`.
    env.stop_daemon()
    db = sqlite3.connect(env.cobalt_home / "cobalt.db")
    row = db.execute("SELECT value_json FROM app_config WHERE key='mcp'").fetchone()
    mcp = json.loads(row[0]) if row else {}
    mcp["optional_tools"] = ["coordinate"]
    db.execute("INSERT OR REPLACE INTO app_config(key, value_json, updated_at) VALUES ('mcp', ?, '2026-01-01T00:00:00.000Z')", (json.dumps(mcp),))
    db.commit()
    db.close()
    env.start_daemon()
    s = Session(env)
    st, text, err = s.call("coordinate", {"action": "claim", "scope": "task:smoke", "project": str(env.project)})
    check("coordinate claim", not err, text)
    st, text, err = s.call("coordinate", {"action": "status", "project": str(env.project)})
    check("coordinate status works like list", not err and "smoke" in text, text)
    s.close()

    # 7. A handoff the user asked for wins over the automatic one written when a turn ends.
    s = Session(env)
    st, text, err = s.call("create_handoff", {"summary": "MANUAL handoff: continue with the release checklist.", "project": str(env.project)})
    check("create a manual handoff", not err, text)
    s.close()
    transcript = env.project / "transcript.jsonl"
    transcript.write_text(json.dumps({"type": "assistant", "message": {"content": [
        {"type": "text", "text": "Automatic note: I stopped after the tests."}]}}) + "\n", encoding="utf-8")
    payload = json.dumps({"hook_event_name": "Stop", "session_id": "smoke", "cwd": str(env.project),
                          "transcript_path": str(transcript)})
    out = env.run("--hook", "claude", stdin=payload.encode())
    check("Stop hook accepted", out.returncode == 0, out.stderr.decode())
    time.sleep(2)
    s = Session(env, "codex")
    st, text, err = s.call("resume_handoff", {"project": str(env.project)})
    check("resume returns the manual handoff, not the newer automatic one", "MANUAL handoff" in text, text)
    s.close()

    # 8. Each memory is checked against its own version of the file.
    f = env.project / "server.toml"
    f.write_text("port = 8080\n", encoding="utf-8")
    s = Session(env)
    st, text, err = s.call("save_memory", {"content": "The HTTP port of the API server is 8080, set in server.toml.", "category": "code",
                                           "original_file_path": str(f), "project": str(env.project)})
    check("save linked to a file", not err, text)
    old_id = st.get("memory_id")
    s.close()
    f.write_text("port = 9090\nworkers = 8\n", encoding="utf-8")
    s = Session(env)
    st, text, err = s.call("save_memory", {"content": "Eight worker threads handle requests; raise them only after load tests.", "category": "decision",
                                           "original_file_path": str(f), "project": str(env.project)})
    check("second save linked to the same file", not err and st.get("action") == "inserted", text)
    new_id = st.get("memory_id")
    s.close()
    s = Session(env)
    st, text, _ = s.call("search_memory", {"ids": [old_id, new_id], "project": str(env.project)})
    by_id = {h["id"]: h for h in hits(st)}
    check("older memory of a changed file is flagged", by_id.get(old_id, {}).get("file_changed") is True, text[:500])
    check("memory saved after the change is current",
          new_id in by_id and by_id[new_id].get("file_changed") is not True and not by_id[new_id].get("source_state"), text[:500])
    s.close()

    # 9. Update notice: a background Cobalt finds the newer release (served by a local fake
    # release API, so GitHub rate limits never skip it) and the AI is told.
    latest = FAKE_RELEASE["tag_name"]
    if latest:
        deadline = time.time() + 60
        text = ""
        while time.time() < deadline:
            s = Session(env)
            _, text, _ = s.call("list_project_rules", {"project": str(env.project)})
            s.close()
            if "UPDATE Cobalt" in text:
                break
            time.sleep(4)
        check("AI is told about the newer Cobalt", "UPDATE Cobalt" in text and latest.lstrip("v") in text, text[:300])
        payload = json.dumps({"hook_event_name": "SessionStart", "session_id": "smoke2", "cwd": str(env.project), "source": "startup"})
        tries = []
        for _ in range(2):
            started = time.time()
            out = env.run("--hook", "claude", stdin=payload.encode())
            tries.append(f"{time.time() - started:.1f}s exit={out.returncode} out={out.stdout.decode()[:120]!r} err={out.stderr.decode()[-300:]!r}")
            if "UPDATE Cobalt" in out.stdout.decode():
                break
            time.sleep(5)
        print("      session-start hook:", " | ".join(tries), flush=True)
        check("session-start context carries the update line", "UPDATE Cobalt" in out.stdout.decode(), " | ".join(tries))


if __name__ == "__main__":
    main()
