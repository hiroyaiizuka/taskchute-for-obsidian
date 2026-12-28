"""Observe the actual PTY grid and replies to one cursor position request."""
import json
import os
import re
import select
import termios
import tty
from pathlib import Path

original = termios.tcgetattr(0)
received = b""
previous = None
try:
    tty.setraw(0)
    os.write(1, b"\x1b[6n")
    with (Path.home() / "observed.jsonl").open("w", buffering=1) as output:
        while b"q" not in received:
            if select.select([0], [], [], 0.05)[0]:
                data = os.read(0, 256)
                if not data:
                    break
                received += data
            state = dict(cols=os.get_terminal_size().columns,
                         answers=len(re.findall(rb"\x1b\[\d+;\d+R", received)),
                         keys=b"".join(re.findall(rb"[a-g]", received)).decode())
            if state != previous:
                print(json.dumps(state), file=output)
                previous = state
finally:
    termios.tcsetattr(0, termios.TCSANOW, original)
print("probe finished")
