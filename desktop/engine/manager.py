"""Durable local queue and transfer workers for the Windows desktop app."""
import contextlib
import json
import ntpath
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
import youtube


ROOT = Path(__file__).resolve().parents[2]
QUIET = getattr(subprocess, "CREATE_NO_WINDOW", 0)
HEADERS = {"User-Agent": "FetchX/0.7", "Accept-Encoding": "identity"}


def url_checked(value):
    if not isinstance(value, str) or len(value) > 32768 or any(ord(c) < 32 for c in value):
        raise ValueError("Enter a valid HTTP or HTTPS link.")
    url = urllib.parse.urlsplit(value)
    if url.scheme not in ("http", "https") or not url.hostname or url.username is not None or url.password is not None:
        raise ValueError("Enter an HTTP or HTTPS link without embedded credentials.")
    if url.port == 0:
        raise ValueError("Invalid port.")
    return urllib.parse.urlunsplit(url._replace(fragment=""))


def open_download(url, headers, timeout, gofile_token=None, referrer=None):
    request = urllib.request.Request(url, headers=headers)
    if referrer:
        source = urllib.parse.urlsplit(url_checked(referrer))
        dest = urllib.parse.urlsplit(url)
        if (source.scheme, source.netloc) == (dest.scheme, dest.netloc):
            request.add_unredirected_header("Referer", source.geturl())
    if gofile_token is not None:
        target = urllib.parse.urlsplit(url)
        if (target.scheme != "https" or target.port not in (None, 443)
                or target.username is not None
                or not re.fullmatch(r"(?:store|cold)[a-z0-9-]*\.gofile\.io", target.hostname or "")
                or not target.path.startswith("/download/web/")
                or not isinstance(gofile_token, str)
                or not re.fullmatch(r"[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}", gofile_token)):
            raise ValueError("Invalid GoFile session request.")
        # urllib only copies regular headers to redirected requests.
        request.add_unredirected_header("Cookie", "accountToken=" + gofile_token)
    response = urllib.request.urlopen(request, timeout=timeout)
    if gofile_token is not None and response.url != url:
        response.close()
        raise ValueError("The browser session was redirected. Refresh GoFile and try again.")
    return response


def safe_name(name):
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", ntpath.basename(name)).strip().strip(". ")
    name = name[:180].rstrip(". ") or "download"
    is_reserved = getattr(ntpath, "isreserved", lambda value: Path(value).is_reserved())
    if is_reserved(name):
        name = "_" + name
    return name


def cli():
    packaged = ROOT / "runtime/transfer/XDownload.Prototype.exe"
    if packaged.is_file():
        return [str(packaged)]
    local = Path(os.environ["LOCALAPPDATA"]) / "XDownloadManager/dotnet/dotnet.exe"
    dotnet = str(local) if local.is_file() else shutil.which("dotnet")
    dll = ROOT / "prototype/bin/Release/net10.0/XDownload.Prototype.dll"
    if not dotnet or not dll.exists():
        raise RuntimeError("Build the Windows transfer engine before selecting adapters.")
    return [dotnet, str(dll)]


def available_adapters():
    try:
        output = subprocess.check_output([*cli(), "adapters"], timeout=8, text=True,
                                         creationflags=QUIET, errors="replace")
    except (OSError, RuntimeError, subprocess.SubprocessError):
        return []
    result = []
    for header, line in zip(output.splitlines()[::2], output.splitlines()[1::2]):
        fields = header.split(" | ")
        if len(fields) >= 3 and fields[1] == "Up" and fields[2] != "Loopback":
            result.append({"name": fields[0], "type": fields[2],
                           "hasGateway": bool(line.partition(" | Gateways ")[2].strip())})
    return sorted(result, key=lambda a: not a["hasGateway"])


class Stopped(Exception):
    pass


