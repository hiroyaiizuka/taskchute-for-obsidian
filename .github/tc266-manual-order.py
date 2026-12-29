"""Observe only the seeded data.json. Times mark receipt, not syscall entry."""
import ctypes
import json
import os
import select
import struct
import sys
import time


target = sys.argv[1]
origin = int(sys.argv[2])
events = {0x20: "open", 0x02: "modify", 0x08: "closeWrite", 0x10: "closeRead",
          0x40: "moveOut", 0x80: "replace", 0x100: "create", 0x200: "delete"}
libc = ctypes.CDLL(None)
file = os.open(target, os.O_RDONLY)
watch = libc.inotify_init1(os.O_NONBLOCK)
if libc.inotify_add_watch(watch, os.fsencode(os.path.dirname(target)), sum(events)) < 0:
    sys.exit(1)


def now():
    return (time.monotonic_ns() - origin) // 1000


def sample():
    try:
        before = os.fstat(file)
        data = json.loads(os.pread(file, before.st_size, 0))
        after = os.stat(target)
        if (not os.path.samestat(before, after) or before.st_mtime_ns != after.st_mtime_ns
                or data.get("defaultReminderMinutes") != 37):
            return None
        value = data.get("dayCommentsEnabled")
        return value if isinstance(value, bool) else None
    except (OSError, ValueError, AttributeError):
        return None


print("ready", flush=True)
while True:
    ready, _, _ = select.select([watch, sys.stdin], [], [])
    if watch not in ready:
        break
    batch = os.read(watch, 65536)
    received = now()
    offset = 0
    while offset < len(batch):
        _, mask, _, length = struct.unpack_from("iIII", batch, offset)
        offset += 16
        name = batch[offset:offset + length].rstrip(b"\0")
        offset += length
        if name and name != b"data.json":
            continue
        event = [received, events.get(mask, "unknown")]
        if mask == 0x08:
            value = sample()
            # A later modification may already have overtaken this notification.
            pending = offset < len(batch) or bool(select.select([watch], [], [], 0)[0])
            event.extend([now(), value, pending])
        print(json.dumps(event), flush=True)
