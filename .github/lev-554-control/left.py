"""What the turns of A left behind, read once all of them have ended: left.py <folder of the turns>

The earlier tools are not changed and nothing looks on during an update. So a turn that crashed is
only seen as it was after Obsidian had been opened again, and what those tools never put into the
vault cannot be counted: tasks, records, comments, a running task. Ends with 1 if anything is wrong."""
import base64, importlib.util, json, pathlib, sys

here = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("judge", here.parent / "lev-554-ci" / "judge.py")
judge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(judge)

# What screen.spec.ts and updatelib.ts save before the update; none of it is a default.
CLIS = {"aiTaskClaudePath": "claude", "aiTaskAntigravityPath": "agy", "aiTaskCodexPath": "codex", "aiTaskCursorPath": "cursor-agent"}
CONFIG = {
    ".obsidian/community-plugins.json": ["check-a", "taskchute-plus", "check-b"],
    ".obsidian/core-plugins.json": {"graph": False, "word-count": False, "file-explorer": True},
    ".obsidian/app.json": {"alwaysUpdateLinks": True, "tabSize": 3},
    ".obsidian/appearance.json": {"baseFontSize": 18, "accentColor": "#336699"},
    ".obsidian/plugins/check-a/manifest.json": {"id": "check-a", "version": "1.0.0"},
    ".obsidian/plugins/check-b/manifest.json": {"id": "check-b", "version": "1.0.0"},
}
FILES = [".obsidian/plugins/check-a/main.js", ".obsidian/plugins/check-b/main.js", "Welcome.md"]


def held(file):
    try:
        raw = file.read_bytes()
    except OSError as error:
        return {"bad": type(error).__name__}
    try:
        return {"ok": json.loads(raw)}
    except ValueError:
        return {"bad": f"not JSON, {len(raw)} bytes", "raw": base64.b64encode(raw).decode()}


def look(vault):
    """(unreadable, changed, lost) of one turn."""
    data = held(vault / judge.DATA)
    unreadable, changed = [], []
    if "bad" in data:
        unreadable = [f"{data['bad']}, content {base64.b64decode(data.get('raw', ''))!r}"]
    else:
        now = data["ok"] if isinstance(data["ok"], dict) else {}
        shown = lambda key: json.dumps(now[key]) if key in now else "gone"
        if now.get("aiTaskEnabled") is not True:
            changed.append(f"aiTaskEnabled: true -> {shown('aiTaskEnabled')} (default: false)")
        for key, name in CLIS.items():
            if not str(now.get(key, "")).endswith(f"/.local/bin/{name}"):
                changed.append(f"{key}: .../{name} -> {shown(key)} (default: not set)")
    lost = [item for name, before in CONFIG.items() for item in judge.missing_in_file(name, {"ok": before}, held(vault / name))]
    lost += [f"{name}: gone or empty" for name in FILES if not (vault / name).is_file() or not (vault / name).stat().st_size]
    return unreadable, changed, lost


def main(root):
    vaults = sorted(pathlib.Path(root).glob("*/run/vault"))
    counts = [0, 0, 0]
    for vault in vaults:
        for at, (title, found) in enumerate(zip(("SETTINGS UNREADABLE", "SETTINGS CHANGED", "LOST"), look(vault))):
            if found:
                counts[at] += 1
                print(f"{title} {vault.parent.parent.name}: {'; '.join(found)}")
    print(f"looked at {len(vaults)} turns after they ended: data.json unreadable in {counts[0]}, settings changed or gone in {counts[1]}, something lost in {counts[2]}")
    print("cannot be counted here: tasks, records, comments, a running task, and data.json between a crash and the next start")
    return int(any(counts))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
