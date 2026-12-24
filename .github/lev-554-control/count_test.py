"""Checks count.py and left.py on made-up runs.

python3 -I count_test.py"""
import contextlib, importlib.util, io, json, pathlib, tempfile

here = pathlib.Path(__file__).resolve().parent


def load(name):
    spec = importlib.util.spec_from_file_location(name, here / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


count, left = load("count"), load("left")


def run(a, b, skip_a=0, skip_b=0):
    with tempfile.TemporaryDirectory() as root, contextlib.redirect_stdout(io.StringIO()) as out:
        for kind, crashes, skipped in (("before", a, skip_a), ("unmarked", b, skip_b)):
            nth = 0
            for job in (1, 2):
                folder = pathlib.Path(root) / f"{kind}-{job}-attempt-1"
                folder.mkdir()
                lines = []
                for turn in range(1, count.PLANNED[kind] + 1):
                    nth += 1
                    crashed, skip = nth <= crashes, nth > count.JOBS * count.PLANNED[kind] - skipped
                    if kind == "before":
                        lines.append(f"CHECK screen free nowait #{turn} BEFORE {{}}")
                        if not skip:
                            lines.append(f"CHECK screen free nowait #{turn} {'CRASH' if crashed else 'RESULT'} {{}}")
                    elif not skip:
                        lines.append(f"CHECK {turn} current CLICK {{}}")
                        body = {} if crashed else {"installed": True, "oldWindow": False, "marks": [[0, "prepared", None], [1, "unload", None]]}
                        lines.append(f"CHECK {turn} current {'CRASH' if crashed else 'RESULT'} {json.dumps(body)}")
                (folder / "run.log").write_text("\n".join(lines))
        result = count.main(root)
    return result, out.getvalue()


for a, b, wanted in [(10, 3, "hidden"), (0, 1, "hidden"), (10, 0, "gone"), (1, 0, "gone"), (0, 0, "machines")]:
    result, text = run(a, b)
    assert result == wanted, (a, b, result, text)
    assert f"planned 160, counted 160, crashed {a}\n" in text and f"planned 180, counted 180, crashed {b}\n" in text, text
assert run(10, 0, skip_a=8)[0] == "gone" and run(10, 0, skip_a=9)[0] is None
assert run(10, 0, skip_b=9)[0] == "gone" and run(10, 0, skip_b=10)[0] is None
assert run(0, 1, skip_b=50)[0] == "hidden"


def after(damage=None):
    """left.py on two turns, the second of them damaged."""
    with tempfile.TemporaryDirectory() as root, contextlib.redirect_stdout(io.StringIO()) as out:
        for turn in ("one", "two"):
            vault = pathlib.Path(root) / turn / "run" / "vault"
            data = {"aiTaskEnabled": True, "other": 1, **{key: f"/tmp/h/.local/bin/{name}" for key, name in left.CLIS.items()}}
            for name, held in {**left.CONFIG, left.judge.DATA: data}.items():
                (vault / name).parent.mkdir(parents=True, exist_ok=True)
                (vault / name).write_text(json.dumps(held))
            for name in left.FILES:
                (vault / name).write_text("x")
        if damage:
            damage(vault)
        code = left.main(root)
    return code, out.getvalue()


def put(name, text):
    return lambda vault: (vault / name).write_text(text)


code, text = after()
assert code == 0 and "looked at 2 turns after they ended: data.json unreadable in 0, settings changed or gone in 0, something lost in 0" in text, text
code, text = after(put(left.judge.DATA, '{"aiTa'))
assert code == 1 and "unreadable in 1, settings changed or gone in 0, something lost in 0" in text and '{"aiTa' in text, text
code, text = after(lambda vault: (vault / left.judge.DATA).unlink())
assert code == 1 and "unreadable in 1," in text, text
code, text = after(put(left.judge.DATA, '{"aiTaskEnabled": false}'))
assert code == 1 and "changed or gone in 1," in text and "aiTaskEnabled: true -> false (default: false)" in text and "aiTaskCodexPath" in text, text
for damage in (put(".obsidian/community-plugins.json", "[]"), put(".obsidian/app.json", ""), put("Welcome.md", ""), lambda vault: (vault / left.FILES[0]).unlink()):
    code, text = after(damage)
    assert code == 1 and "unreadable in 0, settings changed or gone in 0, something lost in 1" in text, text
print("count.py and left.py: every check passed")