class DownloadManager:
    MAX_TRANSFERS = 6
    CONFIRMATION_TIMEOUT = 600

    def __init__(self):
        self.data = Path(os.environ.get("XDOWNLOAD_DATA_DIR", Path(os.environ["LOCALAPPDATA"]) / "XDownloadManager/data"))
        self.default_folder = Path(os.environ.get("XDOWNLOAD_DOWNLOAD_DIR", Path.home() / "Downloads"))
        self.folder = self.default_folder
        self.parallel = 2
        self.data.mkdir(parents=True, exist_ok=True)
        self.default_folder.mkdir(parents=True, exist_ok=True)
        self.stop = threading.Event()
        self.wake = threading.Event()
        self.lock = threading.RLock()
        self.active = {}
        self.browser_streams = {}
        self.gofile_sessions = {}
        self.confirmation_deadlines = {}
        self.threads = []
        with self.db() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, request_id TEXT UNIQUE, url TEXT, name TEXT, path TEXT COLLATE NOCASE UNIQUE,
                status TEXT, total INTEGER DEFAULT 0, received INTEGER DEFAULT 0, speed REAL DEFAULT 0,
                error TEXT DEFAULT '', source TEXT, created REAL, adapters TEXT, per_adapter TEXT DEFAULT '{}',
                mode TEXT DEFAULT '', etag TEXT, final_url TEXT, quality TEXT)""")
            if "quality" not in {column["name"] for column in db.execute("PRAGMA table_info(jobs)")}:
                db.execute("ALTER TABLE jobs ADD COLUMN quality TEXT")
            db.execute("""CREATE TABLE IF NOT EXISTS preferences (
                singleton INTEGER PRIMARY KEY CHECK (singleton=1), folder TEXT NOT NULL, parallel INTEGER NOT NULL)""")
            saved = db.execute("SELECT folder, parallel FROM preferences WHERE singleton=1").fetchone()
            if saved:
                self.folder = Path(saved["folder"])
                self.parallel = saved["parallel"]

    def settings(self):
        with self.lock:
            return {"downloadFolder": str(self.folder), "defaultFolder": str(self.default_folder),
                    "parallel": self.parallel, "maxParallel": self.MAX_TRANSFERS}

    def save_settings(self, folder, parallel):
        if not isinstance(folder, str) or not folder.strip():
            raise ValueError("Enter an existing save folder.")
        candidate = Path(folder.strip()).expanduser()
        if not candidate.is_absolute() or not candidate.is_dir():
            raise ValueError("Choose an existing save folder.")
        candidate = candidate.resolve()
        if type(parallel) is not int or not 1 <= parallel <= self.MAX_TRANSFERS:
            raise ValueError(f"Choose between 1 and {self.MAX_TRANSFERS} simultaneous downloads.")
        with self.lock:
            with self.db() as db:
                db.execute("""INSERT INTO preferences VALUES (1,?,?)
                           ON CONFLICT(singleton) DO UPDATE SET folder=excluded.folder, parallel=excluded.parallel""",
                           (str(candidate), parallel))
            self.folder = candidate
            self.parallel = parallel
        self.wake.set()
        return self.settings()

    @contextlib.contextmanager
    def db(self):
        with self.lock:
            conn = sqlite3.connect(self.data / "queue.sqlite", timeout=10)
            conn.row_factory = sqlite3.Row
            try:
                with conn:
                    yield conn
            finally:
                conn.close()

    @staticmethod
    def public_job(row):
        job = dict(row)
        job["canResume"] = bool(job["etag"]) and job["mode"] == "Single stream"
        for key in ("adapters", "per_adapter"):
            job[key] = json.loads(job[key])
        for key in ("request_id", "etag", "final_url"):
            del job[key]
        return job

    def snapshot(self):
        with self.db() as db:
            rows = db.execute("SELECT * FROM jobs ORDER BY created DESC").fetchall()
        return [self.public_job(row) for row in rows]

    def find_request(self, key):
        with self.db() as db:
            return db.execute("SELECT id FROM jobs WHERE request_id=?", (key,)).fetchone()

    def add_browser(self, payload, *, confirmation=False):
        key = str(uuid.UUID(payload["requestId"]))
        previous = self.find_request(key)
        if previous:
            return previous["id"]
        url = url_checked(payload["url"])
        expires = payload.get("expiresAt")
        def check_deadline():
            if expires is not None and time.time() * 1000 >= expires:
                raise ValueError("The browser handoff expired.")
        check_deadline()
        if payload.get("kind") == "youtube":
            if not youtube.video_id(url):
                raise ValueError("Select a YouTube video to download.")
            with self.lock:
                check_deadline()
                previous = self.find_request(key)
                if previous:
                    return previous["id"]
                job = self.add(url, payload.get("filename"), request_id=key, quality=payload.get("quality"),
                               confirmation=confirmation)
                if confirmation:
                    self.confirmation_deadlines[job] = time.monotonic() + self.CONFIRMATION_TIMEOUT
                return job
        # The verified response itself is consumed by the download worker. Opening a
        # separate probe can spend a one-time URL or start two identical transfers.
        gofile_token = payload.get("gofileToken")
        response = open_download(url, HEADERS, 7, gofile_token, payload.get("referrer"))
        try:
            url_checked(response.url)
            if response.status != 200:
                raise ValueError("The server did not provide a complete download.")
            mime = response.headers.get_content_type()
            original = (payload.get("mime") or "").split(";", 1)[0].lower()
            media_kind = payload.get("mediaKind")
            if media_kind and not (
                media_kind in ("audio", "video") and
                (mime.startswith(media_kind + "/") or
                 mime in ("application/octet-stream", "application/ogg")) and
                "mpegurl" not in mime and
                not urllib.parse.urlsplit(response.url).path.lower().endswith((".m3u8", ".mpd"))
            ):
                raise ValueError("This player needs a standalone audio or video file.")
            if mime in ("text/html", "application/xhtml+xml") and mime != original:
                raise ValueError("This download requires the browser session.")
            expected = payload.get("expectedBytes")
            size = response.headers.get("Content-Length", "")
            if isinstance(expected, int) and expected > 0 and size.isdigit() and expected != int(size):
                raise ValueError("The server returned a different file outside the browser.")
            with self.lock:
                check_deadline()
                previous = self.find_request(key)
                if previous:
                    return previous["id"]
                source = "GoFile" if gofile_token else "Browser"
                job = self.add(url, payload.get("filename"), source=source, request_id=key,
                               confirmation=confirmation, total=int(size) if size.isdigit() else 0)
                self.browser_streams[job] = response
                if gofile_token:
                    self.gofile_sessions[job] = gofile_token
                if confirmation:
                    self.confirmation_deadlines[job] = time.monotonic() + self.CONFIRMATION_TIMEOUT
                response = None
                return job
        finally:
            if response is not None:
                response.close()

    def add(self, url, filename=None, destination=None, adapters=None, source="Desktop", request_id=None, quality=None,
            *, confirmation=False, total=0):
        url = url_checked(url)
        if adapters is None:
            adapters = []
        if (not isinstance(adapters, list) or len(adapters) > 2
                or not all(isinstance(a, str) and a and len(a) <= 256 for a in adapters)
                or len(set(adapters)) != len(adapters)):
            raise ValueError("Choose up to two different adapters.")
        video = youtube.video_id(url) if source == "Desktop" else None
        if video:
            if adapters:
                raise ValueError("YouTube downloads use the default connection.")
            quality = youtube.DEFAULT_QUALITY if quality is None else quality
            if not isinstance(quality, str) or quality not in youtube.QUALITIES:
                raise ValueError("Choose a supported YouTube quality.")
            youtube.tools()
            source = "YouTube"
            url = youtube.watch_url(video)
            name = safe_name(re.sub(r"\.mp4$", "", filename or f"YouTube-{video}", flags=re.I))[:176] + ".mp4"
        else:
            quality = None
            name = safe_name(filename or urllib.parse.unquote(urllib.parse.urlsplit(url).path.rsplit("/", 1)[-1]))
        folder = Path(destination or self.folder).expanduser()
        if not folder.is_absolute() or not folder.is_dir():
            raise ValueError("Choose an existing destination folder.")
        folder = folder.resolve()
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if request_id:
                previous = db.execute("SELECT id FROM jobs WHERE request_id=?", (request_id,)).fetchone()
                if previous:
                    return previous["id"]
            path = folder / name
            number = 1
            while path.exists() or db.execute("SELECT 1 FROM jobs WHERE path=?", (str(path),)).fetchone():
                path = folder / f"{Path(name).stem} ({number}){Path(name).suffix}"
                number += 1
            job_id = uuid.uuid4().hex
            status = "awaiting_confirmation" if confirmation else "queued"
            db.execute("""INSERT INTO jobs (id,request_id,url,name,path,status,source,created,adapters,quality,total)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                       (job_id, request_id, url, path.name, str(path), status, source, time.time(),
                        json.dumps(adapters), quality, total))
        if not confirmation:
            self.wake.set()
        return job_id

    def row(self, job_id):
        with self.db() as db:
            job = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if not job:
            raise ValueError("Download no longer exists.")
        return job

    def start(self):
        with self.db() as db:
            # Unconfirmed requests lose their verified response when the service exits.
            db.execute("DELETE FROM jobs WHERE status='awaiting_confirmation'")
            for row in db.execute("SELECT * FROM jobs WHERE status='publishing'").fetchall():
                done = Path(row["path"]).is_file() and not self.part(row).exists()
                db.execute("UPDATE jobs SET status=?,speed=0 WHERE id=?", ("completed" if done else "queued", row["id"]))
            db.execute("UPDATE jobs SET status='queued',speed=0 WHERE status='downloading'")
        for _ in range(self.MAX_TRANSFERS):
            thread = threading.Thread(target=self._worker, daemon=True)
            thread.start()
            self.threads.append(thread)

    def close(self):
        self.stop.set()
        self.wake.set()
        with self.lock:
            for running in self.active.values():
                running.set()
            for stream in self.browser_streams.values():
                stream.close()
            self.browser_streams.clear()
            self.gofile_sessions.clear()
            self.confirmation_deadlines.clear()
        for thread in self.threads:
            thread.join(timeout=2)

    @staticmethod
    def part(row):
        return Path(row["path"]).with_name(f".xdownload-{row['id']}.part")

    def clear_completed(self):
        with self.db() as db:
            return db.execute("DELETE FROM jobs WHERE status='completed'").rowcount

    def action(self, job_id, action):
        with self.lock:
            row = self.row(job_id)
            status = row["status"]
            with self.db() as db:
                if action == "confirm":
                    if status != "awaiting_confirmation":
                        return  # Duplicate approval must never start a second transfer.
                    db.execute("UPDATE jobs SET status='queued' WHERE id=?", (job_id,))
                    self.confirmation_deadlines.pop(job_id, None)
                elif action in ("remove", "reject"):
                    if action == "reject" and status != "awaiting_confirmation":
                        return
                    if status in ("downloading", "publishing") or job_id in self.active:
                        raise ValueError("Pause the download before removing it.")
                    self.part(row).unlink(missing_ok=True)
                    db.execute("DELETE FROM jobs WHERE id=?", (job_id,))
                else:
                    allowed = {"pause": ("queued", "downloading"), "resume": ("paused", "failed", "canceled"),
                               "cancel": ("queued", "downloading", "paused", "failed")}
                    if action not in allowed or status not in allowed[action]:
                        raise ValueError("The download has changed. Refresh its status.")
                    new = {"pause": "paused", "resume": "queued", "cancel": "canceled"}[action]
                    db.execute("UPDATE jobs SET status=?,speed=0,error='' WHERE id=?", (new, job_id))
                    if action in ("pause", "cancel") and job_id in self.active:
                        self.active[job_id].set()
                    elif action == "cancel":
                        self.part(row).unlink(missing_ok=True)
                        db.execute("UPDATE jobs SET received=0,per_adapter='{}' WHERE id=?", (job_id,))
                if action in ("cancel", "remove", "pause", "reject"):
                    unopened = self.browser_streams.pop(job_id, None)
                    if unopened is not None:
                        unopened.close()
                if action in ("cancel", "remove", "reject"):
                    self.gofile_sessions.pop(job_id, None)
                    self.confirmation_deadlines.pop(job_id, None)
        self.wake.set()

    def _worker(self):
        while not self.stop.is_set():
            with self.lock, self.db() as db:
                now = time.monotonic()
                for job, deadline in list(self.confirmation_deadlines.items()):
                    if deadline <= now:
                        self.action(job, "reject")
                row = None
                if len(self.active) < self.parallel:
                    candidates = db.execute("SELECT * FROM jobs WHERE status='queued' ORDER BY created").fetchall()
                    row = next((r for r in candidates if r["id"] not in self.active), None)
                if row:
                    event = threading.Event()
                    self.active[row["id"]] = event
                    db.execute("UPDATE jobs SET status='downloading',speed=0 WHERE id=?", (row["id"],))
            if not row:
                self.wake.wait(0.5)
                self.wake.clear()
                continue
            try:
                if row["source"] == "YouTube":
                    self._youtube(row, event)
                elif json.loads(row["adapters"]):
                    self._segmented(row, event)
                else:
                    self._stream(row, event)
                with self.lock:
                    if event.is_set():
                        raise Stopped()
                    partial = self.part(row)
                    size = partial.stat().st_size
                    self._update(row, status="publishing", total=size, received=size, speed=0)
                    if os.name == "nt":
                        try:
                            Path(str(partial) + ":Zone.Identifier").write_bytes(b"[ZoneTransfer]\r\nZoneId=3\r\n")
                        except OSError:
                            pass
                    os.rename(partial, row["path"])  # Windows never replaces an existing destination.
                    self._update(row, status="completed")
                    self.gofile_sessions.pop(row["id"], None)
                    self.active.pop(row["id"], None)
            except Exception as exc:
                with self.lock:
                    if not event.is_set():
                        extra = {"mode": exc.stage} if isinstance(exc, youtube.DownloadError) else {}
                        self._update(row, status="failed", error=str(exc) or "Transfer interrupted.", speed=0, **extra)
            finally:
                with self.lock:
                    self.active.pop(row["id"], None)
                    with self.db() as db:
                        current = db.execute("SELECT status FROM jobs WHERE id=?", (row["id"],)).fetchone()
                    if current and current["status"] == "canceled":
                        self.part(row).unlink(missing_ok=True)
                        self._update(row, received=0, per_adapter="{}")

    def _update(self, row, **fields):
        with self.db() as db:
            db.execute("UPDATE jobs SET " + ",".join(f"{k}=?" for k in fields) + " WHERE id=?",
                       (*fields.values(), row["id"]))

    def _youtube(self, row, event):
        if event.is_set():
            raise Stopped()
        self._update(row, mode="Finding YouTube quality", received=0, total=0, speed=0, per_adapter="{}")
        media = youtube.resolve(row["url"], event, row["quality"] or youtube.DEFAULT_QUALITY)
        if event.is_set():
            raise Stopped()
        last_time = time.monotonic()
        last_bytes = 0
        mode = ""

        def progress(stage, received, total):
            nonlocal last_time, last_bytes, mode
            now = time.monotonic()
            interval = now - last_time
            if mode != stage or interval >= 0.25:
                speed = (received - last_bytes) / interval if interval >= 0.25 and mode == stage else 0
                self._update(row, mode=stage, received=received, total=total, speed=speed,
                             per_adapter=json.dumps({"Default connection": received}))
                mode, last_time, last_bytes = stage, now, received

        try:
            youtube.save(media, self.part(row), event, progress)
            self._update(row, mode=media.label, speed=0,
                         per_adapter=json.dumps({"Default connection": self.part(row).stat().st_size}))
            return
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code == 429:
                youtube.defer_requests()
                raise youtube.rate_limited() from error
            if isinstance(error, urllib.error.HTTPError) and error.code in (401, 403):
                raise youtube.DownloadError("YouTube access required",
                                            "YouTube refused this stream. Open it in YouTube to check the download options.") from error
            raise ValueError("The YouTube transfer was interrupted. Retry from the queue.") from error

    def _stream(self, row, event):
        partial = self.part(row)
        offset = partial.stat().st_size if partial.is_file() and row["etag"] else 0
        headers = dict(HEADERS)
        if offset:
            headers.update({"Range": f"bytes={offset}-", "If-Range": row["etag"]})
        with self.lock:
            response = self.browser_streams.pop(row["id"], None)
            gofile_token = self.gofile_sessions.get(row["id"])
        if row["source"] == "GoFile" and not gofile_token and response is None:
            raise ValueError("The GoFile session ended. Start the download again from Chrome.")
        try:
            if response is None:
                response = open_download(row["url"], headers, 15, gofile_token)
        except urllib.error.HTTPError as exc:
            if exc.code != 416 or not offset:
                raise
            exc.close()
            response = open_download(row["url"], HEADERS, 15, gofile_token)
        with response:
            url_checked(response.url)
            if gofile_token and response.headers.get_content_type() in ("text/html", "application/xhtml+xml"):
                raise ValueError("The GoFile session expired. Refresh GoFile and try again.")
            if response.status == 206:
                match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", response.headers.get("Content-Range", ""))
                if (not offset or not match or int(match[1]) != offset or int(match[2]) != int(match[3]) - 1
                        or int(match[3]) <= offset or (row["total"] and int(match[3]) != row["total"])
                        or response.headers.get("ETag") != row["etag"] or response.url != row["final_url"]):
                    raise ValueError("The server returned an inconsistent resume range.")
                total = int(match[3])
            elif response.status == 200:
                offset = 0
                total = int(response.headers.get("Content-Length", 0))
            else:
                raise ValueError(f"Unexpected HTTP status {response.status}.")
            tag = response.headers.get("ETag", "")
            received = offset
            last_time = time.monotonic()
            last_bytes = offset
            with partial.open("ab" if offset else "wb") as file:
                self._update(row, mode="Single stream", received=offset, total=total,
                             etag=tag if tag.startswith('"') else None, final_url=response.url, per_adapter="{}")
                while not event.is_set():
                    block = response.read1(128 * 1024)
                    if not block:
                        if total and received != total:
                            raise IOError("Connection ended before the complete file arrived.")
                        file.flush()
                        os.fsync(file.fileno())
                        self._update(row, received=received, per_adapter=json.dumps({"Default connection": received}))
                        return
                    file.write(block)
                    received += len(block)
                    now = time.monotonic()
                    if now - last_time >= 0.25:
                        self._update(row, received=received, speed=(received - last_bytes) / (now - last_time),
                                     per_adapter=json.dumps({"Default connection": received}))
                        last_time, last_bytes = now, received
                self._update(row, received=received, speed=0)
                raise Stopped()

    def _segmented(self, row, event):
        adapters = json.loads(row["adapters"])
        partial = self.part(row)
        stage = partial.with_suffix(".work")
        stage.mkdir(exist_ok=True)
        work = stage / "payload"
        work.unlink(missing_ok=True)
        # A previous process may have closed while an adapter worker was still stopping.
        for old in stage.glob(".xdownload-*.partial"):
            old.unlink(missing_ok=True)
        args = [*cli(), "download", row["url"], str(work), "--desktop", "1", "--chunk-kib", "512"]
        for adapter in adapters:
            args.extend(("--adapter", adapter))
        self._update(row, mode="Segmented", total=0, received=0, per_adapter="{}")
        with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, errors="replace", creationflags=QUIET) as process:
            finished = threading.Event()
            def stop_child():
                while not finished.wait(0.15):
                    if event.is_set():
                        with contextlib.suppress(OSError):
                            process.stdin.close()
                        return
            watcher = threading.Thread(target=stop_child, daemon=True)
            watcher.start()
            message = "The adapter transfer could not finish."
            try:
                last_bytes, last_time = 0, time.monotonic()
                for line in process.stdout:
                    if line.startswith("@progress "):
                        progress = json.loads(line[len("@progress "):])
                        received = sum(progress["bytes"])
                        now = time.monotonic()
                        self._update(row, total=progress["total"], received=received, mode=progress["mode"],
                                     speed=max(0, received-last_bytes) / max(0.05, now-last_time),
                                     per_adapter=json.dumps(dict(zip(adapters, progress["bytes"]))))
                        last_bytes, last_time = received, now
                    elif line.strip():
                        message = line.strip()
                if event.is_set():
                    raise Stopped()
                if process.wait() != 0:
                    raise IOError(message)
                os.replace(work, partial)
            finally:
                finished.set()
                if process.poll() is None:
                    with contextlib.suppress(OSError):
                        process.stdin.close()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
                for old in stage.glob(".xdownload-*.partial"):
                    old.unlink(missing_ok=True)
                work.unlink(missing_ok=True)
                stage.rmdir()
