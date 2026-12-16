"""Verify YouTube format selection and a real FFmpeg join with synthetic media."""
import io
import subprocess
import sys
import tempfile
import threading
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "desktop" / "engine"))
import youtube


class QualityTest(unittest.TestCase):
    def test_quality_cap_and_combined_fallback(self):
        self.assertEqual(
            youtube.format_selector("720", True),
            "bv*[protocol=https][ext=mp4][height<=720]+ba[protocol=https][ext=m4a]"
            "/b[protocol=https][ext=mp4][height<=720]",
        )
        self.assertEqual(youtube.format_selector("best", False), "b[protocol=https][ext=mp4]")
        with self.assertRaises(ValueError):
            youtube.format_selector("unsupported", True)

    def test_parallel_tracks_retry_only_interrupted_audio(self):
        together = threading.Barrier(2, timeout=3)
        base = "https://fixture.googlevideo.com/videoplayback?"
        video = youtube.Video(1080, tuple(youtube.Track(base + kind, {}, 4)
                                           for kind in ("video", "audio")), "fixture")
        attempts = {"audio": 0, "video": 0}
        updates = []

        def fetch(request, timeout):
            kind = request.full_url.split("?")[1]
            attempts[kind] += 1
            if attempts[kind] == 1:
                together.wait()
            body = b"ab" if kind == "audio" and attempts[kind] == 1 else b"abcd"
            response = io.BytesIO(body)
            response.status = 200
            response.url = request.full_url
            response.headers = Message()
            response.headers["Content-Type"] = "application/octet-stream"
            response.headers["Content-Length"] = "4"
            return response

        def join(_, picture, sound, output, stop):
            output.write_bytes(picture.read_bytes() + sound.read_bytes())

        with (tempfile.TemporaryDirectory() as directory,
              patch.object(youtube.urllib.request, "urlopen", side_effect=fetch),
              patch.object(youtube, "mux", side_effect=join)):
            output = Path(directory) / "out.mp4"
            youtube.save(video, output, threading.Event(), lambda _, n, total: updates.append((n, total)))
            self.assertEqual(output.read_bytes(), b"abcdabcd")
            self.assertEqual(attempts, {"video": 1, "audio": 2})
            self.assertEqual(updates, sorted(updates))
            self.assertEqual(updates[-1], (8, 8))

    def test_joins_1080p_video_and_audio_without_reencoding(self):
        ffmpeg = youtube.ffmpeg_path()
        if not ffmpeg:
            self.skipTest("FFmpeg is required to exercise the merge")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            video, audio, output = (root / name for name in ("input.mp4", "input.m4a", "output.mp4"))
            subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                            "color=c=blue:s=1920x1080:r=24", "-t", "0.3", "-c:v",
                            "libx264", "-preset", "ultrafast", str(video)], check=True)
            subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                            "sine=frequency=440", "-t", "0.3", "-c:a", "aac", str(audio)], check=True)
            picture = "https://fixture.googlevideo.com/videoplayback?track=video"
            sound = "https://fixture.googlevideo.com/videoplayback?track=audio"
            formats = [
                {"url": picture, "ext": "mp4", "height": 1080, "vcodec": "avc1", "acodec": "none",
                 "filesize": video.stat().st_size},
                {"url": sound, "ext": "m4a", "vcodec": "none", "acodec": "mp4a",
                 "filesize": audio.stat().st_size},
            ]
            media = youtube.video_from_metadata({"id": "fixture", "requested_formats": formats}, "fixture", ffmpeg)
            self.assertEqual(media.label, "YouTube 1080p")

            def fetch(request, timeout):
                is_video = request.full_url == picture
                content = (video if is_video else audio).read_bytes()
                response = io.BytesIO(content)
                response.status = 200
                response.url = request.full_url
                response.headers = Message()
                response.headers["Content-Type"] = "video/mp4" if is_video else "audio/mp4"
                response.headers["Content-Length"] = str(len(content))
                return response

            stages = []
            with patch.object(youtube.urllib.request, "urlopen", side_effect=fetch) as opened:
                youtube.save(media, output, threading.Event(), lambda stage, *_: stages.append(stage))
                self.assertCountEqual([call.args[0].full_url for call in opened.call_args_list], [picture, sound])
            self.assertIn("YouTube 1080p · joining audio", stages)
            inspection = subprocess.run([ffmpeg, "-hide_banner", "-i", str(output),
                                         "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"],
                                        capture_output=True, text=True, check=True)
            self.assertIn("1920x1080", inspection.stderr)
            self.assertIn("Audio: aac", inspection.stderr)


if __name__ == "__main__":
    unittest.main()
