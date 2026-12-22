"""Add a bound reverse-range reader to a browser's verified forward stream."""
import contextlib
import http.client
import ipaddress
import os
import re
import socket
import ssl
import struct
import threading
import time
from urllib.parse import urlsplit

MIN_SIZE = 512 * 1024
OVERLAP = 8192
CHUNK = 4 * 1024 * 1024
RETRY_DELAYS = (1, 3, 8, 20, 60)


def primary_link(response, links):
    try:
        sock = response.fp.raw._sock
        local = ipaddress.ip_address(sock.getsockname()[0])
        remote = ipaddress.ip_address(sock.getpeername()[0])
    except (AttributeError, TypeError, OSError, ValueError):
        return None
    if not remote.is_global:
        return None
    return next((link for link in links if ipaddress.ip_address(link["address"]) == local), None)


def bound_socket(link, endpoint, timeout, *args, **kwargs):
    address = link["address"]
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    level = socket.IPPROTO_IPV6 if family == socket.AF_INET6 else socket.IPPROTO_IP
    index = struct.pack("=I" if family == socket.AF_INET6 else "!I", link["index"])
    failure = OSError("No compatible address for the second connection")
    for _, _, _, _, peer in socket.getaddrinfo(*endpoint, family, socket.SOCK_STREAM):
        if not ipaddress.ip_address(peer[0]).is_global:
            continue
        sock = socket.socket(family, socket.SOCK_STREAM)
        try:
            sock.settimeout(timeout)
            # IP_UNICAST_IF / IPV6_UNICAST_IF on Windows.
            sock.setsockopt(level, 31, index)
            sock.bind((address, 0))
            sock.connect(peer)
            if sock.getsockopt(level, 31) != link["index"] or sock.getsockname()[0] != address:
                raise OSError("Unexpected adapter")
            return sock
        except OSError as exc:
            sock.close()
            failure = exc
    raise failure


def connection(url, link):
    target = urlsplit(url)
    cls = http.client.HTTPSConnection if target.scheme == "https" else http.client.HTTPConnection
    client = cls(target.hostname, target.port, timeout=15)
    client._create_connection = lambda *args, **kw: bound_socket(link, *args, **kw)
    return client


def link_error(exc):
    # Never include a URL, request header or raw server response in the UI.
    if isinstance(exc, TimeoutError):
        return "timed out"
    if isinstance(exc, socket.gaierror):
        return "DNS lookup failed"
    if isinstance(exc, ssl.SSLError):
        return "TLS failed"
    if isinstance(exc, (ConnectionError, http.client.RemoteDisconnected)):
        return "connection closed"
    if isinstance(exc, OSError):
        return f"network error {getattr(exc, 'winerror', None) or exc.errno or ''}".strip()
    return "invalid HTTP response"


class RangeRejected(Exception):
    pass


def fetch(client, url, headers, start, end, total, validator, mime, stopped):
    target = urlsplit(url)
    path = target.path or "/"
    if target.query:
        path += "?" + target.query
    request = dict(headers, Range=f"bytes={start}-{end}")
    if validator:
        request["If-Range"] = validator[1]
    # HTTPConnection does not follow redirects. Session headers never leave this origin.
    client.request("GET", path, headers=request)
    with client.getresponse() as response:
        if response.status in (408, 500, 502, 503, 504):
            raise ConnectionError("temporary HTTP failure")
        if response.status != 206:
            raise RangeRejected(f"server returned HTTP {response.status}")
        length = end - start + 1
        if (response.getheader("Content-Range") != f"bytes {start}-{end}/{total}"
                or response.getheader("Content-Encoding", "identity").lower() != "identity"
                or response.getheader("Content-Length", str(length)) != str(length)
                or response.headers.get_content_type() != mime
                or (validator and response.getheader(validator[0]) != validator[1])):
            raise RangeRejected("file identity or range changed")
        block = bytearray()
        while len(block) < length:
            if stopped():
                raise RangeRejected("stopped")
            piece = response.read1(min(128 * 1024, length - len(block)))
            if not piece:
                raise ConnectionError("incomplete range")
            block.extend(piece)
        if response.read(1):
            raise RangeRejected("extra range data")
        return block


