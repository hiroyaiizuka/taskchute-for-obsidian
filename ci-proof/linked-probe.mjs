// Lives on ci/keep-comments-while-saving only. Writes a copy of the linked-task spec that notes what happened.
import fs from "node:fs"

const dir = "tests/e2e/specs/ai-pane"
let text = fs.readFileSync(`${dir}/link-ai-and-human-task.spec.ts`, "utf8")
const swap = (from, to) => {
  if (!text.includes(from)) throw new Error(`not in the spec: ${from}`)
  text = text.replace(from, () => to)
}
swap(
  "    await human.locator(\".play-stop-button\").click()\n",
  `    await page.evaluate(() => {
      const w = window as any
      const store = w.app.workspace.getLeavesOfType("taskchute-view")[0].view.dayStateManager
      w.probe = { reads: 0, overlaps: 0 }
      const ensure = store.ensure.bind(store)
      store.ensure = (key?: string, ...rest: unknown[]) => {
        const day = key ?? store.options.getCurrentDateString()
        if (!store.cache.has(day)) {
          w.probe.reads++
          if (store.monthOperationQueues.has(day.slice(0, 7))) w.probe.overlaps++
        }
        return ensure(key, ...rest)
      }
    })
    await human.locator(".play-stop-button").click()
`,
)
swap(
  "    expect((await completedTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())\n",
  `    const atOnce = (await completedTaskPaths(vaultDir)).length
    await expect.poll(async () => (await completedTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())
    const probe = await page.evaluate(() => (window as any).probe)
    fs.appendFileSync(\`\${process.env.PROOF}/linked.txt\`, \`\${process.env.SIDE} in the log at once: \${atOnce} of 2, both in the end; reads: \${probe.reads}, during a save: \${probe.overlaps}\\n\`)
`,
)
fs.writeFileSync(`${dir}/linked-probe.spec.ts`, `import fs from "node:fs"\n${text}`)
