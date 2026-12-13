"""Exercise the built CLI against a controlled Windows loopback origin."""

import hashlib
import http.server
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path


FILE = bytes(range(256)) * 2048
CHECKSUM = hashlib.sha256(FILE).hexdigest()
ETAG = '"fixture-v1"'


class RangeFixture(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        match = re.fullmatch(r"bytes=(\d+)-(\d+)", self.headers.get("Range", ""))
        if self.path == "/ignore":
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/valid")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if not match:
            self.send_error(400, "Expected a byte range")
            return

        start, end = map(int, match.groups())
        probe = (start, end) == (0, 0)
        if not probe and self.headers.get("If-Range") != ETAG:
            self.send_error(400, "Expected the source ETag")
            return

        if self.path == "/changed" and not probe:
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        if not probe and self.path in ("/valid", "/overlap"):
            with self.server.lock:
                self.server.requested_ranges.append((start, end))
                self.server.client_ports.add(self.client_address[1])
                self.server.in_flight += 1
                self.server.peak_in_flight = max(self.server.peak_in_flight, self.server.in_flight)
            try:
                if self.path == "/overlap":
                    time.sleep(0.02)
                self.send_range(start, end, probe)
            finally:
                with self.server.lock:
                    self.server.in_flight -= 1
            return

        self.send_range(start, end, probe)

    def send_range(self, start, end, probe):
        tag = ETAG
        if self.path == "/weak":
            tag = "W/" + ETAG
        if self.path == "/different" and not probe:
            tag = '"fixture-v2"'
        reported_start = start + int(self.path == "/offset" and not probe)
        payload = FILE[start : end + 1]
        self.send_response(206)
        self.send_header("ETag", tag)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Content-Range", f"bytes {reported_start}-{end}/{len(FILE)}")
        truncate = self.path == "/short" and not probe
        if truncate:
            self.send_header("Connection", "close")
            self.close_connection = True
        self.end_headers()
        self.wfile.write(payload[:-1] if truncate else payload)

    def log_message(self, *_):
        pass


class FixtureServer(http.server.ThreadingHTTPServer):
    def __init__(self, address, family):
        self.address_family = family
        self.lock = threading.Lock()
        self.requested_ranges = []
        self.client_ports = set()
        self.in_flight = 0
        self.peak_in_flight = 0
        super().__init__(address, RangeFixture)

    def handle_error(self, request, client_address):
        # The CLI can close a connection early after rejecting its headers.
        if not isinstance(sys.exception(), (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
            super().handle_error(request, client_address)


def run_suite(cli, adapter, server, origin, directory):
    def download(endpoint, name, expected=CHECKSUM):
        destination = directory / name
        result = subprocess.run(
            [*cli, "download", origin + endpoint, str(destination), "--adapter", adapter,
             "--workers", "2", "--chunk-kib", "64", "--sha256", expected],
            capture_output=True, text=True, timeout=25,
        )
        return result, destination

    result, destination = download("/overlap", "success.bin")
    assert result.returncode == 0, result.stdout + result.stderr
    assert destination.read_bytes() == FILE
    assert CHECKSUM in result.stdout
    assert server.peak_in_flight == 2, server.peak_in_flight
    assert len(server.client_ports) == 2, server.client_ports
    expected_ranges = [(start, start + 65535) for start in range(0, len(FILE), 65536)]
    assert sorted(server.requested_ranges) == expected_ranges, server.requested_ranges

    result, _ = download("/valid", "success.bin")
    assert result.returncode != 0 and "already exists" in result.stderr, result.stderr
    assert destination.read_bytes() == FILE

    result, redirected = download("/redirect", "redirected.bin")
    assert result.returncode == 0 and redirected.read_bytes() == FILE, result.stdout + result.stderr

    failures = {
        "/ignore": "Expected HTTP 206",
        "/weak": "strong ETag",
        "/changed": "Expected HTTP 206",
        "/different": "file version",
        "/offset": "Invalid range response",
        "/short": None,
    }
    for endpoint, message in failures.items():
        result, rejected = download(endpoint, endpoint[1:] + ".bin")
        assert result.returncode == 1, result.stdout + result.stderr
        if message is not None:
            assert message in result.stderr, result.stderr
        assert not rejected.exists()
        assert not list(directory.glob(".xdownload-*.partial"))

    result, rejected = download("/valid", "bad-hash.bin", "0" * 64)
    assert result.returncode == 1 and "SHA-256 mismatch" in result.stderr, result.stderr
    assert not rejected.exists()
    assert not list(directory.glob(".xdownload-*.partial"))


def main(cli):
    if not cli:
        raise SystemExit("Pass the built CLI command, such as python check_prototype.py dotnet XDownload.Prototype.dll")

    adapters = subprocess.run([*cli, "adapters"], capture_output=True, text=True, check=True)
    adapter = next(line.split(" | ", 1)[0] for line in adapters.stdout.splitlines() if " | Up | Loopback | " in line)
    for host, family in [("127.0.0.1", socket.AF_INET), ("::1", socket.AF_INET6)]:
        with FixtureServer((host, 0), family) as server, tempfile.TemporaryDirectory() as temporary:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            url_host = f"[{host}]" if family == socket.AF_INET6 else host
            try:
                run_suite(cli, adapter, server, f"http://{url_host}:{server.server_port}", Path(temporary))
            finally:
                server.shutdown()
                thread.join()
            print(f"Passed {host}: concurrent disjoint ranges, reuse, redirects, and safe failure cases.")


if __name__ == "__main__":
    main(sys.argv[1:])