def download(response, partial, total, links, headers, gofile, stop, report):
    """Return False before consuming data if the existing stream must run alone."""
    available = links()
    primary = primary_link(response, available)
    if not primary:
        return False
    tag = response.headers.get("ETag", "")
    modified = response.headers.get("Last-Modified")
    validator = None
    if re.fullmatch(r'"[^"]*"', tag):
        validator = ("ETag", tag)
    elif modified:
        validator = ("Last-Modified", modified)
    if not validator and not gofile:
        return False
    if response.headers.get("Content-Encoding", "identity").lower() != "identity":
        return False

    # The forward reader owns [0, front). The second reader commits only
    # complete, overlapping ranges at [back, total). Never resume a sparse file.
    front, back = 0, total
    name = primary["name"]
    second = None
    mode = "Single stream · waiting for second link"
    lock = threading.Lock()
    done = threading.Event()
    mime = response.headers.get_content_type()
    url = response.url
    initial = response.read(OVERLAP)
    if len(initial) != OVERLAP:
        raise IOError("Incomplete browser response.")
    last_report = 0.0

    def stopped():
        return done.is_set() or stop.is_set()

    def update(force=False):
        nonlocal last_report
        now = time.monotonic()
        if force or now - last_report >= 0.3:
            counts = {name: front}
            if second:
                counts[second] = total - back
            report(mode, counts)
            last_report = now

    def assist():
        nonlocal second, back, mode
        options = available
        failures = 0
        while not stopped():
            candidates = [a for a in options if a["kind"] != primary["kind"]
                          and a["name"] != name and a["index"] != primary["index"]]
            if not candidates:
                with lock:
                    mode = "Single stream · waiting for second link"
                    update(True)
                if done.wait(10) or stopped():
                    return
                options = links()
                continue
            candidates.sort(key=lambda a: ":" in a["address"])
            link = candidates[failures % len(candidates)]
            with lock:
                if stopped():
                    return
                second = link["name"]
                mode = f"Checking {second}"
                update(True)
            stage = "probe"
            try:
                with contextlib.closing(connection(url, link)) as client:
                    def read(start, end):
                        return fetch(client, url, headers, start, end, total, validator, mime, stopped)

                    if read(0, OVERLAP - 1) != initial:
                        raise RangeRejected("file content differs")
                    chunk = 256 * 1024
                    while not stopped():
                        with lock:
                            gap = back - front
                            if gap < 128 * 1024:
                                return
                            size = min(chunk, max(64 * 1024, gap // 4))
                            start = back - size
                            end = min(total, back + OVERLAP)
                        stage = "range"
                        data = read(start, end - 1)
                        with lock:
                            if stopped() or start <= front:
                                return
                            stage = "disk"
                            if back < total:
                                file.seek(back)
                                if file.read(OVERLAP) != data[size:]:
                                    raise RangeRejected("range overlap changed")
                            file.seek(start)
                            file.write(data[:size])
                            first = back == total
                            back = start
                            mode = "Wi-Fi + USB tethering"
                            update(first or failures > 0)
                            failures = 0
                            chunk = min(CHUNK, chunk * 2)
            except RangeRejected as exc:
                with lock:
                    if not stopped():
                        back = total
                        mode = f"Single stream · {second}: {exc}"
                        update(True)
                return
            except (OSError, ValueError, http.client.HTTPException) as exc:
                retry = stage != "disk" and failures < len(RETRY_DELAYS)
                reason = "file write failed" if stage == "disk" else link_error(exc)
                with lock:
                    if stopped():
                        return
                    mode = f"Single stream · {second} {stage}: {reason}"
                    if retry:
                        delay = RETRY_DELAYS[failures]
                        mode += f" · retry in {delay}s"
                    update(True)
                if not retry or done.wait(delay) or stopped():
                    return
                failures += 1
                options = links()

    with partial.open("w+b") as file:
        file.write(initial)
        front = len(initial)
        update(True)
        worker = threading.Thread(target=assist, daemon=True)
        worker.start()
        try:
            while not stop.is_set():
                with lock:
                    limit = min(total, back + OVERLAP)
                block = response.read1(min(128 * 1024, limit - front))
                if not block:
                    raise IOError("Connection ended before the complete file arrived.")
                with lock:
                    count = min(len(block), back - front)
                    file.seek(front)
                    file.write(block[:count])
                    front += count
                    if front == back and back < total:
                        # Compare the join against the original stream. If it
                        # differs, keep the original and overwrite the suffix.
                        overlap = block[count:count + OVERLAP]
                        if len(overlap) < OVERLAP:
                            overlap += response.read(OVERLAP - len(overlap))
                        file.seek(back)
                        if len(overlap) != OVERLAP or file.read(OVERLAP) != overlap:
                            done.set()
                            back = total
                            file.seek(front)
                            file.write(block[count:] if len(block) - count >= OVERLAP else overlap)
                            front = file.tell()
                            mode = "Single stream · file content differs"
                    update()
                    if front == back:
                        done.set()
                        if back == total and (mode.startswith("Checking ") or "retry in" in mode):
                            mode = "Single stream"
                        update(True)
                        file.flush()
                        os.fsync(file.fileno())
                        return True
            raise InterruptedError("Transfer paused.")
        finally:
            done.set()
            worker.join()
            if front != back:
                file.truncate(front)
                file.flush()
                if validator and validator[0] == "ETag":
                    report("Single stream", {name: front}, validator[1])
