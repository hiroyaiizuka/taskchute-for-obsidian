import fs from "node:fs"
import assert from "node:assert/strict"

function patch(file, before, after) {
  const text = fs.readFileSync(file, "utf8")
  assert(text.includes(before), before)
  fs.writeFileSync(file, text.replace(before, () => after))
}
patch("tests/e2e/obsidian/launch.ts", '["--no-sandbox",', '["--no-sandbox", "--use-mock-keychain",')
if (process.env.MODE === "full") process.exit(0)

const spec = "tests/e2e/specs/goals/receive-proposal.spec.ts"
patch(spec, 'await check.check()', `await check.check()
          await proof(page, "03-selected", { before, input: body(file), checked: await check.isChecked() })`)
patch(spec, 'await proof(page, "05-replayed", {', `await proof(page, "05-replayed", { record: body(file.replace(/\\.json$/, ".written.json")),`)
fs.appendFileSync(spec, `
if (reviews) test("Close without deciding retains the proposal on fixed builds", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const promptFile = await setup(page, vaultDir)
  await openPicker(page, "project", "tree", "advance")
  await expect.poll(() => fs.existsSync(promptFile), { timeout: 30000 }).toBe(true)
  const prompt = await readJsonFile<string>(promptFile)
  const file = path.join(vaultDir, ".taskchute/inbox", prompt.match(/proposal-tc-task-[A-Za-z0-9-]+-\\d+-[0-9a-f]{5}\\.json/)![0])
  const record = file.replace(/\\.json$/, ".written.json")
  const note = path.join(vaultDir, project)
  const before = body(note)
  const proposal = JSON.stringify({ version: 1, target: { kind: "project", name: "Site" },
    tasks: [{ name: "Once" }], update: { content: "Draft" } })
  fs.writeFileSync(file, proposal)
  const modal = page.locator(".taskchute-proposal-confirm")
  await expect(modal).toBeVisible()
  await proof(page, "02-review", { before, proposal })
  await modal.locator('[data-field="content"]').check()
  const close = await modal.evaluate(el => {
    const box = el.getBoundingClientRect()
    const x = box.right - 26
    const y = box.top + 19
    const hit = document.elementFromPoint(x, y)
    return { x, y, hit: hit?.outerHTML.slice(0, 300), parent: hit?.parentElement?.className }
  })
  await page.mouse.move(close.x, close.y)
  expect(close.hit).toContain("lucide-x")
  await proof(page, "03-close", { before, proposal, close })
  await page.mouse.click(close.x, close.y)
  await expect(modal).toHaveCount(0)
  await expect.poll(() => fs.existsSync(record)).toBe(true)
  // Let the watcher complete a second poll after the record was written.
  await page.waitForTimeout(2000)
  const state = { proposal, pending: fs.existsSync(file) ? body(file) : null, note: body(note),
    record: JSON.parse(body(record)), copies: taskCopies(vaultDir) }
  await proof(page, "04-dismissed", state)
  expect(state.note).toBe(before)
  expect(state.record).toEqual(["task:once"])
  expect(state.copies).toEqual(["Once.md"])
  expect(state.pending).toBe(process.env.MODE === "old" ? null : proposal)
  const resubmitted = JSON.stringify(JSON.parse(proposal), null, 2)
  fs.writeFileSync(file, resubmitted)
  const check = modal.locator('[data-field="content"]')
  await expect(check).toBeVisible()
  await expect(check).not.toBeChecked()
  await proof(page, "05-reopened", { note: body(note), pending: body(file) })
  await page.evaluate(relative => {
    const vault = window.app.vault
    const processNote = vault.process.bind(vault)
    vault.process = async (target, ...args) => {
      if (target.path === relative) {
        vault.process = processNote
        throw Error("Simulated failure before writing")
      }
      return processNote(target, ...args)
    }
  }, project)
  await check.check()
  await proof(page, "06-attempt", { note: body(note), pending: body(file) })
  await modal.locator(".mod-cta").click()
  await expect(modal).toHaveCount(0)
  await page.waitForTimeout(2000)
  const read = () => ({ note: body(note), pending: fs.existsSync(file) ? body(file) : null,
    retry: fs.existsSync(file + ".retry") ? body(file + ".retry") : null,
    record: JSON.parse(body(record)), copies: taskCopies(vaultDir) })
  expect(read()).toMatchObject({ note: before, pending: resubmitted, record: ["task:once"] })
  await proof(page, "07-failed", read())
  fs.writeFileSync(file, resubmitted)
  if (process.env.MODE === "old") {
    await page.waitForTimeout(3500)
    await expect(modal).toHaveCount(0)
    expect(read()).toMatchObject({ note: before, pending: resubmitted, record: ["task:once"] })
    await proof(page, "08-unhandled", read())
    return
  }
  await expect(check).toBeVisible()
  await expect(check).not.toBeChecked()
  const failure = read()
  expect(failure.retry).toMatch(/^[0-9a-f]{64}$/)
  await proof(page, "07-interrupt", failure)
  await modal.locator(".modal-header-button").filter({ has: page.locator(".lucide-x") }).click()
  await expect(modal).toHaveCount(0)
  await page.waitForTimeout(2000)
  expect(read()).toEqual(failure)
  await proof(page, "07-pending", read())
  fs.writeFileSync(file, resubmitted)
  await expect(check).toBeVisible()
  await expect(check).not.toBeChecked()
  await proof(page, "08-reconfirm", read())
  await check.check()
  await modal.locator(".mod-cta").hover()
  await proof(page, "09-approve", read())
  await modal.locator(".mod-cta").click()
  await expect.poll(() => fs.existsSync(file)).toBe(false)
  await expect(modal).toHaveCount(0)
  expect(read()).toMatchObject({ note: before.replace(/Original\\n$/, "Draft\\n"), pending: null, retry: null,
    record: ["task:once", expect.stringMatching(/^update:content:/)], copies: ["Once.md"] })
  await expect.poll(() => page.evaluate(relative => window.app.workspace.getLeavesOfType("markdown")
    .some(leaf => leaf.view.file?.path === relative && leaf.view.editor?.getValue().includes("Draft")), project)).toBe(true)
  await page.waitForTimeout(500)
  await proof(page, "10-saved", read())
})

test("Retry missing task after interruption and check manual edits", async ({ obsidian }) => {
  test.setTimeout(100000)
  const { page, vaultDir } = obsidian
  const promptFile = await setup(page, vaultDir)
  await openPicker(page, "project", "tree", "brainstorm")
  await expect.poll(() => fs.existsSync(promptFile), { timeout: 30000 }).toBe(true)
  const prompt = await readJsonFile<string>(promptFile)
  const file = path.join(vaultDir, ".taskchute/inbox", prompt.match(/proposal-tc-task-[A-Za-z0-9-]+-\\d+-[0-9a-f]{5}\\.json/)![0])
  const record = file.replace(/\\.json$/, ".written.json")
  const note = path.join(vaultDir, project)
  const target = { version: 1, target: { kind: "project", name: "Site" } }
  const two = JSON.stringify({ ...target, tasks: [{ name: "Once" }, { name: "Later" }] })
  const files = () => ({
    note: body(note), pending: fs.existsSync(file) ? body(file) : null,
    record: fs.existsSync(record) ? JSON.parse(body(record)) : [],
    tasks: fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter(n => /^(Once|Later)/.test(n)).sort()
      .map(n => [n, body(path.join(vaultDir, TASK_FOLDER, n))]),
  })
  await page.evaluate(() => {
    const vault = window.app.vault
    const create = vault.create.bind(vault)
    vault.create = async (name, ...args) => {
      if (name.endsWith("/Later.md")) {
        vault.create = create
        throw Error("stop before Later")
      }
      return create(name, ...args)
    }
  })
  fs.writeFileSync(file, two)
  await expect.poll(() => files().record).toEqual(["task:once"])
  await proof(page, "02-partial", { input: two, ...files() })
  expect(files().pending).toBe(reviews ? two : null)
  expect(files().tasks.map(t => t[0])).toEqual(["Once.md"])
  fs.writeFileSync(file, two)
  await expect.poll(() => files().record).toEqual(["task:once", "task:later"])
  await expect.poll(() => fs.existsSync(file)).toBe(false)
  expect(files().tasks.map(t => t[0])).toEqual(["Later.md", "Once.md"])
  await proof(page, "03-retry", files())
  const modal = page.locator(".taskchute-proposal-confirm")
  const send = async (content: string, approve: boolean) => {
    const input = JSON.stringify({ ...target, tasks: [], update: { content } })
    fs.writeFileSync(file, input)
    if (reviews && approve) {
      await expect(modal).toContainText(content)
      await proof(page, "04-" + content, files())
      await modal.locator('[data-field="content"]').check()
      await proof(page, "05-" + content, files())
      await modal.locator(".mod-cta").click()
    }
    await expect.poll(() => fs.existsSync(file)).toBe(false)
    await expect(modal).toHaveCount(0)
    if (!reviews || approve) await expect.poll(() => body(note)).toContain(content)
  }
  await send("Draft", true)
  expect(body(note)).toContain("Draft")
  const saved = files()
  await proof(page, "06-saved", saved)
  await page.evaluate(async relative => {
    const vault = window.app.vault
    await vault.process(vault.getAbstractFileByPath(relative), text => text.replace("Draft", "Manual"))
  }, project)
  expect(body(note)).toContain("Manual")
  await send("Draft", false)
  await proof(page, "07-repeated", files())
  expect(body(note)).toContain(reviews ? "Manual" : "Draft")
  expect(files().record).toEqual(saved.record)
  await send("Revision", true)
  expect(body(note)).toContain("Revision")
  await proof(page, "08-revised", files())
  if (!reviews) return
  const keys = files().record
  expect(keys).toHaveLength(4)
  const pending = JSON.stringify({ ...target, tasks: [], update: { content: "Last draft" } })
  fs.writeFileSync(file, pending)
  await expect(modal).toContainText("Last draft")
  await modal.locator('[data-field="content"]').check()
  await page.evaluate(async relative => {
    const vault = window.app.vault
    await vault.process(vault.getAbstractFileByPath(relative), text => text.replace("Revision", "Late edit"))
  }, project)
  await proof(page, "09-late-edit", files())
  await modal.locator(".mod-cta").click()
  await expect(modal).toHaveCount(0)
  await page.waitForTimeout(2000)
  expect(body(note)).toContain("Late edit")
  expect(files().record).toEqual(keys)
  expect(files().pending).toBe(pending)
  await proof(page, "10-stale", files())
})
`)

