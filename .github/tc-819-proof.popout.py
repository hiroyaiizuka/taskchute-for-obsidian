"""Read single test keys on the PTY. Never evaluate an input line."""
import json
import os
import select
import sys
import time
import tty
from pathlib import Path

shell = int(sys.argv[1])
name = sys.argv[2]
home = Path.home()
tty.setraw(0)
keys = ""
other = 0
last = None
with (home / (name + ".jsonl")).open("w", buffering=1) as output:
    os.write(1, ("\r\nORIGIN-" + name + "\r\n").encode())
    while True:
        if select.select([0], [], [], 0.04)[0]:
            data = os.read(0, 256)
            if not data:
                break
            for code in data:
                if code in b"pnz":
                    keys += chr(code)
                    os.write(1, ("\r\nKEY-" + name + "-" + chr(code) + "\r\n").encode())
                else:
                    other += 1
        state = dict(keys=keys, other=other, cols=os.get_terminal_size().columns,
                     shellPid=shell, receiver=os.getpid(), sameShell=shell == os.getppid())
        if state != last:
            print(json.dumps(dict(state, at=time.time_ns() // 1000000)), file=output)
            last = state
