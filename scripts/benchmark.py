#!/usr/bin/env python3
"""Repeatable benchmark: an AI working on a real codebase with and without Cobalt.

Corpus: this repository at the current commit (`git archive HEAD`), so anyone can repeat it.
Cobalt runs in a throwaway home (nothing of the machine's own Cobalt is read or changed).

What is measured
  1. Context tokens: to answer a developer question without Cobalt the AI has to read the file
     that holds the answer (counted as if it already knew which file to open: a lower bound in
     favour of "without"); with Cobalt it gets the search result. Hit rate is reported too.
  2. Response time: search, save and session-start context latency (warm and first call).
  3. Re-explaining: decisions told to one AI are asked for by another AI in a new session.
  4. Machine cost: start-up time, memory (RSS), CPU while idle and while indexing, disk.

Usage
  python scripts/benchmark.py --exe <cobalt binary> --models <dir with the model folder> [--model <id>]
         [--out results.json] [--label "Cobalt 0.1.2"]
Needs: tiktoken, psutil (pip install tiktoken psutil). Linux: run under `dbus-run-session` when
another Cobalt is open (single-instance lock).
"""

import argparse
import json
import os
import platform
import shutil
import signal
import sqlite3
import statistics
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from pathlib import Path

# Stop signals are taken by one thread that learns who sent them (see watch_stop_signals). They
# are blocked before any library starts its own threads, or one of those would die of them.
STOP_SIGNALS = {signal.SIGTERM, signal.SIGHUP, signal.SIGINT}
signal.pthread_sigmask(signal.SIG_BLOCK, STOP_SIGNALS)

import psutil  # noqa: E402
import tiktoken  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke_test import DEFAULT_MODEL, Env, Session, hits, seed_models  # noqa: E402

ENC = tiktoken.get_encoding("cl100k_base")
REPO = Path(__file__).resolve().parent.parent


def tokens(text):
    return len(ENC.encode(text, disallowed_special=()))


# Developer questions about this codebase and the file(s) that answer them.
QUESTIONS = [
    ("¿Dónde se define la versión del esquema de la base de datos?", ["crates/cobalt-core/src/lib.rs"]),
    ("How does the stdio bridge handle a line that is not valid UTF-8?", ["crates/cobalt-mcp/src/socket.rs"]),
    ("¿Cómo detecta Cobalt claves secretas y tokens de alta entropía?", ["crates/cobalt-core/src/scrubber.rs"]),
    ("How is the Qdrant sidecar started and how does it wait until it is ready?", ["crates/cobalt-core/src/engines/sidecar.rs"]),
    ("¿Cada cuánto tiempo busca actualizaciones la aplicación de escritorio?", ["src-tauri/src/commands_update.rs"]),
    ("How are SQLite schema migrations applied on start-up?", ["crates/cobalt-store/src/db.rs"]),
    ("¿Qué partes conecta el comando cobalt --connect además de la entrada MCP?", ["crates/cobalt-mcp/src/setup.rs", "src-tauri/src/lib.rs"]),
    ("How is a path inside a git worktree mapped to the main checkout?", ["crates/cobalt-mcp/src/project.rs"]),
    ("¿Cómo se cifra un respaldo exportado con contraseña?", ["crates/cobalt-ingest/src/transfer.rs"]),
    ("What context does the SessionStart hook give to the AI?", ["crates/cobalt-mcp/src/capture.rs"]),
    ("¿Qué columnas tiene la tabla de proyectos?", ["crates/cobalt-store/src/schema.sql"]),
    ("How does the token firewall recognise a pasted log dump?", ["crates/cobalt-core/src/firewall.rs"]),
    ("¿Con qué codificación BPE se cuentan los tokens?", ["crates/cobalt-embeddings/src/tokens.rs", "crates/cobalt-core/src/enums.rs"]),
    ("How are .memoryignore rules parsed and matched?", ["crates/cobalt-core/src/memoryignore.rs"]),
    ("¿Qué acciones acepta la herramienta coordinate?", ["crates/cobalt-core/src/mcp.rs", "docs/MCP_SPEC.md"]),
    ("How does the update notice in the UI avoid missing a pending update?", ["src/components/shell/UpdateNotice.tsx"]),
    ("¿Cómo se calcula el ahorro de tokens que muestra Cobalt?", ["crates/cobalt-core/src/telemetry.rs", "crates/cobalt-store/src/telemetry.rs"]),
    ("Where are the MCP entries written for each AI client like Claude Code or Codex?", ["crates/cobalt-core/src/connectors.rs"]),
    ("¿Cómo se encuentra el proyecto al que pertenece una carpeta?", ["crates/cobalt-store/src/repositories.rs"]),
    ("Which local embedding model runs through ONNX and how are vectors computed?", ["crates/cobalt-embeddings/src/onnx.rs"]),
]

