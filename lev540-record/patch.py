"""patch.py <spec>: the first test reads the record of what was completed once, then waits for it, and says how long that took."""
import sys

p = sys.argv[1]
s = open(p, encoding='utf-8').read()
old = '    expect((await completedTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())\n'
new = '''    const since = Date.now()
    const atOnce = (await completedTaskPaths(vaultDir)).length
    await expect
      .poll(async () => (await completedTaskPaths(vaultDir)).sort(), { intervals: [10], timeout: 20_000 })
      .toEqual([aiPath, humanPath].sort())
    const ms = Date.now() - since
    await page.waitForTimeout(1500)
    const later = (await completedTaskPaths(vaultDir)).length
    console.log(`RECORD ${JSON.stringify({ atOnce, ms, later })}`)
'''
i = s.index(old, s.index('starting and stopping the human task drives the AI routine'))
open(p, 'w', encoding='utf-8').write(s[:i] + new + s[i + len(old):])
