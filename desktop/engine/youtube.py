"""Resolve and save eligible YouTube video and audio tracks."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


ROOT = Path(__file__).resolve().parents[2]
WATCH_HOSTS = {"www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"}
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
RESOLVE_LOCK = threading.Lock()
RATE_LIMIT_SECONDS = 120
DEFAULT_QUALITY = "1080"
QUALITIES = {"best", "2160", "1440", "1080", "720", "480", "360"}
resume_after = 0.0


class DownloadError(ValueError):
    def __init__(self, stage, message):
        super().__init__(message)
        self.stage = stage


@dataclass(frozen=True)
class Track:
    url: str
    headers: dict
    size: int


@dataclass(frozen=True)
class Video:
    height: int
    tracks: tuple[Track, ...]
    ffmpeg: str | None

    @property
    def label(self):
        return f"YouTube {self.height}p" if self.height else "YouTube MP4"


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
                             "YouTube did not offer MP4 video and audio within the selected quality limit.")
    if any(text in message for text in ("timed out", "unable to download", "temporary failure", "connection reset")):
        return DownloadError("YouTube connection failed",
                             "FetchX could not reach YouTube. Retry after checking your connection.")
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
    raise ValueError("YouTube support needs the updated FetchX setup.")


def media_url(url):
    parsed = urlsplit(url)
    return (parsed.scheme == "https" and parsed.port in (None, 443)
            and parsed.username is None and parsed.password is None
            and (parsed.hostname or "").endswith(".googlevideo.com")
            and parsed.path == "/videoplayback")


def ffmpeg_path():
    packaged = ROOT / "runtime/youtube/ffmpeg.exe"
    cached = Path(os.environ["LOCALAPPDATA"]) / "XDownloadManager/build-cache/ffmpeg-9.1/ffmpeg.exe"
    return next((str(path) for path in (packaged, cached) if path.is_file()), None) or shutil.which("ffmpeg")


def format_selector(quality, has_merger):
    if quality not in QUALITIES:
        raise ValueError("Choose a supported YouTube quality.")
    cap = "" if quality == "best" else f"[height<={quality}]"
    video = f"[protocol=https][ext=mp4]{cap}"
    combined = f"b{video}"
    return f"bv*{video}+ba[protocol=https][ext=m4a]/{combined}" if has_merger else combined


def resolve(url, stop, quality=DEFAULT_QUALITY):
    # Resolve one video at a time so concurrent queue entries don't burst the watch endpoint.
    while not stop.is_set():
        if RESOLVE_LOCK.acquire(timeout=0.25):
            try:
                if stop.is_set():
                    break
                if time.monotonic() < resume_after:
                    raise rate_limited()
                return _resolve(url, stop, quality)
            finally:
                RESOLVE_LOCK.release()
    raise DownloadError("YouTube lookup stopped", "YouTube lookup stopped.")


def _resolve(url, stop, quality):
    extractor, runtime = tools()
    ffmpeg = ffmpeg_path()
    args = [
        str(Path(sys.executable).with_name("python.exe")), "-E", "-s", extractor,
        "--ignore-config", "--no-plugin-dirs", "--no-cache-dir",
        "--no-remote-components", "--no-js-runtimes",
        # Only direct HTTPS MP4/M4A formats are eligible for this downloader.
        "--extractor-args", "youtube:skip=hls,dash",
        "--no-playlist", "--socket-timeout", "10", "--retries", "0", "--extractor-retries", "0",
        "--dump-single-json",
        "--format", format_selector(quality, bool(ffmpeg)),
    ]
    # Let the extractor select a supported Node version when installed.
    # Keep the bundled QuickJS runtime available on machines without Node.
    if program_files := os.environ.get("ProgramFiles"):
        node = Path(program_files) / "nodejs/node.exe"
        if node.is_file() and runtime.startswith("quickjs:"):
            args.extend(("--js-runtimes", "node:" + str(node)))
    args.extend(("--js-runtimes", runtime))
    if ffmpeg:
        args.extend(("--ffmpeg-location", ffmpeg))
    args.extend(("--", url))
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
    return video_from_metadata(result, video_id(url), ffmpeg)


def video_from_metadata(result, identifier, ffmpeg):
    formats = result.get("requested_formats") or [result]
    if result.get("id") != identifier or len(formats) not in (1, 2) or (len(formats) == 2 and not ffmpeg):
        raise ValueError("YouTube did not return the requested video and audio tracks.")
    if formats[0].get("ext") != "mp4" or (len(formats) == 2 and formats[1].get("ext") != "m4a"):
        raise ValueError("YouTube did not return MP4-compatible tracks.")
    if formats[0].get("vcodec") in (None, "none") or formats[-1].get("acodec") in (None, "none"):
        raise ValueError("YouTube did not return both video and audio.")
    safe_headers = {"User-Agent", "Accept", "Accept-Language"}
    tracks = []
    for item in formats:
        source = item.get("url", "")
        if not media_url(source):
            raise ValueError("YouTube did not return a valid media URL.")
        headers = {key: value for key, value in item.get("http_headers", {}).items()
                   if key in safe_headers and isinstance(value, str) and value}
        headers["Accept-Encoding"] = "identity"
        tracks.append(Track(source, headers, item.get("filesize") or item.get("filesize_approx") or 0))
    return Video(formats[0].get("height") or 0, tuple(tracks), ffmpeg)


def save(video, output, stop, progress):
    counts = [0] * len(video.tracks)
    sizes = [track.size for track in video.tracks]
    lock = threading.Lock()
    failed = threading.Event()

    def check_stop():
        if stop.is_set() or failed.is_set():
            raise DownloadError("YouTube download stopped", "YouTube download stopped.")

    def transfer(index, name):
        track = video.tracks[index]
        request = urllib.request.Request(track.url, headers=track.headers)
        with urllib.request.urlopen(request, timeout=15) as response:
            if (response.status != 200 or not media_url(response.url) or
                    response.headers.get_content_type() not in
                    ("video/mp4", "audio/mp4", "audio/m4a", "audio/x-m4a", "application/octet-stream")):
                raise DownloadError("YouTube invalid response", "YouTube returned an unexpected media response.")
            expected = int(response.headers.get("Content-Length", 0))
            received = 0
            with lock:
                sizes[index] = expected or track.size
            with name.open("wb") as file:
                while True:
                    check_stop()
                    block = response.read1(256 * 1024)
                    if not block:
                        break
                    file.write(block)
                    received += len(block)
                    with lock:
                        # Never double-count a prefix fetched again after a retry.
                        if received > counts[index]:
                            counts[index] = received
                            progress(video.label, sum(counts), sum(sizes) if all(sizes) else 0)
                if not received or (expected and received != expected):
                    raise ConnectionError("Incomplete YouTube response.")
                if len(video.tracks) == 1:
                    file.flush()
                    os.fsync(file.fileno())
            return received

    def download_track(index, name):
        for attempt in range(2):
            check_stop()
            try:
                return transfer(index, name)
            except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
                if isinstance(error, urllib.error.HTTPError):
                    error.close()
                    if error.code not in (408, 500, 502, 503, 504):
                        raise
                if attempt:
                    raise
                stop.wait(0.3)

    if len(video.tracks) == 1:
        download_track(0, output)
        return

    with tempfile.TemporaryDirectory(prefix=".xdownload-media-", dir=output.parent) as directory:
        stage = Path(directory)
        picture = stage / "video.mp4"
        sound = stage / "audio.m4a"
        combined = stage / "combined.mp4"
        with ThreadPoolExecutor(max_workers=2, thread_name_prefix="youtube") as pool:
            futures = [pool.submit(download_track, i, path) for i, path in enumerate((picture, sound))]
            try:
                size = sum(future.result() for future in as_completed(futures))
            finally:
                failed.set()
        if stop.is_set():
            raise DownloadError("YouTube download stopped", "YouTube download stopped.")
        progress(video.label + " · joining audio", size, size)
        mux(video.ffmpeg, picture, sound, combined, stop)
        with combined.open("r+b") as file:
            os.fsync(file.fileno())
        os.replace(combined, output)


def mux(ffmpeg, video, audio, output, stop):
    args = [ffmpeg, "-nostdin", "-v", "error", "-i", str(video), "-i", str(audio),
            "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-f", "mp4", str(output)]
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
        while True:
            if stop.is_set():
                proc.kill()
                proc.communicate()
                raise DownloadError("YouTube download stopped", "YouTube download stopped.")
            try:
                proc.communicate(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                continue
        if proc.returncode or not output.is_file() or not output.stat().st_size:
            raise DownloadError("YouTube merge failed", "FetchX could not join the YouTube audio and video.")
