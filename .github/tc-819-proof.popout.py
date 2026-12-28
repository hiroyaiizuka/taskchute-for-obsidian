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
markers = {"a": "RECEIVED-258"}
emitted = {}
bursts = ["FIRST"]
try:
    tty.setraw(0)
    os.write(1, b"\r\nORIGIN-147\r\n")
    with (Path.home() / "probe.jsonl").open("w", buffering=1) as output:
        while b"q" not in received:
            if select.select([0], [], [], 0.05)[0]:
                data = os.read(0, 256)
                if not data:
                    break
                received += data
                for key in re.findall(rb"[a]", data):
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
                         sameShell=os.getppid() == shell, receivedBytes=len(received),
                         otherBytes=len(re.sub(rb"a|\x1b\[\d+;\d+R", b"", received)),
                         answers=len(re.findall(rb"\x1b\[\d+;\d+R", received)),
                         keys=b"".join(re.findall(rb"[a]", received)).decode())
            if state != previous:
                print(json.dumps(state), file=output)
                previous = state
finally:
    termios.tcsetattr(0, termios.TCSANOW, original)
