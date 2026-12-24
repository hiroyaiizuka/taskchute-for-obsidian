"""Counts and judges the runs of JUDGE.md, which says what counts as what.

  judge.py lost <run.log>    what went missing in one job, and TaskChute's settings; ends with 1 if anything is wrong
  judge.py table <dir>       the counts of the stage in plan.json, without a verdict
  judge.py judge <dir>       the counts and the verdict of the full measurement

<dir> holds one folder per job, as the workflow names its artifacts:
update-crash-<linux|macos>-<job>-attempt-<n>/{run.log,host.txt}
"""
import base64, collections, json, math, pathlib, re, sys

VERSIONS = ("current", "closed")
LINE = re.compile(r"^CHECK (\d+) (current|closed|forced) ([A-Z-]+) (\{.*\})$")
FOLDER = re.compile(r"^update-crash-(linux|macos)-(\d+)-attempt-(\d+)$")
FEW = 3
UNCOUNTED_LIMIT = 0.05
IGNORED = {"updatedAt", "lastUpdated"}
CRASHED, FINE = "crashed", "fine"
DATA = ".obsidian/plugins/taskchute-plus/data.json"


# ---- what went missing ----

def missing(before, after, where):
    """What `before` holds and `after` does not. Anything added is fine."""
    if isinstance(before, dict):
        if not isinstance(after, dict):
            return [where]
        found = []
        for key, value in before.items():
            if key in IGNORED or value in (None, "", [], {}):
                continue
            found += missing(value, after[key], f"{where}.{key}") if key in after else [f"{where}.{key}"]
        return found
    if isinstance(before, list):
        if not isinstance(after, list):
            return [where]
        left, found = list(after), []
        for item in before:
            match = next((i for i, other in enumerate(left) if not missing(item, other, "")), None)
            if match is None:
                found.append(f"{where}[{json.dumps(item, ensure_ascii=False)[:160]}]")
            else:
                left.pop(match)
        return found
    return [] if before == after and type(before) is type(after) else [f"{where} ({before!r} -> {after!r})"[:240]]


def missing_in_file(name, before, after):
    if "bad" in after:
        return [f"{name}: {after['bad']}"]
    old, new = before["ok"], after["ok"]
    if name.endswith("-tasks.json"):
        old, new = ({"taskExecutions": held.get("taskExecutions")} if isinstance(held, dict) else held for held in (old, new))
    if name.endswith("-state.json"):
        old, new = ({"days": held.get("days")} if isinstance(held, dict) else held for held in (old, new))
    if name.endswith(".md"):
        gone = collections.Counter(old.splitlines()) - collections.Counter(new.splitlines())
        return [f"{name}: line {line!r}" for line in gone if line.strip()]
    return missing(old, new, name)


def losses(turn):
    """What a pressed turn lost, or None where it could not be compared."""
    before, after = turn.get("BEFORE"), turn.get("AFTER")
    if not before or not after:
        return None
    lost = [] if after["opens"] else [f"Obsidian did not open again: {after['why']}"]
    if after["opens"]:
        lost += [f"plugin off: {name}" for name in before["loaded"] if name not in after["loaded"]]
    for name, held in before["files"].items():
        lost += missing_in_file(name, held, after["files"][name])
    return lost


# ---- TaskChute's settings ----

def settings_of(turn):
    """How data.json could not be read, and which settings of the seed it no longer holds.

    After a crash it is looked at twice: opening Obsidian again may write a cut file anew."""
    looks = [(when, turn[kind][files][DATA])
             for kind, files, when in (("CRASH", "disk", "before Obsidian was opened again"), ("AFTER", "files", "at the end")) if kind in turn]
    unreadable = [f"{when}: {held['bad']}, content {base64.b64decode(held.get('raw', ''))!r}" for when, held in looks if "bad" in held]
    changed = []
    for when, held in looks:
        if "bad" in held:
            continue
        now = held["ok"] if isinstance(held["ok"], dict) else {}
        for key, seed in turn["SEED"].items():
            text = lambda value: json.dumps(value, ensure_ascii=False)
            default = text(seed["default"]) if "default" in seed else "not set"
            if key not in now:
                changed.append(f"{when}: {key}: {text(seed['value'])} -> gone (default: {default})")
            elif text(now[key]) != text(seed["value"]):
                changed.append(f"{when}: {key}: {text(seed['value'])} -> {text(now[key])} " + ("(BACK TO THE DEFAULT)" if text(now[key]) == default else f"(default: {default})"))
    return unreadable, changed


