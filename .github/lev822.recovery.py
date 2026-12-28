"""Observe only the two settings files of this disposable vault."""
import ctypes
import errno
import json
import os
import select
import struct
import sys
import time
from pathlib import Path

folder = Path(sys.argv[1])
paths = {"main": folder / "data.json", "copy": folder / "data-backup.json"}
lib = ctypes.CDLL(None, use_errno=True)
fd = lib.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
if fd < 0:
    raise OSError(ctypes.get_errno())
watch = {}
kinds = {2: "modify", 8: "closeWrite", 1024: "delete", 2048: "move", 16384: "overflow", 32768: "ignored"}


def record(name, kind):
    row = {"us": time.time_ns() // 1000, "file": name, "kind": kind}
    if name in paths:
        path = paths[name]
        row["size"] = path.stat().st_size if path.exists() else -1
        if kind == "closeWrite":
            try:
                s = json.loads(path.read_bytes())
                row.update(minutes=s.get("defaultReminderMinutes"), today=s.get("dayCommentsEnabled"),
                           project=s.get("projectCommentsEnabled"), folders=bool(s.get("folderNames")))
            except (OSError, ValueError, AttributeError):
                row["invalid"] = True
    print(json.dumps(row), flush=True)


while True:
    for name, path in paths.items():
        if name in watch.values():
            continue
        wd = lib.inotify_add_watch(fd, os.fsencode(path), 2 | 8 | 1024 | 2048 | 0x02000000)
        if wd >= 0:
            watch[wd] = name
            record(name, "attach")
        elif ctypes.get_errno() != errno.ENOENT:
            raise OSError(ctypes.get_errno())
    ready = select.select([fd, 0], [], [], None if len(watch) == 2 else 0.001)[0]
    if fd in ready:
        buf = os.read(fd, 16384)
        pos = 0
        while pos < len(buf):
            wd, mask, _, length = struct.unpack_from("iIII", buf, pos)
            pos += 16 + length
            for bit, kind in kinds.items():
                if mask & bit:
                    record(watch.get(wd, "unknown"), kind)
            if mask & (1024 | 2048 | 32768):
                watch.pop(wd, None)
    if 0 in ready:
        break
for name in paths:
    record(name, "stop")
