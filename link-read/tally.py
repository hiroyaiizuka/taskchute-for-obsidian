import pathlib
import re
import statistics
import sys

out, expected = pathlib.Path(sys.argv[1]), int(sys.argv[2]) * int(sys.argv[3])
bad = False
print("| version | rounds | read too early (the test fails) | wait then, median / longest ms | not whole after 10 s | twice |")
print("|---|---|---|---|---|---|")
for piece in ("base", "fix"):
    text = "".join(p.read_text(errors="replace") for p in sorted(out.glob(f"{piece}.*.log")))
    rows = [tuple(map(int, r)) for r in re.findall(r"LINK first=(\d+) wait=(\d+) last=(\d+)", text)]
    early = [wait for first, wait, _ in rows if first < 2]
    waits = f"{statistics.median(early):.0f} / {max(early)}" if early else "-"
    print(f"| {piece} | {len(rows)} | {len(early)} | {waits} | {expected - len(rows)} | {sum(last > 2 for _, _, last in rows)} |")
    bad |= len(rows) != expected or any(last != 2 for _, _, last in rows)
sys.exit(bad)