def settings_report(named):
    """Prints both numbers for the pressed turns, given as (name, turn), and says whether both are 0."""
    found = [(name, *settings_of(turn)) for name, turn in named]
    for title, at in (("UNREADABLE", 1), ("CHANGED", 2)):
        for one in found:
            if one[at]:
                print(f"  SETTINGS {title} {one[0]}: {'; '.join(one[at])}")
    unreadable, changed = (sum(bool(one[at]) for one in found) for at in (1, 2))
    print(f"TaskChute's data.json: unreadable in {unreadable} turns, readable with a seeded setting changed or gone in {changed} turns, "
          f"of {len(found)} turns, {sum('AFTER' not in turn for _, turn in named)} of them not looked at in the end")
    if unreadable or changed:
        print("SETTINGS DAMAGED. Tell the coordinator at once, whatever the counts say.")
    return not unreadable and not changed


# ---- the turns ----

def turns_of(log):
    turns = collections.OrderedDict()
    for line in log.splitlines():
        found = LINE.match(line)
        if found:
            number, version, kind, body = found.groups()
            turns.setdefault(int(number), {"version": version})[kind] = json.loads(body)
    return turns


def outcome(turn):
    """`crashed`, `fine`, or why the turn cannot be counted."""
    if "CLICK" not in turn:
        return "Update not pressed"
    if "CRASH" in turn:
        return CRASHED
    if "RESULT" not in turn:
        return "ended without an answer or a crash"
    result = turn["RESULT"]
    if not result["installed"]:
        return "new files never arrived"
    marks = [mark[1] for mark in result["marks"]]
    return FINE if "unload" in marks and not result["oldWindow"] else "no reload"


def wrong_build(turn):
    """Whether the version under test did not do what sets it apart. Unknown for a crash: nobody can ask that window.

    That is to close the settings screen before the reload is asked for. After that, Obsidian closes it by itself."""
    marks = [mark[1] for mark in turn["RESULT"]["marks"]]
    until = marks[: marks.index("app:reload" if "app:reload" in marks else "unload")]
    return ("setting.close" in until) != (turn["version"] == "closed")


def fisher(x1, n1, x2, n2):
    """One-sided: the chance of x1 or fewer in the first of two groups, if both crash alike."""
    total = math.comb(n1 + n2, x1 + x2)
    return sum(math.comb(n1, k) * math.comb(n2, x1 + x2 - k) for k in range(0, x1 + 1)) / total


def line_of(current, n_current, closed, n_closed):
    """The line of the table that applies, from the top down."""
    if current <= FEW:
        return 1
    if closed * 2 <= current and fisher(closed, n_closed, current, n_current) < 0.05:
        return 2
    return 3


LINES = {
    1: "current crashed 3 times or fewer -> do not fix",
    2: "closed crashed half as often or less, p < 0.05 -> draft the fix",
    3: "neither -> do not fix",
}


def jobs_of(root, plan):
    """Per planned job its turns and its machine. A job of which nothing ran may have been run again."""
    folders = collections.defaultdict(list)
    for folder in sorted(pathlib.Path(root).iterdir()):
        found = FOLDER.match(folder.name)
        if found:
            log, host = folder / "run.log", folder / "host.txt"
            turns = turns_of(log.read_text(errors="replace")) if log.exists() else {}
            folders[(found[1], int(found[2]))].append((turns, host.read_text().strip() if host.exists() else "?"))
    jobs, unrun = {}, []
    for os in ("linux", "macos"):
        for number in range(1, plan[os]["jobs"] + 1):
            ran = [(turns, host) for turns, host in folders[(os, number)] if any("CLICK" in turn for turn in turns.values())]
            if len(ran) > 1:
                raise SystemExit(f"{os} {number} ran more than once. Only a job in which no turn ran may be run again.")
            if ran:
                jobs[(os, number)] = ran[0]
            else:
                unrun.append(f"{os} {number}")
    return jobs, unrun


