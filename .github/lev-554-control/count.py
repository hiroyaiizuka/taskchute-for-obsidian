"""Counts the control runs and reads them by the rules agreed on before they ran.

  count.py <dir>

<dir> holds one folder per job: before-<job>-attempt-<n> (A) and unmarked-<job>-attempt-<n> (B).
These counts are never added to those of the measurement."""
import importlib.util, pathlib, re, sys

here = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("judge", here.parent / "lev-554-ci" / "judge.py")
judge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(judge)

FOLDER = re.compile(r"^(before|unmarked)-(\d+)-attempt-(\d+)$")
OLD = re.compile(r"^CHECK screen free (nowait|looprest) #(\d+) (RESULT|CRASH) ")
TRAP = re.compile(r"obsidian.*(?:trap|segfault)", re.I)
JOBS, PLANNED = 2, {"before": 80, "unmarked": 90}
UNCOUNTED_LIMIT = 0.05

READINGS = {
    "hidden": "B crashed: tell the coordinator at once, with a proposal for what to do next. Run nothing again.",
    "gone": "A crashed and B never: today's machines still crash with the earlier versions, not with 3.1.12 -> current. Do not fix.",
    "machines": "Neither crashed: the machines may have changed. Report as unconfirmed.",
}


def reading(a, b):
    return "hidden" if b else "gone" if a else "machines"


def counted(kind, log):
    """(crashed, fine) of one job."""
    if kind == "before":
        ends = {}
        for line in log.splitlines():
            found = OLD.match(line)
            if found:
                ends.setdefault(found[2], set()).add(found[3])
        crashed = sum("CRASH" in seen for seen in ends.values())
        return crashed, len(ends) - crashed
    ends = [judge.outcome(turn) for turn in judge.turns_of(log).values()]
    return ends.count(judge.CRASHED), ends.count(judge.FINE)


def main(root):
    totals, seen = {"before": [0, 0], "unmarked": [0, 0]}, set()
    for folder in sorted(pathlib.Path(root).iterdir()):
        found = FOLDER.match(folder.name)
        log = folder / "run.log"
        if not found or not log.exists():
            continue
        crashed, fine = counted(found[1], log.read_text(errors="replace"))
        if not crashed + fine:
            continue
        if (found[1], found[2]) in seen:
            raise SystemExit(f"{found[1]} {found[2]} ran more than once")
        seen.add((found[1], found[2]))
        dmesg = folder / "dmesg.txt"
        traps = len(TRAP.findall(dmesg.read_text(errors="replace"))) if dmesg.exists() else "?"
        print(f"{folder.name}: {crashed} of {crashed + fine} crashed, {traps} traces of a crash in the system's log")
        totals[found[1]][0] += crashed
        totals[found[1]][1] += crashed + fine
    short = False
    for kind, name in (("before", "A, the earlier tools"), ("unmarked", "B, without the marks")):
        planned = JOBS * PLANNED[kind]
        crashed, n = totals[kind]
        print(f"{name}: planned {planned}, counted {n}, crashed {crashed}")
        short |= planned - n > UNCOUNTED_LIMIT * planned
    result = reading(totals["before"][0], totals["unmarked"][0])
    if short and result != "hidden":
        print("NO READING: too many turns could not be counted")
        return None
    print(f"READING {result}: {READINGS[result]}")
    return result


if __name__ == "__main__":
    main(sys.argv[1])
