"""Chrome and Edge native messaging. Only framed JSON goes to stdout."""
import json
import struct
import sys
import urllib.error

from app import api, ensure_service, show_window


def respond(message):
    action = message.get("action") or message.get("type")
    if action == "ping":
        return {"ok": True, "version": 1}
    if action != "enqueue":
        raise ValueError("Unknown request type.")
    ensure_service()
    try:
        result = api("/api/browser-job", message, timeout=20)
    except urllib.error.HTTPError as exc:
        raise ValueError(json.load(exc).get("error", str(exc))) from exc
    # The transfer has a durable queue entry even if the window cannot be raised.
    try:
        show_window()
    except OSError:
        pass
    return {"ok": True, "accepted": True, "id": result["id"], "requestId": message["requestId"]}


def main():
    while header := sys.stdin.buffer.read(4):
        if len(header) != 4:
            return
        size, = struct.unpack("<I", header)
        if not 0 < size <= 65536:
            return
        data = sys.stdin.buffer.read(size)
        if len(data) != size:
            return
        request_id = None
        try:
            message = json.loads(data)
            request_id = message.get("requestId")
            reply = respond(message)
        except Exception as exc:
            reply = {"ok": False, "accepted": False, "error": str(exc), "requestId": request_id}
        encoded = json.dumps(reply).encode()
        sys.stdout.buffer.write(struct.pack("<I", len(encoded)) + encoded)
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
