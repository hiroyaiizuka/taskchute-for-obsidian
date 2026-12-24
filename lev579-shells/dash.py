"""Usage: python3 dash.py <shell> <base.cjs> <fixed.cjs> <out folder> [runs]

Ctrl+C while a line is written: the same keys to the same shell in a plain
terminal, and in the plugin's wrapper before and after the fix. Measures only;
nothing here says what is right.
"""
import concurrent.futures
import fcntl
import json
import os
import pty
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

SHELL, BASE, FIXED, OUT = sys.argv[1:5]
RUNS = int(sys.argv[5]) if len(sys.argv) > 5 else 5
HERE = os.path.dirname(os.path.abspath(__file__))
PROMPT = b"PROMPT> "
SIGNALS = {"INT": signal.SIGINT, "QUIT": signal.SIGQUIT}

if os.environ.get("REAL_HOME") and os.path.expanduser("~") == os.environ["REAL_HOME"]:
    sys.exit("This is the real home")

# What is started, and the signals it is started with as ignored.
CONDITIONS = {
    "plain terminal": ("pty", []),
    "plain terminal, SIGINT ignored at the start": ("pty", ["INT"]),
    "plain terminal, SIGQUIT ignored at the start": ("pty", ["QUIT"]),
    "script(1) alone": ("script", []),
    "wrapper before the fix": (BASE, []),
    "wrapper after the fix": (FIXED, []),
}
if not sys.platform.startswith("linux"):
    del CONDITIONS["script(1) alone"]


class Terminal:
    def __init__(self, kind, ignored):
        self.home = tempfile.mkdtemp(prefix="lev579-dash-")
        with open(os.path.join(self.home, ".profile"), "w") as file:
            file.write("PS1='PROMPT> '\n")
        env = {
            "HOME": self.home, "ENV": os.path.join(self.home, ".profile"), "PATH": os.environ["PATH"], "SHELL": SHELL,
            "TERM": "xterm-256color", "LANG": "C", "HISTFILE": "/dev/null",
        }
        self.output = b""
        self.child = None
        if kind == "pty":
            self.pid, fd = pty.fork()
            if self.pid == 0:
                try:
                    # Python ignores SIGPIPE and SIGXFSZ, and that would be handed on.
                    for each in (signal.SIGINT, signal.SIGQUIT, signal.SIGPIPE, signal.SIGXFSZ):
                        signal.signal(each, signal.SIG_DFL)
                    for each in ignored:
                        signal.signal(SIGNALS[each], signal.SIG_IGN)
                    os.chdir(self.home)
                    os.execve(SHELL, [SHELL, "-i", "-l"], env)
                finally:
                    os._exit(126)
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
            self.reader = self.writer = fd
        else:
            transcript = os.path.join(self.home, "transcript.log")
            if kind == "script":
                command = ["/usr/bin/script", "-qefc", f"exec {SHELL} -i -l", transcript]
                env["SHELL"] = "/bin/sh"
            else:
                command = json.loads(subprocess.check_output(["node", os.path.join(HERE, "command.cjs"), kind, SHELL, transcript]))
            self.child = subprocess.Popen(
                command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0,
                cwd=self.home, env=env, start_new_session=True,
            )
            self.pid = self.child.pid
            self.reader, self.writer = self.child.stdout.fileno(), self.child.stdin.fileno()

    def read(self, seconds, is_seen=None):
        """Reads for so long, or until it is seen; returns the ms that took, None when it was not seen."""
        start = time.monotonic()
        while time.monotonic() - start < seconds:
            if is_seen and is_seen():
                return round((time.monotonic() - start) * 1000)
            if select.select([self.reader], [], [], 0.01)[0]:
                try:
                    chunk = os.read(self.reader, 65536)
                except OSError:
                    chunk = b""
                if not chunk:
                    time.sleep(0.01)
                self.output += chunk
        return None

    def type(self, text):
        try:
            os.write(self.writer, text)
        except OSError:
            pass

    def shell_pid(self):
        """The shell itself, also when others are around it."""
        rows = [line.split(None, 2) for line in subprocess.check_output(["ps", "-axo", "pid=,ppid=,args="], text=True).splitlines()]
        rows = [(int(row[0]), int(row[1]), row[2]) for row in rows if len(row) == 3]
        family = {self.pid}
        for _ in range(12):
            family |= {pid for pid, parent, _ in rows if parent in family}
        found = [pid for pid, _, args in rows if pid in family and args.strip() == f"{SHELL} -i -l"]
        return found[-1] if found else None

    def close(self):
        try:
            os.killpg(self.pid, signal.SIGKILL)
        except OSError:
            pass
        if self.child:
            self.child.wait()
        else:
            # First: macOS keeps the shell until what it wrote is read or this is closed.
            os.close(self.reader)
            os.waitpid(self.pid, 0)
        shutil.rmtree(self.home, ignore_errors=True)


