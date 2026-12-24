"""patch.py <spec>: after ■, the first test watches both files as fast as it can and says when each was right."""
import sys

p = sys.argv[1]
s = open(p, encoding='utf-8').read()
click = '    await human.locator(".play-stop-button").click()\n'
watch = '''    const since = Date.now()
    let gone: number | undefined
    let whole: number | undefined
    while ((gone === undefined || whole === undefined) && Date.now() - since < 15_000) {
      if (gone === undefined && (await readRunningTaskPaths(vaultDir)).length === 0) gone = Date.now() - since
      if (whole === undefined && (await completedTaskPaths(vaultDir)).length === 2) whole = Date.now() - since
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    await page.waitForTimeout(1500)
    const later = (await completedTaskPaths(vaultDir)).length
    console.log(`RECORD ${JSON.stringify({ gone, whole, later })}`)
'''
first = s.index(click, s.index('starting and stopping the human task drives the AI routine'))
second = s.index(click, first + len(click)) + len(click)
assert second < s.index('starting the AI routine and closing its run'), 'the second click is not in the first test'
open(p, 'w', encoding='utf-8').write(s[:second] + watch + s[second:])
