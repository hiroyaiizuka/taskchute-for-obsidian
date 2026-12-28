"""Report only synthetic input, the real PTY size and cursor reply counts."""
import json
import os
import re
import select
import sys
import termios
import time
import tty
from pathlib import Path

shell = int(sys.argv[1])
original = termios.tcgetattr(0)
received = b""
previous = None
markers = {"a": "ORIGIN-147", "b": "RECEIVED-258", "c": "RESIZED-369"}
emitted = {}
bursts = ["FIRST", "MOVED", "WIDE"]
try:
    tty.setraw(0)
    with (Path.home() / "probe.jsonl").open("w", buffering=1) as output:
        while b"q" not in received:
            if select.select([0], [], [], 0.05)[0]:
                data = os.read(0, 256)
                if not data:
                    break
                received += data
                for key in re.findall(rb"[abc]", data):
                    os.write(1, ("\r\n" + markers[key.decode()] + "\r\n\x1b[6n").encode())
            if bursts and (Path.home() / bursts[0]).exists():
                stage = bursts.pop(0)
                for index in range(1, 5):
                    time.sleep(0.6)
                    mark = f"{stage}-{index}"
                    os.write(1, ("\r\n" + mark + "\r\n").encode())
                    emitted[mark] = time.time_ns() // 1000000
                    print(json.dumps(dict(previous, emitted=emitted)), file=output)
            state = dict(cols=os.get_terminal_size().columns, shellPid=os.getppid(), emitted=emitted,
                         sameShell=os.getppid() == shell,
                         answers=len(re.findall(rb"\x1b\[\d+;\d+R", received)),
                         keys=b"".join(re.findall(rb"[abc]", received)).decode())
            if state != previous:
                print(json.dumps(state), file=output)
                previous = state
finally:
    termios.tcsetattr(0, termios.TCSANOW, original)
