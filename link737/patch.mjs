// Turns the one read at the end of the first linked-task test into a measurement:
// what the first read saw, how long until both records were there, and what was there at the end.
import fs from "node:fs"

const file = "tests/e2e/specs/ai-pane/link-ai-and-human-task.spec.ts"
const line = "    expect((await completedTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())\n"
const source = fs.readFileSync(file, "utf8")
const at = source.indexOf(line)
if (at < 0) throw new Error("the line to replace is not there")
const measured = `    const wanted = [aiPath, humanPath].sort()
    const began = Date.now()
    const first = (await completedTaskPaths(vaultDir)).sort()
    let last = first
    while (JSON.stringify(last) !== JSON.stringify(wanted) && Date.now() - began < 15_000) {
      await page.waitForTimeout(10)
      last = (await completedTaskPaths(vaultDir)).sort()
    }
    const waited = Date.now() - began
    // Something that writes later could still take a record away.
    await page.waitForTimeout(2_000)
    const settled = (await completedTaskPaths(vaultDir)).sort()
    fs.appendFileSync(\`\${process.env.PROOF}/gap.jsonl\`, JSON.stringify({ part: process.env.PART, first, waited, last, settled }) + "\\n")
    expect(settled).toEqual(wanted)
`
fs.writeFileSync(file, `import fs from "node:fs"\n${source.slice(0, at)}${measured}${source.slice(at + line.length)}`)