def state(pid):
    """How the shell is now: alive, what it does with the signals, and how its terminal is set."""
    if pid is None:
        return {"alive": False}
    found = {}
    try:
        with open(f"/proc/{pid}/status") as file:
            rows = dict(line.rstrip("\n").split(":\t", 1) for line in file if ":\t" in line)
        found = {"alive": not rows["State"].startswith("Z"), "state": rows["State"]}
        for name, number in SIGNALS.items():
            has = lambda key: bool(int(rows[key], 16) >> (number - 1) & 1)
            found[name] = "ignored" if has("SigIgn") else "caught" if has("SigCgt") else "default"
            if has("SigBlk"):
                found[name] += ", blocked"
            if has("SigPnd") or has("ShdPnd"):
                found[name] += ", pending"
        with open(f"/proc/{pid}/wchan") as file:
            found["waits in"] = file.read()
        with open(f"/proc/{pid}/stat") as file:
            fields = file.read().rsplit(")", 1)[1].split()
        found["in front"] = fields[2] == fields[5]
    except (OSError, KeyError):
        if not found:
            alive = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
            return {"alive": bool(alive) and not alive.startswith("Z"), "state": alive}
    try:
        tty = os.open(f"/proc/{pid}/fd/0", os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK)
        flags = termios.tcgetattr(tty)
        os.close(tty)
        found["tty"] = " ".join(
            ("" if flags[at] & getattr(termios, name) else "-") + name.lower()
            for at, name in ((0, "ICRNL"), (3, "ICANON"), (3, "ISIG"), (3, "ECHO"), (3, "NOFLSH"))
        )
    except (OSError, termios.error) as error:
        found["tty"] = str(error)
    return found


def measure(name, run):
    kind, ignored = CONDITIONS[name]
    terminal = Terminal(kind, ignored)
    seen = {"condition": name, "run": run, "output": {}}
    try:
        def step(label, keys, seconds, sign=None):
            at = len(terminal.output)
            terminal.type(keys)
            ms = terminal.read(seconds, sign and (lambda: sign in terminal.output[at:]))
            seen["output"][label] = terminal.output[at:].decode("utf8", "replace")
            return ms

        if terminal.read(15, lambda: PROMPT in terminal.output) is None:
            seen["error"] = "no prompt: " + repr(terminal.output[-300:])
            return seen
        terminal.read(0.4)
        pid = terminal.shell_pid()
        seen["at the prompt"] = state(pid)
        step("the line", b"echo not_$((1+1))", 0.3)
        seen["ms to a new prompt"] = step("Ctrl+C", b"\x03", 4, PROMPT)
        seen["after Ctrl+C"] = state(pid)
        terminal.read(0.2)
        seen["ms to the next command"] = step("the next command", b"echo yes_$((1+1))\r", 4, b"yes_2")
        seen["after the next command"] = state(pid)
        step("Enter", b"\r", 1.5)
        seen["ran after Enter"] = "yes_2" in seen["output"]["Enter"]
        seen["ms to the command after that"] = step("the command after that", b"echo third_$((1+2))\r", 3, b"third_3")
        seen["ran late"] = seen["ms to the next command"] is None and b"yes_2" in terminal.output
        seen["the dropped line ran"] = b"not_2" in terminal.output
        seen["at the end"] = state(pid)
        return seen
    except Exception as error:  # One run that fails is written down like the others.
        seen["error"] = repr(error)
        return seen
    finally:
        terminal.close()


# A process for each run: pty.fork() and threads do not go together.
context = __import__("multiprocessing").get_context("fork" if sys.platform.startswith("linux") else "spawn")
if __name__ == "__main__":
    jobs = [(name, run) for run in range(1, RUNS + 1) for name in CONDITIONS]
    with concurrent.futures.ProcessPoolExecutor(4, mp_context=context) as pool:
        results = list(pool.map(measure, *zip(*jobs)))
    os.makedirs(OUT, exist_ok=True)
    label = os.path.basename(SHELL)
    with open(os.path.join(OUT, f"ctrl-c-{label}.json"), "w") as file:
        json.dump(results, file, indent=1)

    lines = [f"### {SHELL} on {sys.platform}, {RUNS} runs each", ""]
    heads = ["", "a new prompt", "the next command runs", "it runs after Enter", "the command after that runs", "alive at the end", "the dropped line ran", "errors"]
    lines += ["| " + " | ".join(heads) + " |", "|" + " --- |" * len(heads)]
    for name in CONDITIONS:
        rows = [each for each in results if each["condition"] == name]
        count = lambda is_so: f"{sum(1 for each in rows if is_so(each))}/{len(rows)}"
        lines.append("| " + " | ".join([
            name,
            count(lambda each: each.get("ms to a new prompt") is not None),
            count(lambda each: each.get("ms to the next command") is not None),
            count(lambda each: each.get("ran after Enter")),
            count(lambda each: each.get("ms to the command after that") is not None),
            count(lambda each: each.get("at the end", {}).get("alive")),
            count(lambda each: each.get("the dropped line ran")),
            count(lambda each: "error" in each),
        ]) + " |")
    for name in CONDITIONS:
        lines += ["", f"#### {name}"]
        kinds = {}
        for each in results:
            if each["condition"] == name:
                shown = {key: value for key, value in each.items() if key not in ("condition", "run") and not key.startswith("ms ")}
                kinds.setdefault(json.dumps(shown, indent=1), []).append(each["run"])
        for shown, runs in kinds.items():
            lines += [f"runs {runs}", "```", shown, "```"]
    text = "\n".join(lines) + "\n"
    with open(os.path.join(OUT, f"ctrl-c-{label}.md"), "w") as file:
        file.write(text)
    print(text)
    sys.exit(0 if any("error" not in each for each in results) else 1)