def report(root, plan, judged):
    jobs, unrun = jobs_of(root, plan)
    print("Jobs in which no turn ran:", ", ".join(unrun) or "none")
    if judged and any(name.startswith("linux") for name in unrun):
        print("Run these again, with the same number of turns, before reading on.")
        return None
    verdict = None
    for os in ("linux", "macos"):
        mine = {number: job for (system, number), job in jobs.items() if system == os}
        if not mine:
            continue
        print(f"\n== {os}")
        counts = {}
        for version in VERSIONS:
            planned = plan[os]["turns"][version]
            all_turns, uncounted, wrong, unchecked, lost, pressed = [], collections.Counter(), 0, 0, [], []
            for number, (turns, host) in mine.items():
                chosen = [(n, turn) for n, turn in turns.items() if turn["version"] == version]
                ends = [outcome(turn) for _, turn in chosen]
                uncounted["never began"] += planned - len(chosen)
                uncounted.update(end for end in ends if end not in (CRASHED, FINE))
                all_turns += ends
                counted = sum(end in (CRASHED, FINE) for end in ends)
                print(f"  {version} job {number} [{host}]: {ends.count(CRASHED)} of {counted} crashed")
                for (n, turn), end in zip(chosen, ends):
                    wrong += end == FINE and wrong_build(turn)
                    gone = losses(turn) if "CLICK" in turn else []
                    unchecked += gone is None
                    if "CLICK" in turn:
                        pressed.append((f"{os} job {number} turn {n}", turn))
                    if gone:
                        lost.append(f"{os} job {number} turn {n}: {'; '.join(gone)}")
            total = planned * plan[os]["jobs"]
            crashed, fine = all_turns.count(CRASHED), all_turns.count(FINE)
            uncounted["job did not run"] += planned * (plan[os]["jobs"] - len(mine))
            uncounted = +uncounted
            counts[version] = (crashed, crashed + fine, total - crashed - fine, wrong, lost, unchecked, total)
            rate = f" ({100 * crashed / (crashed + fine):.1f}%)" if crashed + fine else ""
            print(f"{version}: planned {total}, counted {crashed + fine}, crashed {crashed}{rate}, could not be counted {total - crashed - fine} {dict(uncounted) or ''}, lost something {len(lost)}, not compared {unchecked}")
            for item in lost:
                print(f"  LOST {item}")
            settings_report(pressed)
            if wrong:
                print(f"  WRONG BUILD in {wrong} turns")
        (x0, n0, u0, w0, lost0, _, total0), (x1, n1, u1, w1, lost1, _, total1) = counts["current"], counts["closed"]
        if n0 and n1:
            print(f"Fisher, one-sided, closed crashes less: p = {fisher(x1, n1, x0, n0):.4f}")
        if judged and os == "linux":
            if lost0 or lost1:
                print("SOMETHING WENT MISSING. Tell the coordinator at once, whatever the counts say.")
            if w0 or w1:
                print("NO VERDICT: a build did not do what sets it apart")
            elif u0 > UNCOUNTED_LIMIT * total0 or u1 > UNCOUNTED_LIMIT * total1:
                print("NO VERDICT: too many turns could not be counted")
            else:
                verdict = line_of(x0, n0, x1, n1)
                print(f"VERDICT line {verdict}: {LINES[verdict]}")
                print(f"  every uncounted turn against closed: line {line_of(x0, n0 + u0, x1 + u1, n1 + u1)}")
                print(f"  every uncounted turn against current: line {line_of(x0 + u0, n0 + u0, x1, n1 + u1)}")
    return verdict


def main(mode, where):
    if mode == "lost":
        turns = {n: turn for n, turn in turns_of(pathlib.Path(where).read_text(errors="replace")).items() if "CLICK" in turn}
        found = {n: losses(turn) for n, turn in turns.items()}
        for n, gone in found.items():
            if gone:
                print(f"LOST turn {n} {turns[n]['version']}: {'; '.join(gone)}")
        print(f"compared {sum(gone is not None for gone in found.values())}, not compared {sum(gone is None for gone in found.values())}")
        whole = settings_report([(f"turn {n} {turn['version']}", turn) for n, turn in turns.items()])
        return int(any(found.values()) or not whole)
    plan = json.loads((pathlib.Path(__file__).parent / "plan.json").read_text())
    if mode == "judge" and plan["stage"] != "full":
        raise SystemExit("Only the full measurement is judged")
    report(where, plan["stages"][plan["stage"]], mode == "judge")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
