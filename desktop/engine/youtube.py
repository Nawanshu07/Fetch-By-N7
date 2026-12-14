"""Resolve a public YouTube video to a single MP4 containing audio and video."""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


ROOT = Path(__file__).resolve().parents[2]
WATCH_HOSTS = {"www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"}
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
RESOLVE_LOCK = threading.Lock()
RATE_LIMIT_SECONDS = 120
resume_after = 0.0


class DownloadError(ValueError):
    def __init__(self, stage, message):
        super().__init__(message)
        self.stage = stage


def rate_limited():
    return DownloadError("YouTube rate limit",
                         "YouTube rate-limited these requests (HTTP 429). Wait a few minutes before retrying.")


def extraction_error(stderr):
    message = stderr.lower().replace("’", "'")
    if re.search(r"\b(?:http(?: error)?|status(?: code)?)\s*:?\s*429\b", message) or "too many requests" in message:
        return rate_limited()
    if any(text in message for text in ("confirm you're not a bot", "sign in", "private video",
                                        "age-restricted", "members-only")):
        return DownloadError("YouTube access required",
                             "YouTube requires access for this video. Open it in YouTube to check the download options.")
    if "requested format is not available" in message or "no video formats" in message:
        return DownloadError("YouTube format unavailable",
                             "YouTube did not offer a combined MP4 with audio and video for this video.")
    if any(text in message for text in ("timed out", "unable to download", "temporary failure", "connection reset")):
        return DownloadError("YouTube connection failed",
                             "XDownload could not reach YouTube. Retry after checking your connection.")
    return DownloadError("YouTube video unavailable", "YouTube did not provide a playable MP4 for this download.")


def defer_requests():
    global resume_after
    resume_after = time.monotonic() + RATE_LIMIT_SECONDS


def video_id(url):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname not in WATCH_HOSTS or parsed.port not in (None, 443):
        return None
    if parsed.hostname == "youtu.be":
        candidate = parsed.path.strip("/")
    elif parsed.path == "/watch":
        candidate = parse_qs(parsed.query).get("v", [""])[0]
    else:
        path = re.fullmatch(r"/(?:shorts|live|embed)/([^/]+)/?", parsed.path)
        candidate = path.group(1) if path else ""
    return candidate if VIDEO_ID.fullmatch(candidate) else None


def watch_url(identifier):
    return "https://www.youtube.com/watch?v=" + identifier


def tools():
    packaged = ROOT / "runtime/youtube"
    cached = Path(os.environ["LOCALAPPDATA"]) / "XDownloadManager/build-cache/youtube-2026.12.12"
    for directory in (packaged, cached):
        extractor = directory / "yt-dlp.pyz"
        if extractor.is_file():
            runtime = directory / "qjs.exe"
            if runtime.is_file():
                return str(extractor), "quickjs:" + str(runtime)
            if node := shutil.which("node"):
                return str(extractor), "node:" + node
    raise ValueError("YouTube support needs the updated XDownload setup.")


def media_url(url):
    parsed = urlsplit(url)
    return (parsed.scheme == "https" and parsed.port in (None, 443)
            and parsed.username is None and parsed.password is None
            and (parsed.hostname or "").endswith(".googlevideo.com")
            and parsed.path == "/videoplayback")


def resolve(url, stop):
    # Resolve one video at a time so concurrent queue entries don't burst the watch endpoint.
    while not stop.is_set():
        if RESOLVE_LOCK.acquire(timeout=0.25):
            try:
                if stop.is_set():
                    break
                if time.monotonic() < resume_after:
                    raise rate_limited()
                return _resolve(url, stop)
            finally:
                RESOLVE_LOCK.release()
    raise DownloadError("YouTube lookup stopped", "YouTube lookup stopped.")


def _resolve(url, stop):
    extractor, runtime = tools()
    args = [
        str(Path(sys.executable).with_name("python.exe")), "-E", "-s", extractor,
        "--ignore-config", "--no-plugin-dirs", "--no-cache-dir",
        "--no-remote-components", "--no-js-runtimes", "--js-runtimes", runtime,
        "--no-playlist", "--socket-timeout", "10", "--retries", "0", "--extractor-retries", "0",
        "--dump-single-json",
        "--format", "b[protocol=https][ext=mp4][acodec!=none][vcodec!=none]", "--", url,
    ]
    deadline = time.monotonic() + 45
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
        while True:
            if stop.is_set() or time.monotonic() >= deadline:
                proc.kill()
                proc.communicate()
                raise DownloadError("YouTube connection failed", "YouTube took too long to provide the video.")
            try:
                output, errors = proc.communicate(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                continue
        if proc.returncode:
            error = extraction_error(errors.decode("utf-8", errors="replace"))
            if error.stage == "YouTube rate limit":
                defer_requests()
            raise error
    result = json.loads(output)
    source = result.get("url", "")
    if result.get("id") != video_id(url) or not media_url(source):
        raise ValueError("YouTube did not return a valid MP4 URL.")
    safe_headers = {"User-Agent", "Accept", "Accept-Language"}
    return source, {key: value for key, value in result.get("http_headers", {}).items()
                    if key in safe_headers and isinstance(value, str) and value}