# Control questions written after the search was tuned on QUESTIONS, never used to tune it.
HELDOUT = [
    ("¿Cómo se bloquea sola la bóveda cifrada tras un rato sin uso?", ["src-tauri/src/lib.rs", "crates/cobalt-core/src/vault.rs"]),
    ("¿Cuántos puntos de restauración se conservan y cuándo se borran los viejos?", ["crates/cobalt-store/src/snapshots.rs", "src-tauri/src/lib.rs"]),
    ("¿Cómo se decide que una memoria nueva es un duplicado de otra?", ["crates/cobalt-store/src/memory.rs", "crates/cobalt-store/src/lifecycle.rs"]),
    ("¿Cómo evitan varias IAs editar el mismo archivo a la vez?", ["crates/cobalt-store/src/coordination.rs", "crates/cobalt-core/src/coordination.rs"]),
    ("¿Cómo se importan conversaciones antiguas de otras IAs?", ["crates/cobalt-ingest/src/past_life.rs"]),
    ("¿Dónde se abre la ventana de nota rápida?", ["src-tauri/src/desktop.rs"]),
    ("¿Cómo se descarga y se verifica un modelo de embeddings?", ["crates/cobalt-core/src/engines/downloader.rs"]),
    ("¿Cómo se agrupan las memorias en temas para el grafo?", ["crates/cobalt-store/src/semantic_clusters.rs"]),
    ("When does a Cobalt started in the background by an AI exit on its own?", ["src-tauri/src/lib.rs"]),
    ("How are usage statistics aggregated per hour?", ["crates/cobalt-store/src/telemetry.rs", "crates/cobalt-store/src/usage_hourly.sql", "crates/cobalt-store/src/usage_stats.rs"]),
    ("How does the assistant call a local Ollama model?", ["crates/cobalt-assistant/src/provider.rs"]),
    ("What does uninstalling remove from each AI tool's configuration?", ["crates/cobalt-mcp/src/uninstall.rs"]),
    ("How is an automatic handoff written when an AI session stops?", ["crates/cobalt-mcp/src/capture.rs"]),
    ("How does OCR read text from scanned PDFs and images?", ["crates/cobalt-ingest/src/ocr.rs", "crates/cobalt-ingest/src/paddle_ocr.rs"]),
    ("How does the file watcher react when watched files change?", ["crates/cobalt-ingest/src/watcher.rs"]),
    ("How is the vector index stored and searched with sqlite-vec?", ["crates/cobalt-store/src/vector.rs"]),
]

# Fresh control set (2026-12-15), written BEFORE the next search changes and frozen: one question
# per file, files drawn at random (random.Random(20261215).sample of 24) from the 217 source files
# of a5e99f2 with 60+ lines that no other question used (tests, i18n, mod/main excluded); the first
# 20 drawn, alternating Spanish and English. Phrased as a developer would ask, without the code's
# identifiers. Answer keys come from the code. The published accuracy is measured on this set.
FRESH = [
    ("¿Cómo evita el mapa 3D que los nodos se amontonen cuando un bloque tiene miles de memorias?", ["src/components/canvas3d/custom/positions.ts"]),
    ("How does Cobalt add its rules to an AI's global instructions without touching the user's own text?", ["crates/cobalt-mcp/src/capture_install.rs"]),
    ("¿Cómo busca la página de Ayuda dentro del manual sin importar las tildes?", ["src/components/help/HelpView.tsx"]),
    ("Why are the main screens of the desktop app loaded lazily?", ["src/App.tsx"]),
    ("¿Qué principios explica la pantalla de bienvenida de Cobalt?", ["src/components/onboarding/WelcomeExplainer.tsx"]),
    ("What happens when someone drags files onto the Cobalt window?", ["src/components/projects/DropIngestHost.tsx"]),
    ("¿Cómo se evita que una fecha sin hora salga un día antes en las estadísticas por la zona horaria?", ["src/components/stats/statsHelpers.ts"]),
    ("How long does the live activity card on the 3D map stay visible?", ["src/components/canvas3d/SynapticHud.tsx"]),
    ("¿Por qué el menú de acciones de una carpeta no queda recortado dentro de la barra lateral?", ["src/components/projects/FolderRowMenu.tsx"]),
    ("How does the frontend avoid reloading the graph over and over when the database changes in bursts?", ["src/stores/memory.ts"]),
    ("¿Por qué todas las escrituras de memoria pasan por un único proceso de Cobalt?", ["crates/cobalt-mcp/src/daemon.rs"]),
    ("How does Cobalt protect personal data when someone reports a bug?", ["src/lib/reportIssue.ts"]),
    ("¿Cómo se instala un modelo de embeddings desde la app y cómo se informa el progreso de la descarga?", ["src-tauri/src/commands.rs"]),
    ("Why does every desktop command take a single parameter with the same name?", ["crates/cobalt-core/src/ipc.rs"]),
    ("¿Qué motores de reconocimiento de texto en imágenes se pueden elegir en Ajustes?", ["src/components/settings/OcrSettingsSection.tsx"]),
    ("How can the window open before the embedding model has finished loading?", ["src-tauri/src/state.rs"]),
    ("¿Qué etapas atraviesa una importación de archivos y cómo termina?", ["crates/cobalt-core/src/transfer.rs"]),
    ("Where do memories saved by an AI without a known project end up, and how are they moved?", ["src/components/projects/UnsortedMemoriesPanel.tsx"]),
    ("¿Cómo se abre en el mapa 3D un grupo de memorias desde el Asistente?", ["src/components/assistant/AssistantGroupsList.tsx"]),
    ("How does an error in the Rust code reach the frontend or an AI client?", ["crates/cobalt-core/src/error.rs"]),
]

