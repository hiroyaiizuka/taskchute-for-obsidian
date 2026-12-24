"""The test reads the record once, right after the timers are gone. Say what that read has, then wait for the whole record."""
import pathlib
import sys

spec = pathlib.Path(sys.argv[1])
text = spec.read_text(encoding="utf8")
once = "    expect((await completedTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())\n  })\n\n  test(\"starting the AI routine and closing"
assert text.count(once) == 1
_, rest = once.split("\n", 1)
new = (
    "    const first = await completedTaskPaths(vaultDir)\n"
    "    const from = Date.now()\n"
    "    await expect.poll(async () => (await completedTaskPaths(vaultDir)).sort(), { intervals: [5], timeout: 10_000 }).toEqual([aiPath, humanPath].sort())\n"
    "    const wait = Date.now() - from\n"
    "    await page.waitForTimeout(500)\n"
    "    const last = (await completedTaskPaths(vaultDir)).length\n"
    "    console.log(`LINK first=${first.length} wait=${wait} last=${last}`)\n"
)
spec.write_text(text.replace(once, new + rest), encoding="utf8")
