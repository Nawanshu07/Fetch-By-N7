"""Run directly with Python on Windows, after building the prototype in Release."""
import browser_transfer
import http.server
import json
import os
import socket
import tempfile
import threading
import time
import unittest
import urllib.request
import uuid
from io import BytesIO
from email.message import Message
from pathlib import Path
from unittest.mock import Mock, patch

from manager import DownloadManager, open_download


DATA = bytes(range(256)) * 8192
TAG = '"fixture-1"'


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        start, end, status = 0, len(DATA) - 1, 200
        requested = self.headers.get("Range", "")
        if requested and self.path != "/plain":
            left, right = requested.removeprefix("bytes=").split("-")
            start = int(left)
            end = int(right) if right else end
            status = 206
            if self.path == "/changed-size":
                end -= 1
        self.server.requests.append((self.path, requested, self.headers.get("If-Range")))
        self.send_response(status)
        self.send_header("Content-Type", "text/html" if self.path == "/login" else "application/octet-stream")
        self.send_header("Content-Length", str(end - start + 1))
        if self.path.startswith("/download/web/"):
            self.server.cookies.append(self.headers.get("Cookie"))
        else:
            self.send_header("ETag", TAG)
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(DATA) - int(self.path == '/changed-size')}")
        self.end_headers()
        try:
            for pos in range(start, end + 1, 8192):
                self.wfile.write(DATA[pos:min(end + 1, pos + 8192)])
                if self.path == "/slow" or (not requested and self.path in ("/changed-size", "/plain")):
                    time.sleep(0.004)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def log_message(self, *_):
        pass


class QueueTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env = patch.dict(os.environ, {"XDOWNLOAD_DATA_DIR": temp.name + "/data",
                                     "XDOWNLOAD_DOWNLOAD_DIR": temp.name + "/downloads"})
        env.start()
        self.addCleanup(env.stop)
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
        self.server.requests = []
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.origin = f"http://127.0.0.1:{self.server.server_port}"
        self.manager = DownloadManager()
        self.manager.start()
        self.addCleanup(lambda: self.manager.close())

    def wait(self, job, predicate):
        for _ in range(300):
            row = self.manager.row(job)
            if predicate(row):
                return row
            if row["status"] == "failed":
                self.fail(row["error"])
            time.sleep(0.04)
        self.fail(dict(self.manager.row(job)))

    def test_pause_restart_resume(self):
        job = self.manager.add(self.origin + "/slow")
        self.wait(job, lambda row: row["received"] >= 8192)
        self.manager.action(job, "pause")
        self.manager.close()
        self.manager = DownloadManager()
        self.manager.start()
        self.assertEqual(self.manager.row(job)["status"], "paused")
        self.manager.action(job, "resume")
        result = self.wait(job, lambda row: row["status"] == "completed")
        self.assertEqual(Path(result["path"]).read_bytes(), DATA)
        self.assertTrue(any(r and tag == TAG for _, r, tag in self.server.requests))

    def test_rejects_changed_size_on_resume_even_if_etag_matches(self):
        url = self.origin + "/changed-size"
        job = self.manager.add(url, confirmation=True)
        row = self.manager.row(job)
        self.manager.part(row).write_bytes(DATA[:8192])
        self.manager._update(row, etag=TAG, total=len(DATA), final_url=url)
        self.manager.action(job, "confirm")
        result = self.wait(job, lambda row: row["status"] == "failed")
        self.assertIn("inconsistent resume range", result["error"])
        self.assertFalse(Path(result["path"]).exists())

    def test_remove_running_job_discards_partial_and_keeps_other_jobs(self):
        job = self.manager.add(self.origin + "/slow")
        row = self.wait(job, lambda row: row["received"] > 0)
        other = self.manager.add(self.origin + "/plain", confirmation=True)
        self.manager.action(job, "remove")
        for _ in range(100):
            if all(entry["id"] != job for entry in self.manager.snapshot()):
                break
            time.sleep(0.03)
        self.assertEqual([entry["id"] for entry in self.manager.snapshot()], [other])
        self.assertFalse(self.manager.part(row).exists())
        self.assertFalse(Path(row["path"]).exists())

    def test_legacy_player_jobs_cannot_restart_as_pages(self):
        job = self.manager.add(self.origin + "/watch", confirmation=True)
        self.manager.close()
        self.manager._update(self.manager.row(job), source="YouTube", status="queued")
        self.manager = DownloadManager()
        self.manager.start()
        self.assertEqual(self.manager.row(job)["status"], "unsupported")
        with self.assertRaises(ValueError):
            self.manager.action(job, "resume")
        self.manager.action(job, "remove")
        self.assertFalse(self.manager.snapshot())
        self.assertFalse(self.server.requests)

    def test_old_media_requests_are_rejected(self):
        with self.assertRaises(ValueError):
            self.manager.add_browser({"url": self.origin, "requestId": str(uuid.uuid4()), "kind": "youtube"})
        with self.assertRaises(ValueError):
            self.manager.add("https://www.youtube.com/watch?v=aqz-KE-bpKQ")
        self.assertFalse(self.server.requests)

    def test_browser_accepts_once_and_rejects_login(self):
        request = {"url": self.origin + "/plain", "requestId": str(uuid.uuid4()),
                   "mime": "application/octet-stream", "expectedBytes": len(DATA), "filename": "../safe.bin"}
        job = self.manager.add_browser(request)
        self.assertEqual(self.manager.add_browser(request), job)
        row = self.wait(job, lambda row: row["status"] == "completed")
        self.assertEqual(Path(row["path"]).read_bytes(), DATA)
        self.assertEqual(row["name"], "safe.bin")
        self.assertEqual(len(self.server.requests), 1)
        with self.assertRaises(ValueError):
            self.manager.add_browser(dict(request, url=self.origin + "/login", requestId=str(uuid.uuid4())))
        with self.assertRaises(ValueError):
            self.manager.add_browser(dict(request, expiresAt=1, requestId=str(uuid.uuid4())))
        self.assertEqual(len(self.manager.snapshot()), 1)

    def test_browser_confirmation_starts_only_once_and_decline_releases_stream(self):
        request = {"url": self.origin + "/plain", "requestId": str(uuid.uuid4()), "filename": "approve.bin"}
        job = self.manager.add_browser(request, confirmation=True)
        self.assertEqual(self.manager.add_browser(request, confirmation=True), job)
        row = self.manager.row(job)
        self.assertEqual(row["status"], "awaiting_confirmation")
        self.assertEqual(row["total"], len(DATA))
        self.assertEqual(row["received"], 0)
        self.assertFalse(self.manager.part(row).exists())
        self.manager.action(job, "confirm")
        self.manager.action(job, "confirm")
        result = self.wait(job, lambda row: row["status"] == "completed")
        self.assertEqual(Path(result["path"]).read_bytes(), DATA)
        self.assertEqual(len(self.server.requests), 1)

        declined = self.manager.add_browser(dict(request, requestId=str(uuid.uuid4())), confirmation=True)
        response = self.manager.browser_streams[declined]
        self.manager.action(declined, "reject")
        self.assertTrue(response.closed)
        self.assertEqual(len(self.manager.snapshot()), 1)

    def test_selected_adapter_and_stream_fallback(self):
        adapter = socket.if_indextoname(1)
        # Winsock's if_indextoname may return an internal interface identifier.
        import subprocess
        from manager import cli, QUIET
        names = subprocess.check_output([*cli(), "adapters"], text=True, creationflags=QUIET)
        adapter = next(line.split(" | ", 1)[0] for line in names.splitlines() if " | Up | Loopback | " in line)
        for endpoint, mode in [("/ranges", "Segmented"), ("/plain", "Single stream on first adapter")]:
            job = self.manager.add(self.origin + endpoint, adapters=[adapter])
            row = self.wait(job, lambda row: row["status"] == "completed")
            self.assertEqual(Path(row["path"]).read_bytes(), DATA)
            self.assertEqual(row["mode"], mode)
            self.assertIn(adapter, row["per_adapter"])

    def use_test_links(self):
        links = [dict(name="Wi-Fi", kind="wifi", index=1, address="127.0.0.1"), dict(name="Phone", kind="usb", index=2, address="127.0.0.2")]
        for mock in (patch("manager.browser_links", return_value=links),
                     patch("browser_transfer.primary_link", return_value=links[0]),
                     patch("browser_transfer.connection", side_effect=lambda url, link:
                           http.client.HTTPConnection("127.0.0.1", self.server.server_port))):
            mock.start()
            self.addCleanup(mock.stop)

    def test_browser_links(self):
        self.use_test_links()
        for path, enabled, dual in [("/slow", True, True), ("/plain", True, False),
                                    ("/changed-size", True, False), ("/slow", False, False)]:
            with self.subTest(path=path, enabled=enabled):
                self.server.requests.clear()
                job = self.manager.add_browser({"url": self.origin + path, "requestId": str(uuid.uuid4())},
                                               confirmation=True)
                self.manager.action(job, "confirm", auto_links=enabled)
                result = self.wait(job, lambda row: row["status"] == "completed")
                counts = json.loads(result["per_adapter"])
                self.assertEqual(sum(counts.values()), len(DATA))
                self.assertEqual(counts.get("Phone", 0) > 0, dual)
                self.assertEqual(any(r for _, r, _ in self.server.requests), enabled)
                self.assertEqual(Path(result["path"]).read_bytes(), DATA)

    def test_browser_reconnects_after_probe_and_range_timeouts(self):
        self.use_test_links()
        original = browser_transfer.fetch
        attempts = []
        def flaky(*args):
            attempts.append(args[3])
            if len(attempts) in (1, 4):
                raise TimeoutError("secret url")
            return original(*args)
        with patch("browser_transfer.RETRY_DELAYS", (0.03, 0.05)), patch("browser_transfer.fetch", flaky):
            job = self.manager.add_browser({"url": self.origin + "/slow", "requestId": str(uuid.uuid4())})
            result = self.wait(job, lambda row: row["status"] == "completed")
        self.assertEqual(attempts.count(0), 3)
        self.assertGreater(json.loads(result["per_adapter"])["Phone"], 256 * 1024)
        self.assertEqual(Path(result["path"]).read_bytes(), DATA)

    def test_browser_permanent_timeout_fallback(self):
        self.use_test_links()
        with patch("browser_transfer.RETRY_DELAYS", (0.02, 0.03)), patch(
                "browser_transfer.fetch", side_effect=TimeoutError("secret url")) as fetch:
            job = self.manager.add_browser({"url": self.origin + "/slow", "requestId": str(uuid.uuid4())})
            result = self.wait(job, lambda row: row["status"] == "completed")
        self.assertEqual(fetch.call_count, 3)
        self.assertEqual(result["mode"], "Single stream · Phone probe: timed out")
        self.assertEqual(Path(result["path"]).read_bytes(), DATA)

    def test_browser_pause_discards_sparse_tail_before_resume(self):
        self.use_test_links()
        job = self.manager.add_browser({"url": self.origin + "/slow", "requestId": str(uuid.uuid4())})
        self.wait(job, lambda row: json.loads(row["per_adapter"]).get("Phone", 0) > 0)
        self.manager.action(job, "pause")
        paused = self.wait(job, lambda row: row["etag"] == TAG)
        self.assertEqual(self.manager.part(paused).stat().st_size, paused["received"])
        self.assertLess(paused["received"], len(DATA))
        self.manager.action(job, "resume")
        result = self.wait(job, lambda row: row["status"] == "completed")
        self.assertEqual(Path(result["path"]).read_bytes(), DATA)

    def test_gofile_ranges_without_etag(self):
        self.use_test_links()
        self.server.cookies = []
        token = "fixture-only"
        url = "https://store-test.gofile.io/download/web/example/fixture.bin"
        headers = Message()
        headers["Content-Type"] = "application/octet-stream"
        headers["Content-Length"] = str(len(DATA))
        stream = BytesIO(DATA)

        def slow_read(size):
            time.sleep(0.005)
            return stream.read(min(size, 8192))

        response = Mock(status=200, url=url, headers=headers, read=stream.read, read1=slow_read)
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        with patch("urllib.request.urlopen", return_value=response):
            job = self.manager.add_browser({"url": url, "requestId": str(uuid.uuid4()), "gofileToken": token})
            result = self.wait(job, lambda row: row["status"] == "completed")
        self.assertGreater(json.loads(result["per_adapter"])["Phone"], 0)
        self.assertEqual(set(self.server.cookies), {"accountToken=" + token})
        self.assertEqual(Path(result["path"]).read_bytes(), DATA)
        self.assertNotIn(token, str(self.manager.snapshot()))

    def test_gofile_cookie_is_scoped_and_not_persisted(self):
        url = "https://store-na-phx-1.gofile.io/download/web/example/fixture.bin"
        token = "fake-guest-session-for-test"
        request = {"url": url, "requestId": str(uuid.uuid4()), "gofileToken": token,
                   "mime": "application/octet-stream", "expectedBytes": len(DATA)}
        headers = Message()
        headers["Content-Type"] = "application/octet-stream"
        headers["Content-Length"] = str(len(DATA))
        response = Mock(status=200, url=url, headers=headers)
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.read1 = BytesIO(DATA).read1
        with patch("urllib.request.urlopen", return_value=response) as fetch:
            job = self.manager.add_browser(request)
            result = self.wait(job, lambda row: row["status"] == "completed")
            self.assertEqual(Path(result["path"]).read_bytes(), DATA)
            outbound = fetch.call_args.args[0]
            self.assertEqual(outbound.get_header("Cookie"), "accountToken=" + token)
            redirect = urllib.request.HTTPRedirectHandler().redirect_request(
                outbound, None, 302, "Found", {}, "https://example.org/elsewhere")
            self.assertIsNone(redirect.get_header("Cookie"))
            for invalid in ("https://store.gofile.io.example.org/download/web/file",
                            "http://store.gofile.io/download/web/file",
                            "https://store.gofile.io:444/download/web/file"):
                with self.assertRaisesRegex(ValueError, "Invalid GoFile"):
                    open_download(invalid, {}, 7, token)
            self.assertEqual(fetch.call_count, 1)
        self.assertNotIn(token, str(self.manager.snapshot()))
        self.assertNotIn(job, self.manager.gofile_sessions)
        self.assertNotIn(token.encode(), (self.manager.data / "queue.sqlite").read_bytes())


if __name__ == "__main__":
    unittest.main()