# What the answer must contain, taken from the code (not from search results): every group must
# match, any term of a group is enough (case-insensitive). Counts answers found in a guide or a
# spec too, not only in the source file.
ANSWER_KEYS = {
    "¿Dónde se define la versión del esquema de la base de datos?": [["schema_version"]],
    "How does the stdio bridge handle a line that is not valid UTF-8?": [["1252", "encoding_rs"]],
    "¿Cómo detecta Cobalt claves secretas y tokens de alta entropía?": [["entrop"], ["shannon", "threshold", "umbral", "4.3"]],
    "How is the Qdrant sidecar started and how does it wait until it is ready?": [["readyz"]],
    "¿Cada cuánto tiempo busca actualizaciones la aplicación de escritorio?": [["6 horas", "6 hours", "recheck_interval", "6 * 60 * 60"]],
    "How are SQLite schema migrations applied on start-up?": [["user_version", "fn migrate"]],
    "¿Qué partes conecta el comando cobalt --connect además de la entrada MCP?": [["hook", "gancho", "relevo"], ["instruction", "instrucci"]],
    "How is a path inside a git worktree mapped to the main checkout?": [["worktree"], ["main checkout", "main_checkout", "commondir", "gitdir"]],
    "¿Cómo se cifra un respaldo exportado con contraseña?": [["aes-256", "aes256", "argon2"]],
    "What context does the SessionStart hook give to the AI?": [["rule", "regla", "law"], ["handoff", "traspaso", "relevo"]],
    "¿Qué columnas tiene la tabla de proyectos?": [["root_path"], ["color_hex"]],
    "How does the token firewall recognise a pasted log dump?": [["log_dump", "log dump", "looks_like_log"]],
    "¿Con qué codificación BPE se cuentan los tokens?": [["cl100k", "o200k"]],
    "How are .memoryignore rules parsed and matched?": [["memoryignore"], ["gitignore", "glob", "pattern", "patrón"]],
    "¿Qué acciones acepta la herramienta coordinate?": [["claim"], ["release"], ["list", "board"]],
    "How does the update notice in the UI avoid missing a pending update?": [["listen"], ["pending"]],
    "¿Cómo se calcula el ahorro de tokens que muestra Cobalt?": [["avoided", "evitad", "saved_tokens"]],
    "Where are the MCP entries written for each AI client like Claude Code or Codex?": [["mcpservers", "mcp_servers"]],
    "¿Cómo se encuentra el proyecto al que pertenece una carpeta?": [["root_path", "resolve_project_by_path", "find_project_at_path"]],
    "Which local embedding model runs through ONNX and how are vectors computed?": [["e5"], ["onnx", "fastembed"]],
    "¿Cómo se bloquea sola la bóveda cifrada tras un rato sin uso?": [["auto_lock", "auto-lock", "autolock", "se bloquea", "bloqueo automático", "locks after"]],
    "¿Cuántos puntos de restauración se conservan y cuándo se borran los viejos?": [["snapshots_keep", "10 más recientes", "10 most recent", "30 días", "30 days"]],
    "¿Cómo se decide que una memoria nueva es un duplicado de otra?": [["dedup_threshold", "duplicate_threshold", "0.85", "0.90", "0,85", "0,90"]],
    "¿Cómo evitan varias IAs editar el mismo archivo a la vez?": [["claim", "reserva"]],
    "¿Cómo se importan conversaciones antiguas de otras IAs?": [["past_life", "past life", "conversations.json", "exportaciones", "exports"]],
    "¿Dónde se abre la ventana de nota rápida?": [["quicknote", "quick note", "nota rápida"], ["window", "ventana", "shortcut", "atajo"]],
    "¿Cómo se descarga y se verifica un modelo de embeddings?": [["sha256", "sha-256", "checksum", "hash"], ["download", "descarg"]],
    "¿Cómo se agrupan las memorias en temas para el grafo?": [["cluster"]],
    "When does a Cobalt started in the background by an AI exit on its own?": [["15 min", "idle_exit", "15 minutos", "15 minutes"]],
    "How are usage statistics aggregated per hour?": [["usage_hourly", "hourly", "por hora", "per hour"]],
    "How does the assistant call a local Ollama model?": [["ollama"], ["11434", "/api/"]],
    "What does uninstalling remove from each AI tool's configuration?": [["uninstall", "desinstal"], ["mcpservers", "mcp_servers", "hook", "backup", "copia"]],
    "How is an automatic handoff written when an AI session stops?": [["handoff"], ["is_auto", "[auto]", "stop"]],
    "How does OCR read text from scanned PDFs and images?": [["ocr"], ["paddle"], ["pdf"]],
    "How does the file watcher react when watched files change?": [["watch"], ["debounce", "coalesc", "event", "burst"]],
    "How is the vector index stored and searched with sqlite-vec?": [["sqlite-vec", "sqlite_vec", "vec0"]],
    # FRESH
    "¿Cómo evita el mapa 3D que los nodos se amontonen cuando un bloque tiene miles de memorias?": [["min_pitch"], ["sample", "shrink"]],
    "How does Cobalt add its rules to an AI's global instructions without touching the user's own text?": [["cobalt:begin"], [".bak", "backup"]],
    "¿Cómo busca la página de Ayuda dentro del manual sin importar las tildes?": [["nfd", "accent-free"]],
    "Why are the main screens of the desktop app loaded lazily?": [["lazy("], ["startup", "ram", "code splitting"]],
    "¿Qué principios explica la pantalla de bienvenida de Cobalt?": [["notelemetry", "telemetr"], ["nodelete", "opensource"]],
    "What happens when someone drags files onto the Cobalt window?": [["ingest_paths", "dónde guardarlo"]],
    "¿Cómo se evita que una fecha sin hora salga un día antes en las estadísticas por la zona horaria?": [["off-by-one", "parsecalendardate"]],
    "How long does the live activity card on the 3D map stay visible?": [["auto_hide_ms", "5_000"]],
    "¿Por qué el menú de acciones de una carpeta no queda recortado dentro de la barra lateral?": [["portal"], ["clipped", "scrollable"]],
    "How does the frontend avoid reloading the graph over and over when the database changes in bursts?": [["cooldown"]],
    "¿Por qué todas las escrituras de memoria pasan por un único proceso de Cobalt?": [["only writer"], ["serialized", "serializ"]],
    "How does Cobalt protect personal data when someone reports a bug?": [["redactpersonalpaths", "account name", "nothing is sent"]],
    "¿Cómo se instala un modelo de embeddings desde la app y cómo se informa el progreso de la descarga?": [["install_engine"], ["download-progress"]],
    "Why does every desktop command take a single parameter with the same name?": [["args"], ["camelcase", "snake_case"]],
    "¿Qué motores de reconocimiento de texto en imágenes se pueden elegir en Ajustes?": [["paddle"], ["ocrs"]],
    "How can the window open before the embedding model has finished loading?": [["defer_engine", "activate_engine"]],
    "¿Qué etapas atraviesa una importación de archivos y cómo termina?": [["scanning"], ["embedding"], ["completed"], ["cancelled", "failed"]],
    "Where do memories saved by an AI without a known project end up, and how are they moved?": [["unsorted", "sin clasificar"], ["patch_memory", "bulk-move", "move"]],
    "¿Cómo se abre en el mapa 3D un grupo de memorias desde el Asistente?": [["opengroupin3d"]],
    "How does an error in the Rust code reach the frontend or an AI client?": [["errorpayload"], ["kind"]],
}


