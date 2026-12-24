"""Usage: python3 plain.py <shell> [argument ...]

Runs the shell in a terminal of its own with the default signals, and passes the
bytes between it and stdin/stdout: what any terminal app does, without the plugin.
"""
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

pid, terminal = pty.fork()
if pid == 0:
    try:
        # Python ignores SIGPIPE and SIGXFSZ, and whoever started this may ignore the others.
        for each in (signal.SIGINT, signal.SIGQUIT, signal.SIGPIPE, signal.SIGXFSZ):
            signal.signal(each, signal.SIG_DFL)
        os.execv(sys.argv[1], sys.argv[1:])
    finally:
        os._exit(126)
fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))

ways = {0: terminal, terminal: 1}
while True:
    for source in select.select(list(ways), [], [])[0]:
        try:
            data = os.read(source, 65536)
        except OSError:  # Linux says it like this when the shell has ended.
            data = b""
        if not data:
            sys.exit(0)
        while data:
            data = data[os.write(ways[source], data):]
