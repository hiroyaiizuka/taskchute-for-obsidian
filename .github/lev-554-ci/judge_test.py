"""Checks judge.py on made-up runs: every line of the table, what counts as lost, and what does not.

python3 -I judge_test.py"""
import base64, contextlib, copy, importlib.util, io, json, pathlib, tempfile

here = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location("judge", here / "judge.py")
judge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(judge)
PLAN = json.loads((here / "plan.json").read_text())["stages"]["full"]

LOG, STATE, TIMER = "TaskChute/Logs/2026-12-tasks.json", "TaskChute/Logs/2026-12-state.json", "TaskChute/Logs/running-task.json"
DATA, LIST, NOTE = ".obsidian/plugins/taskchute-plus/data.json", ".obsidian/community-plugins.json", "TaskChute/Tasks/Write report.md"
FILES = {
    LIST: {"ok": ["check-a", "taskchute-plus", "check-b"]},
    DATA: {"ok": {"aiTaskEnabled": True, "defaultReminderMinutes": 7, "goalTitlePrefix": "目標 - ", "aiTaskClaudePath": "/x/claude", "googleCalendar": {"enabled": False}}},
    LOG: {"ok": {"taskExecutions": {"2026-12-24": [{"instanceId": "done", "stopTime": "00:03:00"}]}, "dailySummary": {}, "meta": {"revision": 0}}},
    STATE: {"ok": {"days": {"2026-12-24": {"orders": {}, "comments": [{"id": "c-1", "text": "A quiet day", "updatedAt": 1}]}}, "metadata": {"lastUpdated": "a"}}},
    TIMER: {"ok": [{"instanceId": "running", "startTime": "x"}]},
    NOTE: {"ok": "---\ntags:\n  - task\n---\n\nOutline first.\n"},
}
SEED = {
    "aiTaskEnabled": {"value": True, "default": False}, "defaultReminderMinutes": {"value": 7, "default": 5},
    "goalTitlePrefix": {"value": "目標 - ", "default": "Goal - "}, "aiTaskClaudePath": {"value": "/x/claude"},
}
LOADED = ["check-a", "check-b", "taskchute-plus"]


def turn(version, end="fine", files=None, loaded=None, disk=None):
    after = {"opens": True, "loaded": loaded or LOADED, "files": files or FILES}
    lines = [("START", {}), ("SEED", SEED), ("BEFORE", {"loaded": LOADED, "files": FILES}), ("CLICK", {})]
    closes = [[2, "setting.close"]] if version == "closed" else []
    if end == "not pressed":
        return [("START", {}), ("FAILED", {"why": "x"})]
    crash = ("CRASH", {"installed": True, "disk": disk or FILES})
    if end == "crashed":
        return lines + [crash, ("AFTER", after)]
    if end == "not opened":
        return lines + [crash, ("AFTER", {"opens": False, "why": "timeout", "files": FILES})]
    # Obsidian closes the settings screen by itself once the reload is asked for, in both versions.
    marks = [[0, "prepared"], [1, "onload"], *closes, *([] if end == "no reload" else [[3, "app:reload"], [4, "setting.close", "at x"], [5, "unload"]])]
    return lines + [("RESULT", {"installed": True, "oldWindow": end == "no reload", "marks": marks}), ("AFTER", after)]