def answer_found(question, text):
    text = text.lower()
    return all(any(term in text for term in group) for group in ANSWER_KEYS[question])


# Project decisions told to one AI, then asked for by another AI with different words.
DECISIONS = [
    ("Decisión: los precios se guardan en céntimos (enteros) para evitar errores de redondeo con decimales.",
     "¿En qué unidad guardamos los precios?"),
    ("Decision: authentication uses httpOnly session cookies, not JWT, because there is a single web client.",
     "What did we choose for login sessions and why?"),
    ("Fix: the nightly import crashed because the CSV had a UTF-8 BOM; the reader now strips the BOM before parsing.",
     "Why did the nightly CSV import crash?"),
    ("Preferencia del usuario: respuestas cortas en español y el código y los commits en inglés.",
     "¿En qué idioma escribo el código y los commits?"),
    ("Decision: API errors follow RFC 9457 problem+json with a stable `code` field the frontend translates.",
     "What format do API errors use?"),
    ("Decisión: las imágenes subidas se convierten a WebP de máximo 1600 px en el servidor antes de guardarlas.",
     "¿Qué se hace con las imágenes que suben los usuarios?"),
    ("Fix: duplicated orders came from a double click on Pay; the button is disabled and the endpoint takes an idempotency key.",
     "How did we stop duplicate orders?"),
    ("Decision: PostgreSQL 16 in production and SQLite only for local tests, through the same repository layer.",
     "Which database do we use in production?"),
    ("Regla: nunca subir el archivo .env al repositorio; las claves van en el gestor de secretos del despliegue.",
     "¿Dónde van las claves de la aplicación?"),
    ("Decision: background jobs run on a Redis queue with at most 3 retries and exponential backoff.",
     "How many times is a failed background job retried?"),
    ("Corrección: el cálculo de envío fallaba en Bogotá porque la tabla de zonas no tenía el código postal 110111.",
     "¿Por qué fallaba el costo de envío en Bogotá?"),
    ("Decision: dates are stored in UTC and converted to the user's time zone only in the interface.",
     "How are dates stored?"),
]

# Frozen 2026-12-21, before any embedding-model comparison: decisions saved in one language and
# asked for in the other (Cobalt serves Spanish and English speakers equally). Six each way.
# Measured after DECISIONS and reported apart, so earlier results stay comparable.
CROSS_DECISIONS = [
    ("Decisión: los registros de auditoría se guardan 90 días y después se borran solos.",
     "How long do we keep the audit logs?"),
    ("Decisión: el tema oscuro es el predeterminado; el claro se activa desde el perfil.",
     "Which theme is the default, light or dark?"),
    ("Corrección: el correo de bienvenida no llegaba porque el dominio no tenía registro SPF; se añadió en el DNS.",
     "Why was the welcome email not being delivered?"),
    ("Regla: toda migración de la base de datos debe poder revertirse y se prueba antes en una copia de producción.",
     "What rules apply to database migrations?"),
    ("Decisión: las contraseñas se protegen con Argon2id y no con bcrypt.",
     "Which password hashing algorithm do we use?"),
    ("Preferencia del equipo: los pull requests se revisan en menos de 24 horas.",
     "How quickly should pull requests be reviewed?"),
    ("Decision: feature flags live in the config service and are cached for 60 seconds.",
     "¿Dónde se guardan los interruptores de funciones y cuánto tiempo se cachean?"),
    ("Fix: search results were duplicated because the index was rebuilt twice at startup; the second rebuild was removed.",
     "¿Por qué salían resultados repetidos en la búsqueda?"),
    ("Decision: uploads larger than 25 MB are rejected before they reach the server.",
     "¿Cuál es el tamaño máximo de un archivo subido?"),
    ("Rule: every public endpoint is rate limited to 100 requests per minute per IP address.",
     "¿Cuántas peticiones por minuto se permiten por cada IP?"),
    ("Decision: the mobile app only talks to the GraphQL gateway, never to the services directly.",
     "¿Con qué se comunica la aplicación móvil?"),
    ("Fix: the nightly report was empty because the job ran in UTC while the data used local time; it now uses the business time zone.",
     "¿Por qué el informe nocturno salía vacío?"),
]


def fresh_search(env, query, client="codex"):
    """One question = one new AI session. Within a session Cobalt does not resend a memory it
    already sent (it comes back as `already_sent`, without its text), so asking unrelated
    questions in one session would count answers it did find, earlier, as misses."""
    session = Session(env, client)
    try:
        return timed_call(session, "search_memory", {"query": query})
    finally:
        session.close()


def cross_language(saver, env):
    """Saves CROSS_DECISIONS with one AI and asks for them with another; ranks per direction."""
    for content, _ in CROSS_DECISIONS:
        timed_call(saver, "save_memory", {"content": content, "category": "decision", "confidence": 1})
    rows = []
    for content, question in CROSS_DECISIONS:
        st, *_ = fresh_search(env, question)
        rank = next((i + 1 for i, h in enumerate(hits(st))
                     if content[:60] in (h.get("content") or "")), None)
        rows.append({"question": question, "rank": rank,
                     "direction": "en_asks_es" if not question.startswith("¿") else "es_asks_en"})
    found = lambda d: sum(r["rank"] is not None for r in rows if r["direction"] == d)
    return {"en_question_spanish_note": f"{found('en_asks_es')}/6",
            "es_question_english_note": f"{found('es_asks_en')}/6", "per_decision": rows}