fs.appendFileSync(spec, String.raw`
test("Restart and recover instructions then body without changing the proposal", async ({ obsidian }) => {
  test.setTimeout(95000)
  const { page, vaultDir } = obsidian
  await setup(page, vaultDir)
  const note = path.join(vaultDir, project)
  const dir = path.join(vaultDir, ".taskchute/inbox")
  const file = path.join(dir, "proposal-123456789-abcde.json")
  const record = file.replace(/\.json$/, ".written.json")
  const rules = path.join(vaultDir, "TaskChute/AI/Projects/Site/AGENTS.md")
  const rulesHeader = "---\ntype: guide\n---\n\n"
  await createNotes(page, { "TaskChute/AI/Projects/Site/AGENTS.md": rulesHeader + "Check the homepage\n" })
  await page.evaluate(async relative => {
    const vault = window.app.vault
    await vault.process(vault.getAbstractFileByPath(relative), text =>
      text.replace("status:", 'ai_instructions: "[[TaskChute/AI/Projects/Site/AGENTS]]"\nstatus:'))
  }, project)
  const input = JSON.stringify({
    version: 1, target: { kind: "project", name: "Site" }, tasks: [],
    update: { content: "Launch the new website", instructions: "Review each page before launch" }
  })
  const read = () => ({
    input, pending: fs.existsSync(file) ? body(file) : null, note: body(note),
    rules: fs.existsSync(rules) ? body(rules) : null,
    keys: fs.existsSync(record) ? JSON.parse(body(record)) : [], copies: taskCopies(vaultDir)
  })
  const offer = page.locator(".taskchute-proposal-review").last()
  const modal = page.locator(".taskchute-proposal-import")
  const save = modal.locator(".mod-cta")
  const content = modal.locator('[data-field="content"]')
  const instructions = modal.locator('[data-field="instructions"]')
  const reload = async () => {
    await page.reload()
    await page.waitForFunction(id => !!window.app?.plugins?.plugins[id] && window.app.workspace.layoutReady, PLUGIN_ID)
    await expect(offer).toBeVisible({ timeout: 12000 })
    await page.waitForTimeout(400)
  }
  await page.evaluate(id => window.app.plugins.plugins[id].saveSettings(), PLUGIN_ID)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, input)
  const before = read()
  await reload()
  await proof(page, "01-restart", read())
  await offer.click()
  await expect(save).toBeDisabled()
  await expect(content).not.toBeChecked()
  await expect(instructions).not.toBeChecked()
  expect(read()).toEqual(before)
  await proof(page, "02-open", read())
  await content.check()
  await page.keyboard.press("Escape")
  await expect(modal).toHaveCount(0)
  expect(read()).toEqual(before)
  await proof(page, "03-interrupt", read())
  await reload()
  await offer.click()
  await expect(content).not.toBeChecked()
  await instructions.check()
  await save.hover()
  await proof(page, "04-instructions", read())
  await save.click()
  await expect(modal).toHaveCount(0)
  await expect.poll(() => read().keys).toEqual([expect.stringMatching(/^update:instructions:/)])
  expect(read()).toMatchObject({ pending: input, copies: [], note: before.note, rules: rulesHeader + "Review each page before launch\n" })
  await page.waitForTimeout(500)
  await proof(page, "05-partial", read())
  const partial = read()
  await reload()
  await offer.click()
  await expect(instructions).toBeDisabled()
  await expect(content).not.toBeChecked()
  await page.waitForTimeout(300)
  await proof(page, "06-remaining", read())
  await content.check()
  await save.hover()
  await proof(page, "07-content", read())
  await save.click()
  await expect.poll(() => read().pending).toBeNull()
  await expect(modal).toHaveCount(0)
  expect(read()).toEqual({ ...partial, pending: null, note: partial.note.replace(/Original\n$/, "Launch the new website\n"),
    keys: [...partial.keys, expect.stringMatching(/^update:content:/)] })
  await expect.poll(() => page.evaluate(relative => window.app.workspace.getLeavesOfType("markdown")
    .some(leaf => leaf.view.file?.path === relative && leaf.view.editor?.getValue().includes("Launch the new website")), project)).toBe(true)
  await page.waitForTimeout(600)
  await proof(page, "08-finished", read())
  const saved = read()
  await page.reload()
  await page.waitForFunction(id => !!window.app?.plugins?.plugins[id] && window.app.workspace.layoutReady, PLUGIN_ID)
  expect(read()).toEqual(saved)
  await expect(offer).toHaveCount(0)
  await proof(page, "09-reloaded", read())
})
`)

