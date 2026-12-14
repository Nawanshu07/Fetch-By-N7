"""Resolve a public YouTube video to a single MP4 containing audio and video."""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


ROOT = Path(__file__).resolve().parents[2]
WATCH_HOSTS = {"www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"}
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")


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
    extractor, runtime = tools()
    args = [
        str(Path(sys.executable).with_name("python.exe")), "-E", "-s", extractor,
        "--ignore-config", "--no-plugin-dirs", "--no-cache-dir",
        "--no-remote-components", "--no-js-runtimes", "--js-runtimes", runtime,
        "--no-playlist", "--socket-timeout", "10", "--retries", "0", "--extractor-retries", "1",
        "--no-warnings", "--dump-single-json",
        "--format", "b[protocol=https][ext=mp4][acodec!=none][vcodec!=none]", "--", url,
    ]
    deadline = time.monotonic() + 45
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
        while True:
            if stop.is_set() or time.monotonic() >= deadline:
                proc.kill()
                proc.communicate()
                raise ValueError("YouTube took too long to provide the video.")
            try:
                output, errors = proc.communicate(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                continue
        if proc.returncode:
            error = errors.decode("utf-8", errors="replace").lower()
            if any(text in error for text in ("sign in", "private video", "age-restricted", "members-only")):
                raise ValueError("YouTube requires access that is unavailable for this download.")
            raise ValueError("YouTube did not provide a downloadable MP4 for this video.")
    result = json.loads(output)
    source = result.get("url", "")
    if result.get("id") != video_id(url) or not media_url(source):
        raise ValueError("YouTube did not return a valid MP4 URL.")
    agent = result.get("http_headers", {}).get("User-Agent")
    return source, {"User-Agent": agent} if isinstance(agent, str) and agent else {}