class Sampler:
    """Samples RSS and CPU of the Cobalt process (and its children) once per second."""

    def __init__(self, pid):
        self.proc = psutil.Process(pid)
        self.samples = []
        self.interference = set()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _procs(self):
        try:
            return [self.proc, *self.proc.children(recursive=True)]
        except psutil.Error:
            return [self.proc]

    def _run(self):
        for p in self._procs():
            try:
                p.cpu_percent(None)
            except psutil.Error:
                pass
        psutil.cpu_percent(None)
        while not self._stop.wait(1.0):
            rss = cpu = 0.0
            for p in self._procs():
                try:
                    rss += p.memory_info().rss
                    cpu += p.cpu_percent(None)
                except psutil.Error:
                    pass
            own = cpu / psutil.cpu_count()
            # Everything else running on the machine meanwhile (the user's own apps).
            others = max(0.0, psutil.cpu_percent(None) - own)
            self.samples.append((time.time(), rss / 2**20, own, others))
            if len(self.samples) % 10 == 0:
                self.interference |= heavy_processes()

    def start(self):
        self._thread.start()
        return self

    def stop(self):
        self._stop.set()
        self._thread.join(timeout=5)

    def window(self, start, end):
        return [s for s in self.samples if start <= s[0] <= end]


def summary(samples):
    if not samples:
        return {}
    rss = [s[1] for s in samples]
    cpu = [s[2] for s in samples]
    return {
        "rss_mb_avg": round(statistics.mean(rss), 1),
        "rss_mb_peak": round(max(rss), 1),
        "cpu_pct_avg": round(statistics.mean(cpu), 1),
        "cpu_pct_peak": round(max(cpu), 1),
        "other_processes_cpu_pct_avg": round(statistics.mean(s[3] for s in samples), 1),
        "samples": len(samples),
    }


def memory_by_process(root_proc):
    """RSS counts shared libraries in every process; USS is the memory only Cobalt uses."""
    rows = []
    for proc in [root_proc, *root_proc.children(recursive=True)]:
        try:
            info = proc.memory_full_info()
            rows.append({"name": proc.name(), "rss_mb": round(info.rss / 2**20, 1),
                         "uss_mb": round(info.uss / 2**20, 1)})
        except psutil.Error:
            pass
    return {"processes": rows, "uss_mb_total": round(sum(r["uss_mb"] for r in rows), 1)}


def pct(values, q):
    values = sorted(values)
    k = max(0, min(len(values) - 1, round(q / 100 * (len(values) - 1))))
    return round(values[k], 1)


def dir_size(path):
    return sum(f.stat().st_size for f in Path(path).rglob("*") if f.is_file())


CALL_TIMEOUT_S = 180


def timed_call(session, tool, args):
    """One MCP call; a call that never answers ends the run instead of hanging it forever."""
    box = {}

    def run():
        try:
            box["value"] = session.call(tool, args)
        except BaseException as exc:  # noqa: BLE001 - re-raised in the caller's thread
            box["error"] = exc

    start = time.perf_counter()
    worker = threading.Thread(target=run, daemon=True)
    worker.start()
    worker.join(CALL_TIMEOUT_S)
    if worker.is_alive():
        raise Invalid(f"INVALID: {tool} did not answer in {CALL_TIMEOUT_S} s")
    if "error" in box:
        raise box["error"]
    st, text, err = box["value"]
    return st, text, err, (time.perf_counter() - start) * 1000


# Builds and other heavy work that would distort the numbers if they ran at the same time.
HEAVY = {"rustc", "cargo", "cc1", "cc1plus", "ld", "ld.lld", "mold", "clang", "gcc", "dnf",
         "packagekitd", "rpm", "tracker-miner-fs-3", "baloo_file_extractor", "ffmpeg"}


def heavy_processes():
    names = set()
    for proc in psutil.process_iter(["name"]):
        if (proc.info["name"] or "") in HEAVY:
            names.add(proc.info["name"])
    return names


def on_battery():
    """Laptops slow down on battery; a run that unplugs halfway is not comparable."""
    for supply in Path("/sys/class/power_supply").glob("*"):
        try:
            if (supply / "type").read_text().strip() == "Mains":
                return (supply / "online").read_text().strip() == "0"
        except OSError:
            pass
    return False


TEXT_SUFFIXES = {".rs", ".ts", ".tsx", ".js", ".mjs", ".md", ".py", ".toml", ".json", ".sql",
                 ".yml", ".yaml", ".css", ".html", ".txt", ".sh"}


class Invalid(SystemExit):
    """The run cannot be trusted (Cobalt restarted, the machine slept...): no numbers are kept."""


class Guard:
    """Fails the run if Cobalt restarts or the machine suspends while measuring."""

    def __init__(self, env, dry_run=False):
        self.env, self.pid = env, env.daemon.pid
        self.dry_run = dry_run
        self.boot0, self.mono0 = time.clock_gettime(time.CLOCK_BOOTTIME), time.monotonic()

    def check(self, where):
        if self.env.daemon.poll() is not None:
            raise Invalid(f"INVALID: Cobalt exited during {where} (code {self.env.daemon.returncode})")
        slept = (time.clock_gettime(time.CLOCK_BOOTTIME) - self.boot0) - (time.monotonic() - self.mono0)
        if slept > 5:
            raise Invalid(f"INVALID: the machine was suspended for {slept:.0f} s (during {where})")
        if on_battery() and not self.dry_run:
            raise Invalid(f"INVALID: the machine ran on battery (during {where})")


def kill_session_leftovers():
    """Desktop services the isolated D-Bus session started (portal, secrets) outlive it and keep
    the caller's pipes open; close only the ones bound to this run's bus."""
    bus = os.environ.get("DBUS_SESSION_BUS_ADDRESS", "")
    if "/run/user/" in bus or not bus:
        return
    # Never this run itself nor what wraps it (time limit, the session runner): killing those
    # would stop the run before it writes its results.
    keep = {os.getpid(), *(p.pid for p in psutil.Process().parents())}
    for proc in psutil.process_iter(["pid"]):
        try:
            if proc.pid not in keep and proc.environ().get("DBUS_SESSION_BUS_ADDRESS") == bus:
                proc.kill()
        except psutil.Error:
            pass


def indexing_done(db):
    with sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=30) as conn:
        return bool(conn.execute(
            "SELECT COALESCE(MAX(is_watched), 0) FROM source_documents WHERE is_dir = 1").fetchone()[0])