fs.appendFileSync(spec, String.raw`
test("Resume after live and selective saves leaves an unchecked task pending", async ({ obsidian, home }) => {
  test.setTimeout(125000)
  const { page, vaultDir } = obsidian
  const promptFile = await setup(page, vaultDir)
  await openPicker(page, "project", "tree", "advance")
  await expect.poll(() => fs.existsSync(promptFile), { timeout: 30000 }).toBe(true)
  const prompt = await readJsonFile<string>(promptFile)
  const file = path.join(vaultDir, ".taskchute/inbox", prompt.match(/proposal-tc-task-[A-Za-z0-9-]+-\d+-[0-9a-f]{5}\.json/)![0])
  const record = file.replace(/\.json$/, ".written.json")
  const note = path.join(vaultDir, project)
  const folder = path.join(vaultDir, TASK_FOLDER)
  const original = { version: 1, target: { kind: "project", name: "Site" }, tasks: [{ name: "Once" }], update: { content: "Draft" } }
  const pending = JSON.stringify({ ...original, tasks: [...original.tasks, { name: "Later" }] })
  const read = () => ({
    pending: fs.existsSync(file) ? body(file) : null, note: body(note), keys: JSON.parse(body(record)),
    tasks: fs.readdirSync(folder).filter(name => /^(Once|Later)/.test(name)).sort()
      .map(name => [name, body(path.join(folder, name))])
  })
  const modal = page.locator(".taskchute-proposal-confirm")
  fs.writeFileSync(file, JSON.stringify(original))
  await expect(modal).toBeVisible()
  await proof(page, "01-live", { input: body(file), note: body(note) })
  fs.writeFileSync(test.info().outputPath("stop"), "")
  await expect(modal).toHaveCount(0, { timeout: 20000 })
  await expect.poll(() => fs.existsSync(record)).toBe(true)
  expect(read()).toMatchObject({ pending: JSON.stringify(original), keys: ["task:once"] })
  await proof(page, "02-stopped", read())
  fs.writeFileSync(file, pending)
  const offer = page.locator(".taskchute-proposal-review").last()
  await offer.click({ timeout: 45000 })
  await expect(modal.locator('[data-field="task-0"]')).toBeDisabled()
  await expect(modal.locator('[data-field="task-1"]')).not.toBeChecked()
  await modal.locator('[data-field="content"]').check()
  await proof(page, "03-select-body", read())
  await modal.locator(".mod-cta").click()
  await expect(modal).toHaveCount(0)
  expect(read()).toMatchObject({ pending, keys: ["task:once", expect.stringMatching(/^update:content:/)] })
  expect(body(note)).toContain("Draft")
  await page.evaluate(async relative => {
    const vault = window.app.vault
    await vault.process(vault.getAbstractFileByPath(relative), text => text.replace("Draft", "Manual"))
  }, project)
  const saved = read()
  expect(saved.note).toContain("Manual")
  expect(saved.tasks.map(task => task[0])).toEqual(["Once.md"])
  await proof(page, "04-partial-edit", saved)
  const dir = path.join(home!, ".claude/projects/p")
  fs.mkdirSync(dir, { recursive: true })
  const id = "11111111-1111-4111-8111-111111111111"
  fs.writeFileSync(path.join(dir, id + ".jsonl"), [
    { type: "user", cwd: vaultDir, message: { role: "user", content: prompt } },
    { type: "ai-title", aiTitle: "Site proposal" },
    { type: "assistant", cwd: vaultDir, message: { role: "assistant", content: [{ type: "text", text: "Draft" }] } }
  ].map(line => JSON.stringify(line)).join("\n") + "\n")
  fs.unlinkSync(test.info().outputPath("stop"))
  await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
  const resume = page.locator('.ai-session-history__row[data-session-host="claude"] .ai-session-history__resume')
  await expect(resume).toBeVisible()
  await proof(page, "05-history", read())
  await resume.click()
  await expect.poll(() => body(promptFile), { timeout: 30000 }).toContain(id)
  expect(read()).toEqual(saved)
  fs.writeFileSync(file, pending)
  await page.waitForTimeout(3500)
  await expect(modal).toHaveCount(0)
  expect(read()).toEqual(saved)
  await proof(page, "06-identical", read())
  fs.unlinkSync(file)
  await page.waitForTimeout(3200)
  await proof(page, "06-gap", read())
  const formatted = JSON.stringify(JSON.parse(pending), null, 2)
  fs.writeFileSync(file, formatted)
  await page.waitForTimeout(3500)
  await expect(modal).toHaveCount(0)
  expect(read()).toEqual({ ...saved, pending: formatted })
  await proof(page, "06-formatted", read())
  fs.writeFileSync(test.info().outputPath("stop"), "")
  await page.waitForTimeout(5000)
  await offer.click({ timeout: 45000 })
  await expect(modal.locator('[data-field="task-0"]')).toBeDisabled()
  await expect(modal.locator('[data-field="content"]')).toBeDisabled()
  await modal.locator('[data-field="task-1"]').check()
  await proof(page, "07-missing", read())
  await modal.locator(".mod-cta").click()
  await expect.poll(() => read().pending).toBeNull()
  const final = read()
  expect(final.tasks.map(task => task[0])).toEqual(["Later.md", "Once.md"])
  expect(final.tasks[1]).toEqual(saved.tasks[0])
  expect(final.note).toBe(saved.note)
  expect(final.keys).toEqual([...saved.keys, "task:later"])
  await proof(page, "08-only-later", final)
})
`)
