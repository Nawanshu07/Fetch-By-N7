"""Loopback desktop service and standalone window launcher."""
import http.server
import ctypes
import json
import mimetypes
import os
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

from manager import DownloadManager, QUIET, ROOT, available_adapters

PORT = int(os.environ.get("XDOWNLOAD_PORT", 49371))
ORIGIN = f"http://127.0.0.1:{PORT}"
UI = ROOT / "desktop/ui"
EXTENSION = ROOT / "browser/extension"
BROWSERS = {
    "edge": "Microsoft/Edge/Application/msedge.exe",
    "chrome": "Google/Chrome/Application/chrome.exe",
}


def api(path, payload=None, timeout=4):
    data = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(ORIGIN + path, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=timeout) as response:
        return json.load(response)


def ensure_service():
    try:
        if api("/api/health", timeout=0.5).get("application") == "XDownload":
            return
    except OSError:
        pass
    python = Path(sys.executable)
    command = python.with_name("pythonw.exe")
    devnull = subprocess.DEVNULL
    subprocess.Popen([str(command if command.is_file() else python), __file__, "--serve"],
                     stdin=devnull, stdout=devnull, stderr=devnull, close_fds=True,
                     creationflags=getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
    for _ in range(80):
        time.sleep(0.1)
        try:
            if api("/api/health", timeout=0.5).get("application") == "XDownload":
                return
        except OSError:
            pass
    raise RuntimeError("The Fetch by N7 desktop service did not start.")


def browser_executable(browser):
    location = BROWSERS.get(browser)
    if location:
        for key in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
            if directory := os.environ.get(key):
                path = Path(directory) / location
                if path.is_file():
                    return path
    return None


def launch_browser(executable, *arguments):
    subprocess.Popen([str(executable), *arguments], creationflags=QUIET, stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def open_browser_extensions(browser):
    if not isinstance(browser, str) or browser not in BROWSERS:
        raise ValueError("Choose Chrome or Edge.")
    executable = browser_executable(browser)
    if not executable:
        raise ValueError("This browser was not found. Open its Extensions page manually.")
    launch_browser(executable, f"{browser}://extensions/")


def show_window(browser_setup=False):
    if os.environ.get("XDOWNLOAD_NO_WINDOW") == "1":
        return
    if not browser_setup and os.name == "nt" and focus_existing_window():
        return
    url = ORIGIN + ("/?setup=browser" if browser_setup else "/?brand=fetchn7")
    for browser in BROWSERS:
        if executable := browser_executable(browser):
            launch_browser(executable, "--app=" + url, "--window-size=1380,860")
            return
    webbrowser.open(url)


def show_transfer(job_id):
    if os.environ.get("XDOWNLOAD_NO_WINDOW") == "1":
        return
    url = ORIGIN + "/transfer.html?" + urllib.parse.urlencode({"id": job_id})
    for browser in BROWSERS:
        if executable := browser_executable(browser):
            launch_browser(executable, "--app=" + url, "--window-size=680,400")
            return
    if not webbrowser.open(url):
        raise RuntimeError("The transfer window could not be opened.")


def focus_existing_window():
    user32 = ctypes.windll.user32
    found = []
    callback_type = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    @callback_type
    def inspect(handle, _):
        window = ctypes.c_void_p(handle)
        if not user32.IsWindowVisible(window):
            return True
        title = ctypes.create_unicode_buffer(512)
        class_name = ctypes.create_unicode_buffer(128)
        user32.GetWindowTextW(window, title, len(title))
        user32.GetClassNameW(window, class_name, len(class_name))
        if class_name.value == "Chrome_WidgetWin_1" and title.value.startswith("Fetch by N7 — "):
            found.append(window)
            return False
        return True
    user32.EnumWindows(inspect, None)
    if not found:
        return False
    if user32.IsIconic(found[0]):
        user32.ShowWindow(found[0], 9)
    user32.SetForegroundWindow(found[0])
    return True


class DesktopHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def allowed(self):
        if (self.headers.get("Host") != f"127.0.0.1:{PORT}"
                or self.headers.get("Origin") not in (None, ORIGIN)
                or self.headers.get("Sec-Fetch-Site") == "cross-site"):
            self.send_error(403)
            return False
        return True

    def send_data(self, body, mime, status=200):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def send_json(self, obj, status=200):
        self.send_data(json.dumps(obj).encode(), "application/json", status)

    def do_GET(self):
        if not self.allowed():
            return
        path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if path == "/api/health":
            self.send_json({"application": "XDownload", "installation": str(ROOT), "pid": os.getpid()})
            return
        if path == "/api/extension-setup":
            self.send_json({"folder": str(EXTENSION),
                            "browsers": [browser for browser in BROWSERS if browser_executable(browser)]})
            return
        if path == "/api/state":
            manager = self.server.manager
            if time.monotonic() >= self.server.next_adapter_scan:
                self.server.next_adapter_scan = time.monotonic() + 15
                self.server.adapters = available_adapters()
            self.send_json({"jobs": manager.snapshot(), "adapters": self.server.adapters,
                            **manager.settings(), "pid": os.getpid()})
            return
        parts = path.split("/")
        if len(parts) == 4 and parts[1:3] == ["api", "jobs"]:
            manager = self.server.manager
            try:
                job = manager.public_job(manager.row(parts[-1]))
            except ValueError as exc:
                self.send_json({"error": str(exc)}, 404)
                return
            self.send_json(job)
            return
        if path in ("/favicon.ico", "/fetchn7.ico"):
            path = "/assets/app-icon.ico"
        candidate = (UI / (path.lstrip("/") or "index.html")).resolve()
        if not candidate.is_relative_to(UI) or not candidate.is_file():
            self.send_error(404)
            return
        mime = {".ico": "image/x-icon", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
                ".woff2": "font/woff2"}.get(candidate.suffix) or mimetypes.guess_type(str(candidate))[0]
        self.send_data(candidate.read_bytes(), mime or "application/octet-stream")

    def do_POST(self):
        if not self.allowed():
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 <= length <= 65536:
                raise ValueError("Expected a JSON request.")
            payload = json.loads(self.rfile.read(length) or "{}")
            if not isinstance(payload, dict):
                raise ValueError("Expected a JSON object.")
            manager = self.server.manager
            if self.path == "/api/stop-installation":
                if (self.headers.get("Origin") or self.headers.get("Sec-Fetch-Site")
                        or payload.get("installation") != str(ROOT)):
                    self.send_error(403)
                    return
                self.send_json({"ok": True})
                self.server.shutdown()
                return
            if self.path == "/api/jobs":
                job = manager.add(payload["url"], payload.get("filename"), payload.get("destination"),
                                  payload.get("adapters"))
                result = {"id": job, "ok": True}
                if payload.get("compact") is True:
                    try:
                        show_transfer(job)
                    except (OSError, RuntimeError):
                        result["windowError"] = "The transfer window could not open. Follow the download in the queue."
                self.send_json(result, 201)
                return
            if self.path in ("/api/browser-confirmation", "/api/browser-job"):
                if self.headers.get("Origin") or self.headers.get("Sec-Fetch-Site"):
                    self.send_error(403)
                    return
                job = manager.add_browser(payload, confirmation=True)
                try:
                    if payload.get("browserPopup") is not True:
                        show_transfer(job)
                except (OSError, RuntimeError):
                    manager.action(job, "reject")
                    raise
                self.send_json({"id": job, "ok": True}, 201)
                return
            if self.path == "/api/settings":
                self.send_json(manager.save_settings(payload["downloadFolder"], payload["parallel"]))
                return
            if self.path == "/api/queue/clear-completed":
                self.send_json({"removed": manager.clear_completed()})
                return
            if self.path == "/api/extension-folder":
                os.startfile(EXTENSION)
            elif self.path == "/api/browser-extensions":
                open_browser_extensions(payload.get("browser"))
            elif self.path == "/api/download-folder":
                os.startfile(manager.folder)
            else:
                parts = self.path.split("/")
                if len(parts) != 5 or parts[1:3] != ["api", "jobs"]:
                    self.send_error(404)
                    return
                job_id, action = parts[-2:]
                if action == "show":
                    manager.row(job_id)
                    show_transfer(job_id)
                elif action in ("open", "folder"):
                    row = manager.row(job_id)
                    path = Path(row["path"])
                    if action == "open" and (row["status"] != "completed" or not path.is_file()):
                        raise ValueError("The completed file is unavailable.")
                    os.startfile(path if action == "open" else path.parent)
                else:
                    manager.action(job_id, action, auto_links=payload.get("autoLinks", True) is True)
            self.send_json({"ok": True})
        except (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError, sqlite3.Error) as exc:
            self.send_json({"error": str(exc)}, 400)


def serve():
    with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), DesktopHandler) as server:
        server.manager = DownloadManager()
        server.adapters = []
        server.next_adapter_scan = 0
        server.manager.start()
        try:
            server.serve_forever()
        finally:
            server.manager.close()


if __name__ == "__main__":
    if "--serve" in sys.argv:
        serve()
    elif len(sys.argv) == 3 and sys.argv[1] == "--open-extensions":
        try:
            open_browser_extensions(sys.argv[2])
        except (OSError, ValueError) as exc:
            sys.exit(str(exc))
    else:
        ensure_service()
        show_window(browser_setup="--browser-setup" in sys.argv)