def not_indexed(db, project):
    with sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=30) as conn:
        indexed = {Path(r[0]).resolve() for r in conn.execute(
            "SELECT file_path FROM source_documents WHERE is_dir = 0")}
    missing = []
    for path in sorted(project.rglob("*")):
        if path.is_file() and path.suffix.lower() in TEXT_SUFFIXES and path.resolve() not in indexed:
            missing.append({"file": str(path.relative_to(project)), "bytes": path.stat().st_size})
    return missing


def ask(env, questions):
    rows = []
    for question, truth in questions:
        st, text, err, ms = fresh_search(env, question, "claude-code")
        found = [(h.get("file_path") or "").replace("\\", "/") for h in hits(st)]
        hit = any(any(f.endswith(t) for t in truth) for f in found)
        sizes = [tokens((env.project / t).read_text(encoding="utf-8", errors="replace"))
                 for t in truth if (env.project / t).exists()]
        without = min(sizes) if sizes else 0  # 0 only in a --only dry run
        rank = next((i + 1 for i, h in enumerate(hits(st))
                     if answer_found(question, json.dumps(h, ensure_ascii=False))), None)
        rows.append({"question": question, "hit": hit, "answer": answer_found(question, text),
                     "answer_rank": rank, "results": len(hits(st)),
                     "tokens_with": tokens(text),
                     "tokens_without": without, "ms": round(ms, 1),
                     "returned": [f.replace(str(env.project), "") for f in found]})
    return rows


def context_summary(rows):
    spanish = [r for r in rows if r["question"].startswith("¿")]
    misses = [r for r in rows if not r["answer"]]
    return {
        "questions": len(rows),
        "answer_file_in_results": sum(r["hit"] for r in rows),
        "answer_in_results": sum(r["answer"] for r in rows),
        "spanish_answers": f"{sum(r['answer'] for r in spanish)}/{len(spanish)}",
        "english_answers": f"{sum(r['answer'] for r in rows if r not in spanish)}/{len(rows) - len(spanish)}",
        "spanish_hits": f"{sum(r['hit'] for r in spanish)}/{len(spanish)}",
        "english_hits": f"{sum(r['hit'] for r in rows if r not in spanish)}/{len(rows) - len(spanish)}",
        "tokens_without_total": sum(r["tokens_without"] for r in rows),
        "tokens_with_total": sum(r["tokens_with"] for r in rows),
        # A miss means the AI still reads the file: counted on top of what Cobalt returned.
        "tokens_with_misses_read_total": sum(r["tokens_with"] for r in rows)
        + sum(r["tokens_without"] for r in misses),
        "tokens_without_median": statistics.median(r["tokens_without"] for r in rows),
        "tokens_with_median": statistics.median(r["tokens_with"] for r in rows),
    }


def counts(db):
    with sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=30) as conn:
        docs = conn.execute("SELECT COUNT(*) FROM source_documents WHERE is_dir = 0").fetchone()[0]
        mems = conn.execute("SELECT COUNT(*) FROM memories WHERE source_client = 'cobalt-ingest'").fetchone()[0]
    return docs, mems


def machine():
    cpu = platform.processor()
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                cpu = line.split(":", 1)[1].strip()
                break
    except OSError:
        pass
    return {
        "cpu": cpu,
        "threads": psutil.cpu_count(),
        "ram_gb": round(psutil.virtual_memory().total / 2**30, 1),
        "gpu": "none (integrated graphics)",
        "os": f"{platform.system()} {platform.release()}",
    }


STOPPED_BY = []


def watch_stop_signals():
    """A stopped run (time limit, closed terminal, anything else) still cleans up, keeps what it
    measured and says WHO stopped it: the signals are taken by a thread that learns the sender."""
    import _thread

    class Unblocked(subprocess.Popen):
        def __init__(self, *args, **kwargs):
            kwargs.setdefault("preexec_fn", lambda: signal.pthread_sigmask(signal.SIG_UNBLOCK, STOP_SIGNALS))
            super().__init__(*args, **kwargs)
    subprocess.Popen = Unblocked  # Cobalt and the sessions must still stop normally

    def on_stop(_signum, _frame):
        raise Invalid(f"INVALID: stopped by {STOPPED_BY[0] if STOPPED_BY else 'a signal'}")
    signal.signal(signal.SIGUSR1, on_stop)

    def wait():
        info = signal.sigwaitinfo(STOP_SIGNALS)
        try:
            who = Path(f"/proc/{info.si_pid}/cmdline").read_bytes().replace(b"\0", b" ").decode(
                errors="replace").strip()[:200]
        except OSError:
            who = "(already gone)"
        STOPPED_BY.append(f"signal {info.si_signo} from pid {info.si_pid}: {who}")
        print("stop:", STOPPED_BY[0], flush=True)
        _thread.interrupt_main(signal.SIGUSR1)
    threading.Thread(target=wait, daemon=True).start()


def set_text_only(db):
    """Search by words only: the vector side gets weight 0 and its floor is out of reach, so a
    result needs lexical support (the Spanish-English glossary is part of that side). The same
    index and questions as the hybrid run, to show what the meaning-based side adds."""
    with sqlite3.connect(db, timeout=30) as conn:
        raw = conn.execute("SELECT value_json FROM app_config WHERE key = 'search'").fetchone()
        cfg = json.loads(raw[0]) if raw else {}
        cfg.setdefault("rrf", {})["vector_weight"] = 0.0
        cfg["min_similarity"] = 1.0
        conn.execute("INSERT OR REPLACE INTO app_config (key, value_json, updated_at) "
                     "VALUES ('search', ?, datetime('now'))", (json.dumps(cfg),))


