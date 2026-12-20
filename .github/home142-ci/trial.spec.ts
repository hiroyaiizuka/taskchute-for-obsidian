
// run.sh prepends the shared setup from record-ai-sessions-as-tasks.spec.ts.
if (process.platform !== "linux" || process.env.GITHUB_ACTIONS !== "true") throw new Error("Actions Linux only")
const room = "TaskChute/AI/Projects/Site"
const rules = room + "/AGENTS.md"
const initial = '---\nstatus: in-progress\ngoal: "[[Launch the course]]"\nai_instructions: "[[' + room + '/AGENTS]]"\n---\n\nOriginal body\n'
const instructions = "---\ntype: project-instructions\n---\n\nOriginal rules\n"
const target = { kind: "project", name: PROJECT }
const plan = (names: string[], update?: object) => JSON.stringify({ version: 1, target, tasks: names.map(name => ({ name })), update })
const update = { content: "Proposed body", instructions: "Proposed rules" }
const seedVault = {
  [GOAL_PATH]: "---\nstatus: in-progress\n---\n\n## Success line\n\n30 sign-ups\n",
  [PROJECT_PATH]: initial, [rules]: instructions,
  [room + "/CLAUDE.md"]: "@AGENTS.md\n", [room + "/MEMORY.md"]: "## History\n", [room + "/sources"]: null,
}
test.use({ seedVault })

function controls(page: Page, vaultDir: string, file: string) {
  const modal = page.locator(".taskchute-proposal-confirm")
  const review = page.locator(".notice .taskchute-proposal-review").last()
  const field = (key: string) => modal.locator('input[data-field="' + key + '"]')
  const read = (name: string) => fs.readFileSync(path.join(vaultDir, name), "utf8")
  const proposal = path.join(vaultDir, file)
  const record = file.replace(/\.json$/, ".written.json")
  const keys = async () => {
    const recordPath = path.join(vaultDir, record)
    return fs.existsSync(recordPath) ? readJsonFile<string[]>(recordPath) : []
  }
  const files = () => fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter(f => f.endsWith(".md")).sort()
  const open = async () => {
    await expect(review).toBeVisible({ timeout: 42_000 })
    await review.click()
    await expect(modal).toHaveCount(1)
    await expect(modal).toHaveClass(/taskchute-proposal-import/)
  }
  const save = async (...fields: string[]) => {
    for (const key of fields) await field(key).check()
    await modal.locator("button.mod-cta").click()
    await expect(modal).toHaveCount(0)
  }
  return { modal, review, field, read, proposal, keys, files, open, save }
}

