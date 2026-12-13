"""Stop only the service running from this installation during uninstall."""
import ctypes
from ctypes import wintypes
import os
from pathlib import Path

from app import api
from manager import ROOT


def main():
    try:
        running = api("/api/health", timeout=1)
        if running.get("installation") != str(ROOT):
            return
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
                                                     ctypes.POINTER(wintypes.DWORD)]
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        process = kernel.OpenProcess(0x00100000 | 0x1000, False, running["pid"])
        if not process:
            return
        try:
            path = ctypes.create_unicode_buffer(32768)
            length = wintypes.DWORD(len(path))
            if not kernel.QueryFullProcessImageNameW(process, 0, path, ctypes.byref(length)):
                return
            if Path(path.value).resolve().parent != (ROOT / "runtime/python").resolve():
                return
            api("/api/stop-installation", {"installation": str(ROOT)})
            kernel.WaitForSingleObject(process, 15000)
        finally:
            kernel.CloseHandle(process)
    except (OSError, KeyError, ValueError):
        pass


if __name__ == "__main__":
    main()