def questions_only(a):
    """Search quality on an already indexed home: the database is restored from a pristine copy
    first, so every run starts from the same index and earlier runs' saved decisions are gone."""
    root = Path(a.reuse).resolve()
    env = Env(Path(a.exe).resolve(), root)
    pristine = root / "pristine-cobalt"
    skip = shutil.ignore_patterns("*.sock", "daemon.token", "*.lock", "*.pid")
    if not pristine.exists():
        # Copied whole or not at all: a half copy would silently become every later run's index.
        partial = root / "pristine-cobalt.partial"
        shutil.rmtree(partial, ignore_errors=True)
        shutil.copytree(env.cobalt_home, partial, ignore=skip)
        partial.rename(pristine)
    shutil.rmtree(env.cobalt_home)
    shutil.copytree(pristine, env.cobalt_home, ignore=skip)
    result = {"cobalt": a.label or "unlabelled", "mode": "questions-only (not for publishing)",
              "build": a.build or "unspecified"}
    if a.text_only:
        set_text_only(env.cobalt_home / "cobalt.db")
        result["search"] = "text-only (full-text + glossary, no vectors)"
    else:
        result["search"] = "hybrid (default)"
    try:
        env.start_daemon()
        guard = Guard(env, dry_run=True)  # quality only: battery does not change it
        time.sleep(30)  # let the start-up check of the watched folder settle
        s = Session(env, "claude-code")
        result["questions"] = ask(env, QUESTIONS)
        result["heldout_questions"] = ask(env, HELDOUT)
        result["fresh_questions"] = ask(env, FRESH)
        for content, _ in DECISIONS:
            timed_call(s, "save_memory", {"content": content, "category": "decision", "confidence": 1})
        s.close()
        per_decision = []
        for content, question in DECISIONS:
            st, *_ = fresh_search(env, question)
            per_decision.append(next((i + 1 for i, h in enumerate(hits(st))
                                      if content[:60] in (h.get("content") or "")), None))
        saver = Session(env, "claude-code")
        result["cross_language"] = cross_language(saver, env)
        saver.close()
        guard.check("questions")
        result["context"] = context_summary(result["questions"])
        result["context_heldout"] = context_summary(result["heldout_questions"])
        result["context_fresh"] = context_summary(result["fresh_questions"])
        result["decisions_rank"] = per_decision
        result["decisions_found"] = sum(r is not None for r in per_decision)
    finally:
        env.stop_daemon()
        kill_session_leftovers()
    Path(a.out).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: result[k] for k in ("context", "context_heldout", "context_fresh", "decisions_found")},
                     ensure_ascii=False, indent=2))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", required=True)
    ap.add_argument("--models", required=True)
    ap.add_argument("--model", default=DEFAULT_MODEL,
                    help="search model the binary uses by default (newer builds: Granite; "
                         "Cobalt 0.1.2 and older: multilingual-e5-small); only it is copied")
    ap.add_argument("--out", default="benchmark-results.json")
    ap.add_argument("--corpus", default="HEAD", help="commit of this repository used as the corpus")
    ap.add_argument("--only", help="dry run: use only this folder of the corpus (questions may miss)")
    ap.add_argument("--keep", action="store_true", help="keep the throwaway home (to inspect it)")
    ap.add_argument("--label", help="version label (Cobalt 0.1.2 and older have no --version)")
    ap.add_argument("--build", help="how the binary was built (recorded in the results), e.g. "
                    "'release: pnpm tauri build --no-bundle'")
    ap.add_argument("--text-only", action="store_true",
                    help="with --reuse: search by words only, to compare with the hybrid search")
    ap.add_argument("--reuse", help="questions only, on a home kept with --keep (no indexing, no "
                    "machine numbers): to compare search changes quickly. Not for publishing.")
    a = ap.parse_args()

    watch_stop_signals()
    if on_battery() and not (a.only or a.reuse):
        raise SystemExit("Plug the machine in: on battery the numbers are not comparable.")
    if a.reuse:
        return questions_only(a)

    root = Path(tempfile.mkdtemp(prefix="cobalt-bench-"))
    env = Env(Path(a.exe).resolve(), root)
    commit = subprocess.run(["git", "-C", str(REPO), "rev-parse", "--short", a.corpus],
                            capture_output=True, text=True).stdout.strip()
    archive = root / "corpus.tar"
    subprocess.run(["git", "-C", str(REPO), "archive", "-o", str(archive), a.corpus,
                    *([a.only] if a.only else [])], check=True)
    with tarfile.open(archive) as tar:
        tar.extractall(env.project, filter="data")
    archive.unlink()
    corpus_files = [p for p in env.project.rglob("*") if p.is_file()]
    version = a.label or env.run("--version").stdout.decode().strip()
    print(f"{version} · corpus {commit} · {len(corpus_files)} files · home {root}", flush=True)
    result = {"cobalt": version, "build": a.build or "unspecified",
              "corpus_commit": commit, "corpus_files": len(corpus_files),
              "machine": machine(), "tokenizer": "cl100k_base", "model": a.model}

    seed_models(env, Path(a.models), a.model)
    results_file = Path(a.out)

    def save(stage):
        """Written after every phase: a run that is cut keeps what it measured and says where."""
        result["stopped_after"] = stage
        results_file.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    sampler = None
    try:
        # 4a. Start-up.
        t0 = time.perf_counter()
        env.start_daemon()
        result["startup_s"] = round(time.perf_counter() - t0 - 2, 1)  # start_daemon waits 2 s more
        sampler = Sampler(env.daemon.pid).start()
        guard = Guard(env, dry_run=bool(a.only))
        # An AI stays connected while it works, as in real use: a background Cobalt with nobody
        # connected closes itself after 15 idle minutes, which would end the run mid-way.
        keepalive = Session(env, "claude-code")
        time.sleep(20)
        idle_start = time.time()
        time.sleep(30)
        result["idle_empty"] = summary(sampler.window(idle_start, time.time()))
        save("idle_empty")

        # The AI starts working in the repository (as a Claude Code hook would report it).
        payload = json.dumps({"hook_event_name": "UserPromptSubmit", "session_id": "bench",
                              "cwd": str(env.project), "prompt": "start"})
        index_start = time.time()
        env.run("--hook", "claude", stdin=payload.encode())
        db = env.cobalt_home / "cobalt.db"
        # Done = Cobalt finished the job and now watches the folder (it marks it at the end).
        while not indexing_done(db):
            time.sleep(5)
            guard.check("indexing")
            if time.time() - index_start > 3 * 3600:
                raise Invalid("INVALID: indexing did not finish in 3 hours")
            if int(time.time() - index_start) % 300 < 5:
                print("indexing…", counts(db), flush=True)
        index_end = time.time()
        docs, chunks = counts(db)
        result["indexing"] = {
            "seconds": round(index_end - index_start, 1),
            "files_indexed": docs,
            "chunks": chunks,
            **summary(sampler.window(index_start, index_end)),
        }
        result["not_indexed_text_files"] = not_indexed(db, env.project)
        print("indexing:", result["indexing"], "· text files not indexed:",
              len(result["not_indexed_text_files"]), flush=True)
        save("indexing")
        time.sleep(15)
        idle_start = time.time()
        time.sleep(30)
        result["idle_indexed"] = summary(sampler.window(idle_start, time.time()))
        result["memory_background_indexed"] = memory_by_process(sampler.proc)
        stored = [*env.cobalt_home.glob("cobalt.db*"), env.cobalt_home / "index"]
        result["disk_mb"] = round(sum(
            p.stat().st_size if p.is_file() else dir_size(p) for p in stored if p.exists()) / 2**20, 1)

        # 1 + 2. Developer questions: context tokens and response time.
        guard.check("idle")
        s = Session(env, "claude-code")
        search_start = time.time()
        rows = ask(env, QUESTIONS)
        heldout = ask(env, HELDOUT)
        fresh = ask(env, FRESH)
        guard.check("questions")
        result["search_cost"] = summary(sampler.window(search_start, time.time()))
        result["questions"] = rows
        result["heldout_questions"] = heldout
        result["context"] = context_summary(rows)
        result["context_heldout"] = context_summary(heldout)
        result["fresh_questions"] = fresh
        result["context_fresh"] = context_summary(fresh)
        latencies = [r["ms"] for r in (rows + heldout + fresh)[1:]]
        result["latency_ms"] = {
            "search_first": rows[0]["ms"],
            "search_p50": pct(latencies, 50),
            "search_p95": pct(latencies, 95),
        }
        save("questions")

        # 3. Re-explaining: one AI is told, another AI in a new session asks.
        save_ms = []
        for content, _ in DECISIONS:
            st, text, err, ms = timed_call(s, "save_memory", {"content": content, "category": "decision", "confidence": 1})
            if err:
                raise SystemExit(f"save failed: {text}")
            save_ms.append(ms)
        s.close()
        result["latency_ms"]["save_p50"] = pct(save_ms, 50)
        found, with_tokens, per_decision = 0, 0, []
        for content, question in DECISIONS:
            st, text, err, ms = fresh_search(env, question)
            rank = next((i + 1 for i, h in enumerate(hits(st))
                         if (h.get("content") or "").strip() == content
                         or content[:60] in (h.get("content") or "")), None)
            found += rank is not None
            with_tokens += tokens(text)
            per_decision.append({"question": question, "rank": rank, "results": len(hits(st)),
                                 "top": [(h.get("content") or "")[:80] for h in hits(st)[:3]]})
        saver = Session(env, "claude-code")
        result["cross_language"] = cross_language(saver, env)
        saver.close()
        hook = json.dumps({"hook_event_name": "SessionStart", "session_id": "bench2",
                           "cwd": str(env.project), "source": "startup"})
        starts = []
        for _ in range(5):
            t = time.perf_counter()
            env.run("--hook", "claude", stdin=hook.encode())
            starts.append((time.perf_counter() - t) * 1000)
        result["latency_ms"]["session_start_p50"] = pct(starts, 50)
        result["re_explaining"] = {
            "decisions": len(DECISIONS),
            "found_by_another_ai": found,
            "tokens_user_retypes_per_session_without": sum(tokens(c) for c, _ in DECISIONS),
            "tokens_user_retypes_per_session_with": 0,
            "tokens_search_results_with": with_tokens,
            "per_decision": per_decision,
        }
        save("re_explaining")
        guard.check("the end")
        sampler.stop()
        keepalive.close()

        # 5. The desktop app with its window open (how a person uses it), same memory.
        env.stop_daemon()
        with sqlite3.connect(db, timeout=30) as conn:
            conn.execute("INSERT OR REPLACE INTO app_config (key, value_json, updated_at) "
                         "VALUES ('onboarding_completed', 'true', datetime('now'))")
        gui_log = open(root / "gui.log", "ab")
        gui = subprocess.Popen([env.exe], env=env.env, cwd=env.project, stdout=gui_log, stderr=gui_log)
        time.sleep(60)  # start, open the window, load the library and the 3D view
        if gui.poll() is not None:
            raise Invalid(f"INVALID: the desktop app exited ({gui.returncode})")
        # A wrapper outside this D-Bus session can take a screenshot now, to check the window
        # shows the app (a build without the bundled interface shows a connection error instead).
        print("window-phase: open", flush=True)
        window = Sampler(gui.pid).start()
        time.sleep(60)
        window.stop()
        result["window_open"] = {**summary(window.samples), **memory_by_process(psutil.Process(gui.pid))}
        gui.terminate()
        try:
            gui.wait(timeout=30)
        except subprocess.TimeoutExpired:
            gui.kill()
        print("window open:", result["window_open"], flush=True)
        result["valid"] = True
    except Invalid as exc:
        result["invalid"] = str(exc)
        print(exc, flush=True)
        save(result.get("stopped_after", "start"))
        raise
    finally:
        if sampler is not None:
            sampler.stop()
            result["interference"] = sorted(sampler.interference)
        env.stop_daemon()
        kill_session_leftovers()
        if not a.keep:
            shutil.rmtree(root, ignore_errors=True)

    result["binary_mb"] = round(Path(a.exe).stat().st_size / 2**20, 1)
    result["model_mb"] = round(dir_size(Path(a.models) / a.model) / 2**20, 1)
    result.pop("stopped_after", None)
    results_file.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in result.items() if k != "questions"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