def run(current, closed, extra=None, unrun=()):
    """The verdict and the text for that many crashes, spread over the jobs. `extra` replaces turns: (version, nth) -> turn."""
    seen = {"current": 0, "closed": 0}
    crashes = {"current": current, "closed": closed}
    with tempfile.TemporaryDirectory() as root, contextlib.redirect_stdout(io.StringIO()) as out:
        for os in ("linux", "macos"):
            for job in range(1, PLAN[os]["jobs"] + 1):
                folder = pathlib.Path(root) / f"update-crash-{os}-{job}-attempt-1"
                folder.mkdir()
                if (os, job) in unrun:
                    continue
                text, n = [], 0
                for _ in range(PLAN[os]["turns"]["current"]):
                    for version in judge.VERSIONS:
                        n += 1
                        nth = seen[version] if os == "linux" else None
                        # Every seventh turn, so that the crashes fall in several jobs.
                        lines = (extra or {}).get((version, nth)) or turn(version, "crashed" if nth is not None and nth % 7 == 0 and nth // 7 < crashes[version] else "fine")
                        if os == "linux":
                            seen[version] += 1
                        text += [f"CHECK {n} {version} {kind} {json.dumps(body)}" for kind, body in lines]
                (folder / "run.log").write_text("\n".join(["  ok 1 noise", *text]))
                (folder / "host.txt").write_text("CPU")
        verdict = judge.report(root, PLAN, True)
    return verdict, out.getvalue()


def changed(name, change):
    files = copy.deepcopy(FILES)
    change(files[name])
    return files


# Fisher's tea: 3 of 4 right against 1 of 4 is 0.242857.
assert round(judge.fisher(1, 4, 3, 4), 6) == 0.242857

# The three lines, and their edges.
for current, closed, line in [(3, 0, 1), (0, 0, 1), (15, 3, 2), (15, 14, 3), (4, 0, 3), (5, 0, 2), (10, 5, 3), (24, 12, 2), (24, 13, 3), (4, 20, 3)]:
    verdict, text = run(current, closed)
    assert verdict == line, (current, closed, verdict, text)
    assert f"current: planned 360, counted 360, crashed {current} " in text and f"closed: planned 360, counted 360, crashed {closed} " in text, text
    assert "LOST" not in text and "MISSING" not in text and "SETTINGS" not in text
    assert text.count("unreadable in 0 turns, readable with a seeded setting changed or gone in 0 turns, of") == 4, text

# Something lost is told whatever the counts say, after a crash and without one.
gone = changed(TIMER, lambda held: held.update(ok=[]))
for end in ("fine", "crashed"):
    verdict, text = run(0, 0, {("current", 100): turn("current", end, gone)})
    assert "SOMETHING WENT MISSING" in text and "LOST linux job 3" in text and "running" in text, text
assert "did not open again" in run(0, 0, {("closed", 5): turn("closed", "not opened")})[1]
assert "plugin off: check-b" in run(0, 0, {("closed", 5): turn("closed", loaded=["check-a", "taskchute-plus"])})[1]



def ended(lines):
    """What the last step of a job says and ends with, for one turn."""
    with tempfile.TemporaryDirectory() as root, contextlib.redirect_stdout(io.StringIO()) as out:
        log = pathlib.Path(root) / "run.log"
        log.write_text("\n".join(f"CHECK 1 current {kind} {json.dumps(body)}" for kind, body in lines))
        code = judge.main("lost", str(log))
    return code, out.getvalue()


# TaskChute's settings: two numbers of their own, in the report and at the end of a job.
code, text = ended(turn("current", "crashed"))
assert code == 0 and "unreadable in 0 turns" in text and "gone in 0 turns" in text and "SETTINGS" not in text, text
# Cut by the crash, and whole again by the end: only the look before Obsidian was opened again shows it, with all it held.
cut = '{"aiTaskEnabled":true,"goalTitlePrefix":"目'.encode()[:-1]
unreadable = turn("current", "crashed", disk={**FILES, DATA: {"bad": f"not JSON, {len(cut)} bytes", "raw": base64.b64encode(cut).decode()}})
code, text = ended(unreadable)
assert code == 1 and "unreadable in 1 turns" in text and "gone in 0 turns" in text and repr(cut) in text and "LOST" not in text, text
verdict, text = run(0, 0, {("current", 100): unreadable})
assert "SETTINGS UNREADABLE linux job 3" in text and "unreadable in 1 turns" in text and "SETTINGS DAMAGED" in text, text
code, text = ended(turn("current", files={**FILES, DATA: {"bad": "ENOENT"}}))
assert code == 1 and "unreadable in 1 turns" in text and "ENOENT" in text, text
# Whole, with the values of the seed gone: back to the default, to something else, or left out.
reset = turn("closed", files=changed(DATA, lambda held: (held["ok"].update(defaultReminderMinutes=5, aiTaskEnabled=1), held["ok"].pop("aiTaskClaudePath"))))
code, text = ended(reset)
assert code == 1 and "unreadable in 0 turns" in text and "gone in 1 turns" in text, text
assert "defaultReminderMinutes: 7 -> 5 (BACK TO THE DEFAULT)" in text and "aiTaskEnabled: true -> 1 (default: false)" in text, text
assert 'aiTaskClaudePath: "/x/claude" -> gone (default: not set)' in text and "goalTitlePrefix" not in text.split("SETTINGS CHANGED")[1], text
verdict, text = run(0, 0, {("closed", 100): reset})
assert "SETTINGS CHANGED linux job 3" in text and "gone in 1 turns" in text and "SETTINGS DAMAGED" in text, text
# Changed only before Obsidian was opened again: the list of what went missing says nothing, so this must.
code, text = ended(turn("current", "crashed", disk=changed(DATA, lambda held: held["ok"].update(goalTitlePrefix="Goal - "))))
assert code == 1 and "gone in 1 turns" in text and "LOST" not in text, text
code, text = ended(turn("current", files={**FILES, DATA: {"ok": None}}))
assert code == 1 and "unreadable in 0 turns" in text and "gone in 1 turns" in text, text

# Turns that cannot be counted are shown, and too many of them leave no verdict.
verdict, text = run(15, 3, {("current", 100 + n): turn("current", end) for n, end in enumerate(["not pressed", "no reload"])})
assert verdict == 2 and "counted 358" in text and "'Update not pressed': 1, 'no reload': 1" in text, text
assert run(15, 3, {("current", 200 + n): turn("current", "not pressed") for n in range(18)})[0] == 2
verdict, text = run(15, 3, {("current", 200 + n): turn("current", "not pressed") for n in range(19)})
assert verdict is None and "too many turns" in text
verdict, text = run(15, 3, unrun={("linux", 2)})
assert verdict is None and "linux 2" in text and "current" not in text, text
# A `closed` that never closed the settings screen is not the version under test.
verdict, text = run(15, 3, {("closed", 9): turn("current")})
assert verdict is None and "WRONG BUILD in 1 turns" in text, text
# Nor is a `current` that closed it before it asked for the reload.
early = turn("closed")
verdict, text = run(15, 3, {("current", 9): early})
assert verdict is None and "WRONG BUILD in 1 turns" in text, text


def lost(name, change):
    return judge.losses({"BEFORE": {"loaded": LOADED, "files": FILES}, "AFTER": {"opens": True, "loaded": LOADED, "files": changed(name, change)}})


# Lost: a file cut or gone, an entry, a changed setting, a line of a note.
assert lost(LIST, lambda held: (held.clear(), held.update(bad="ENOENT")))
assert lost(LIST, lambda held: held.update(ok=[]))
assert lost(LOG, lambda held: held["ok"]["taskExecutions"].clear())
assert lost(LOG, lambda held: held["ok"]["taskExecutions"]["2026-12-24"][0].pop("stopTime"))
assert lost(STATE, lambda held: held["ok"]["days"]["2026-12-24"]["comments"].clear())
assert lost(DATA, lambda held: held["ok"].update(defaultReminderMinutes=5))
assert lost(DATA, lambda held: held["ok"].pop("googleCalendar"))
assert lost(NOTE, lambda held: held.update(ok=held["ok"].replace("Outline first.", "")))
twice = [{"instanceId": "same"}, {"instanceId": "same"}]
assert judge.missing(twice, twice[:1], "") and not judge.missing(twice, twice, "")
# Not lost: what an update adds or counts again, another order, a newer time stamp.
assert not lost(LIST, lambda held: held["ok"].reverse())
assert not lost(DATA, lambda held: held["ok"].update(estimateEnabled=False))
assert not lost(LOG, lambda held: held["ok"].update(dailySummary={"2026-12-24": {}}, meta={"revision": 1}))
assert not lost(STATE, lambda held: (held["ok"]["days"]["2026-12-24"]["comments"][0].update(updatedAt=2), held["ok"]["metadata"].clear()))
assert not lost(NOTE, lambda held: held.update(ok=held["ok"].replace("tags:", "taskId: x\ntags:")))

print("judge.py: every check passed")