test("task session, rejection, partial approval, external edit, selective import and live history resume", async ({ obsidian, home }, info) => {
  test.setTimeout(210_000)
  const { page, vaultDir } = obsidian
  await page.setViewportSize({ width: 1360, height: 920 })
  const version = await page.evaluate(() => require("electron").ipcRenderer.sendSync("version"))
  console.log("Obsidian", version)
  expect(version).toBe("1.13.7")
  quietShell(home!)
  const fake = fakeClaude(info, home!)
  await applySettings(page, fake.cli)
  await page.waitForFunction(paths => paths.every(p => (window.app as any).metadataCache.getCache(p)?.frontmatter), [GOAL_PATH, PROJECT_PATH, rules])
  await fromTreeRow(page, "project", "brainstorm")
  await expect.poll(() => fake.starts().length, { timeout: 30000 }).toBe(1)
  const first = fake.starts()[0]
  const file = first.argv.at(-1)!.match(/\.taskchute\/inbox\/proposal-tc-task-[\w-]+-\d+-[0-9a-f]{5}\.json/)![0]
  expect(file).toContain("proposal-" + first.taskId + "-")
  const { modal, review, field, read, proposal, keys, files, open, save } = controls(page, vaultDir, file)
  const task = (await runs(page)).find(run => run.id === first.runId)!
  expect(task.status).toBe("running")
  expect(read(task.taskPath)).toContain("ai_task: true")
  const session = path.basename(task.taskPath)
  const send = async (data: string) => {
    fs.writeFileSync(proposal, data)
    await expect(modal).toHaveCount(1)
    await expect(modal).not.toHaveClass(/taskchute-proposal-import/)
    await expect(review).toHaveCount(0)
  }
  await send(plan(["First"], update))
  expect(read(TASK_FOLDER + "/First.md")).toContain("# First")
  await modal.locator(".taskchute-proposal-confirm__footer button:not(.mod-cta)").click()
  await expect.poll(keys).toEqual(["task:first"])
  expect(read(PROJECT_PATH)).toBe(initial)
  expect(read(rules)).toBe(instructions)
  await send(plan(["First"], update))
  await save("content")
  await expect.poll(() => read(PROJECT_PATH)).toBe(initial.replace("Original body", "Proposed body"))
  expect(read(rules)).toBe(instructions)
  await send(plan([], { content: "Should not land", instructions: "Should not land" }))
  fs.writeFileSync(path.join(vaultDir, rules), instructions + "External edit\n")
  await save("content", "instructions")
  await expect(page.locator(".notice").filter({ hasText: "The note changed" })).toBeVisible()
  expect(read(PROJECT_PATH)).toBe(initial.replace("Original body", "Proposed body"))
  expect(read(rules)).toBe(instructions + "External edit\n")
  await send(plan([], { content: "Not approved" }))
  await endCli(page, fake, first.runId!)
  await expect(modal).toHaveCount(0)
  await expect.poll(() => completedTaskPaths(vaultDir)).toContain(task.taskPath)
  const leftover = plan(["First", "Selected", "Later"], { content: "Selected body", instructions: "Selected rules" })
  fs.writeFileSync(proposal, leftover)
  await open()
  await expect(field("task-0")).toBeDisabled()
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector(".taskchute-proposal-confirm:not(.taskchute-proposal-import)")) (window as any).doubleConfirmation = true
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  await save("task-1", "content", "instructions")
  expect(await page.evaluate(() => !!(window as any).doubleConfirmation)).toBe(false)
  await expect.poll(() => read(PROJECT_PATH)).toBe(initial.replace("Original body", "Selected body"))
  expect(read(rules)).toBe(instructions.replace("Original rules", "Selected rules"))
  expect(read(file)).toBe(leftover)
  const imported = await keys()
  expect(imported).toEqual(expect.arrayContaining(["task:first", "task:selected", expect.stringMatching(/^update:content:/), expect.stringMatching(/^update:instructions:/)]))
  expect(files()).toEqual([session, "First.md", "Selected.md"].sort())
  await open()
  for (const key of ["content","instructions","task-0","task-1"]) await expect(field(key)).toBeDisabled()
  await expect(field("task-2")).toBeEnabled()
  await modal.locator(".taskchute-proposal-confirm__footer button:not(.mod-cta)").click()
  await openTaskChute(page)
  await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
  await page.locator(".ai-session-history__row", { hasText: "Fake conversation" }).locator(".ai-session-history__resume").click()
  await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(2)
  const next = fake.starts()[1]
  expect(next.taskId).toBe(first.taskId)
  expect(next.runId).not.toBe(first.runId)
  expect(next.argv[0]).toBe("--resume")
  // The proposal remains present through a full selective-watcher scan.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector(".taskchute-proposal-review, .taskchute-proposal-import")) (window as any).offeredAgain = true
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  await page.waitForTimeout(31000)
  expect(await page.evaluate(() => !!(window as any).offeredAgain)).toBe(false)
  expect(read(file)).toBe(leftover)
  await expect(modal).toHaveCount(0)
  await send(plan(["First", "Selected", "Fresh"], { content: "Resumed body" }))
  await save("content")
  await expect.poll(() => fs.existsSync(proposal)).toBe(false)
  await expect.poll(keys).toEqual([...imported, "task:fresh", expect.stringMatching(/^update:content:/)])
  expect(read(PROJECT_PATH)).toContain("Resumed body")
  expect(files()).toEqual([session, "First.md", "Selected.md", "Fresh.md"].sort())
  expect(fs.existsSync(proposal)).toBe(false)
  await endCli(page, fake, next.runId!)
})

for (const failure of ["partial", "failed", "unrecorded"]) {
  const file = ".taskchute/inbox/proposal-tc-task-1-123-abcde.json"
  const data = plan(["First", "Second"])
  test.describe(failure, () => {
    test.use({ seedVault: { ...seedVault, [file]: data } })
    test("selective import after " + failure, async ({ obsidian }) => {
      test.setTimeout(90_000)
      const { page, vaultDir } = obsidian
      await applySettings(page, "/bin/false")
      const { modal, field, read, proposal, keys, files, open, save } = controls(page, vaultDir, file)
      await open()
      await page.evaluate(mode => {
        const vault = (window.app as any).vault
        const create = vault.create.bind(vault)
        const write = vault.adapter.write.bind(vault.adapter)
        let fail = true
        vault.create = async (p: string, ...args: unknown[]) => {
          if (fail && mode !== "unrecorded" && p.endsWith("/Second.md")) {
            fail = false
            throw new Error("Synthetic create failure")
          }
          return create(p, ...args)
        }
        vault.adapter.write = async (p: string, ...args: unknown[]) => {
          if (fail && mode === "unrecorded" && p.endsWith(".written.json")) {
            fail = false
            throw new Error("Synthetic record failure")
          }
          return write(p, ...args)
        }
      }, failure)
      await save(...(failure === "failed" ? ["task-1"] : ["task-0", "task-1"]))
      expect(read(file)).toBe(data)
      if (failure === "unrecorded") {
        await expect(page.locator(".notice").filter({ hasText: "could not be recorded safely" })).toBeVisible()
        expect(await keys()).toEqual([])
        expect(files()).toEqual(["First.md","Second.md"])
        await expect(page.locator(".taskchute-proposal-review")).toHaveCount(0)
        return
      }
      await expect(page.locator(".notice").filter({ hasText: failure === "failed" ? "Could not finish applying" : "Some items remain" })).toBeVisible()
      expect(await keys()).toEqual(failure === "failed" ? [] : ["task:first"])
      await open()
      if (failure === "partial") await expect(field("task-0")).toBeDisabled()
      await save(...(failure === "failed" ? ["task-0", "task-1"] : ["task-1"]))
      await expect.poll(() => fs.existsSync(proposal)).toBe(false)
      expect(files()).toEqual(["First.md", "Second.md"])
      expect(await keys()).toEqual(["task:first", "task:second"])
      await expect(modal).toHaveCount(0)
    })
  })
}
