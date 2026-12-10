"""Layer 1 (Frozen Host Runtime): Live Python terminal loop + Tornus HttpHostAdapter bridge.

Run in one terminal:
    python3 examples/python-tui/host.py [--headless] [--port 8765]

Connect Tornus from a second terminal:
    npm run connect -- examples/python-tui
"""

from __future__ import annotations

import argparse
import importlib
import json
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import renderer
import simulation


class LivePythonHost:
    def __init__(self, port: int = 8765, headless: bool = False) -> None:
        self.port = port
        self.headless = headless
        self.lock = threading.Lock()
        self.state: dict[str, Any] = simulation.create_initial_state()
        self.last_frame = ""
        self.reloads = 0
        self.last_reloaded_files: list[str] = []
        self.errors: list[dict[str, Any]] = []
        self.running = True

    def record_error(self, source: str, exc: Exception) -> None:
        self.errors.append(
            {
                "timestamp": int(time.time() * 1000),
                "source": source,
                "message": f"{type(exc).__name__}: {exc}",
                "trace": traceback.format_exc().splitlines()[-3:],
            }
        )
        del self.errors[:-8]

    def reload_modules(self, files_changed: list[str]) -> dict[str, Any]:
        reloaded: list[str] = []
        with self.lock:
            try:
                if any("simulation.py" in f for f in files_changed) or not files_changed:
                    importlib.reload(simulation)
                    reloaded.append("simulation")
                if any("renderer.py" in f for f in files_changed) or not files_changed:
                    importlib.reload(renderer)
                    reloaded.append("renderer")
                self.reloads += 1
                self.last_reloaded_files = files_changed
                # Re-render immediately so snapshot reflects the new frame
                self.last_frame = renderer.render_frame(self.state)
                return {"ok": True, "reloaded": reloaded, "reloadCount": self.reloads}
            except Exception as exc:
                self.record_error("reload", exc)
                return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return {
                "runtime": "python-tui",
                "pythonVersion": sys.version.split()[0],
                "reloadCount": self.reloads,
                "lastReloadedFiles": self.last_reloaded_files,
                "tick": self.state.get("tick", 0),
                "elapsed": round(float(self.state.get("elapsed", 0.0)), 2),
                "speed": self.state.get("speed", 1.0),
                "paused": self.state.get("paused", False),
                "bodyCount": len(self.state.get("bodies", [])),
                "bodyNames": [b.get("name") for b in self.state.get("bodies", [])],
                "framePreview": self.last_frame.splitlines()[:24],
                "runtimeErrors": self.errors[-5:],
            }

    def start_http(self) -> ThreadingHTTPServer:
        host_ref = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return  # keep terminal display spotless

            def _send_json(self, code: int, payload: dict[str, Any]) -> None:
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self) -> None:
                if self.path == "/state":
                    self._send_json(200, host_ref.snapshot())
                else:
                    self._send_json(404, {"error": "not found"})

            def do_POST(self) -> None:
                if self.path == "/reload":
                    length = int(self.headers.get("Content-Length", "0") or 0)
                    raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
                    try:
                        body = json.loads(raw) if raw.strip() else {}
                    except Exception:
                        body = {}
                    files = body.get("filesChanged", [])
                    res = host_ref.reload_modules(files if isinstance(files, list) else [])
                    self._send_json(200 if res.get("ok") else 500, res)
                else:
                    self._send_json(404, {"error": "not found"})

        server = ThreadingHTTPServer(("127.0.0.1", self.port), Handler)
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        return server

    def run(self) -> None:
        server = self.start_http()
        if self.headless:
            print(f"[PythonTUI] Headless host listening on http://127.0.0.1:{self.port} (/state, /reload)", flush=True)
        last = time.perf_counter()
        try:
            while self.running:
                now = time.perf_counter()
                dt = min(0.1, max(0.01, now - last))
                last = now
                with self.lock:
                    try:
                        simulation.step_simulation(self.state, dt)
                        self.last_frame = renderer.render_frame(self.state)
                    except Exception as exc:
                        self.record_error("tick", exc)
                if not self.headless:
                    sys.stdout.write("\x1b[2J\x1b[H" + self.last_frame + "\n")
                    sys.stdout.flush()
                time.sleep(0.08)
        except KeyboardInterrupt:
            pass
        finally:
            server.shutdown()


def main() -> None:
    parser = argparse.ArgumentParser(description="Tornus Live Python TUI Host")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--headless", action="store_true")
    args = parser.parse_args()
    LivePythonHost(port=args.port, headless=args.headless).run()


if __name__ == "__main__":
    main()
