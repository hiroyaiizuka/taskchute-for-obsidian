"""Names the functions a crashed Obsidian process stopped in.

symbols.py <dmesg.txt> <obsidian binary> <dir of the unzipped Electron symbols>
The kernel prints the file offset of the instruction; the symbol file lists
functions by address. The program headers connect the two.
"""
import glob, re, subprocess, sys

dmesg, binary, symbols = sys.argv[1:4]
offsets = []
for line in open(dmesg):
    m = re.search(r"obsidian\[\d+\].*?(trap \w+|segfault).* in obsidian\[([0-9a-f]+),", line)
    if m:
        offsets.append((m[1], int(m[2], 16)))
headers = subprocess.run(["readelf", "-lW", binary], capture_output=True, text=True).stdout
loads = [tuple(int(x, 16) for x in m.groups()) for m in re.finditer(r"LOAD\s+0x(\w+)\s+0x(\w+)\s+0x\w+\s+0x(\w+)", headers)]
wanted = {}
for kind, offset in offsets:
    for start, address, size in loads:
        if start <= offset < start + size:
            wanted.setdefault(offset - start + address, []).append(kind)
found = {a: "?" for a in wanted}
lines = {a: "" for a in wanted}
files = {}
for path in glob.glob(f"{symbols}/**/electron.sym", recursive=True):
    current = None
    for line in open(path, errors="replace"):
        if line.startswith("MODULE"):
            print(line.strip())
        elif line.startswith("FILE "):
            _, number, name = line.rstrip("\n").split(" ", 2)
            files[number] = name
        elif line.startswith("FUNC "):
            parts = line.rstrip("\n").split(" ")
            if parts[1] == "m":
                parts.pop(1)
            start, size = int(parts[1], 16), int(parts[2], 16)
            current = [a for a in wanted if start <= a < start + size]
            for a in current:
                found[a] = " ".join(parts[4:])
        elif current and re.match(r"[0-9a-f]+ [0-9a-f]+ \d+ \d+$", line):
            start, size, number, file = line.split()
            for a in current:
                if int(start, 16) <= a < int(start, 16) + int(size, 16):
                    lines[a] = f"{files.get(file, file)}:{number}"
for address, kinds in wanted.items():
    print(f"{len(kinds)}x {kinds[0]} at {address:x} {found[address]} {lines[address]}")
if not wanted:
    print("No crash in the kernel log")
