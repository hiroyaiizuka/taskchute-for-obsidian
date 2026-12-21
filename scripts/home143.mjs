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
if (process.env.MODE === "trace") {
  const modal = "src/features/goal/proposal/ProjectUpdateConfirmModal.ts"
  const receive = "src/features/goal/proposal/receiveProposal.ts"
  const session = "src/features/goal/goalSession.ts"
  const trace = (file, needle, data) => patch(file, needle, needle + "\n    console.log('[home143]', JSON.stringify(" + data + "))")
  const selection = 'state: this.selection === null ? "null" : typeof this.selection, name: this.selection?.constructor?.name, content: this.selection?.content, instructions: this.selection?.instructions'
  trace(modal, "super(app)", '{step: "constructor", ' + selection + '}')
  trace(modal, "onOpen(): void {", '{step: "open", ' + selection + '}')
  trace(modal, "onClose(): void {", '{step: "close", ' + selection + '}')
  trace(modal, "cancel.addEventListener('click', () => {", '{step: "cancel"}')
  trace(modal, "save.addEventListener('click', () => {", '{step: "save"}')
  trace(receive, "const approval = await confirmChanges(deps, request)", '{step:"approval", isNull: approval === null, name: approval?.constructor?.name, content: approval?.content, instructions: approval?.instructions}')
  trace(session, "const expectedUpdates = Object.keys(pending.kept.update ?? {}).length", '{step:"consume",cancelled, deferred, expectedUpdates, updated: result?.updated, failed: result?.failed.length}')
}
patch(spec, 'await check.check()', `await check.check()
          await proof(page, "03-selected", { before, input: body(file), checked: await check.isChecked() })`)
patch(spec, 'await proof(page, "05-replayed", {', `await proof(page, "05-replayed", { record: body(file.replace(/\\.json$/, ".written.json")),`)
if (fs.existsSync("src/features/goal/proposal/proposalState.ts") &&
    !fs.existsSync("src/features/goal/proposal/UnappliedProposalImporter.ts")) {
  patch(spec, 'successful task", async ({ obsidian })', 'successful task", async ({ obsidian, home })')
  patch(spec, `    await page.locator(".taskchute-proposal-review").last().click({ timeout: 45000 })
    await expect(review.locator('[data-field="task-0"]')).toBeDisabled()`, `
    await proof(page, "02-interrupted", { record: body(record), pending: body(file), note: body(note), copies: taskCopies(vaultDir) })
    const dir = path.join(home!, ".claude/projects/p")
    fs.mkdirSync(dir, { recursive: true })
    const id = "11111111-1111-4111-8111-111111111111"
    fs.writeFileSync(path.join(dir, id + ".jsonl"), [
      { type: "user", cwd: vaultDir, message: { role: "user", content: prompt } },
      { type: "ai-title", aiTitle: "Site proposal" },
      { type: "assistant", cwd: vaultDir, message: { role: "assistant", content: [{ type: "text", text: "Draft" }] } }
    ].map(line => JSON.stringify(line)).join("\\n") + "\\n")
    fs.unlinkSync(test.info().outputPath("stop"))
    await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
    const resume = page.locator('.ai-session-history__row[data-session-host="claude"] .ai-session-history__resume')
    await expect(resume).toBeVisible()
    await proof(page, "02-history", { id })
    await resume.click()
    await expect.poll(() => body(promptFile), {timeout: 30000}).toContain(id)
    expect(body(file)).toBe(proposal)
    expect(body(note)).toBe(before)
    await proof(page, "02-resumed", { id, pending: body(file), note: body(note) })
    // A new submission of the same values needs fresh approval after interruption.
    fs.writeFileSync(file, JSON.stringify(JSON.parse(proposal), null, 2))
    await expect(review).toBeVisible()
    expect(taskCopies(vaultDir)).toEqual(["Once.md"])`)
}

fs.appendFileSync(spec, `
if (reviews) test("Close without deciding retains the proposal on fixed builds", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const trace: string[] = []
  page.on("console", msg => {
    if (msg.text().startsWith("[home143]")) { console.log(msg.text()); trace.push(msg.text()) }
  })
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
  await proof(page, "03-close", { before, proposal, close })
  await page.mouse.click(close.x, close.y)
  await expect(modal).toHaveCount(0)
  await expect.poll(() => fs.existsSync(record)).toBe(true)
  // Let the watcher complete a second poll after the record was written.
  await page.waitForTimeout(2000)
  const state = { proposal, pending: fs.existsSync(file) ? body(file) : null, note: body(note),
    record: JSON.parse(body(record)), copies: taskCopies(vaultDir) }
  await proof(page, "04-dismissed", state)
  if (process.env.MODE === "trace") {
    await proof(page, "04-trace", {trace, state})
    expect(trace.join(" ")).toContain("consume")
    return
  }
  expect(state.note).toBe(before)
  expect(state.record).toEqual(["task:once"])
  expect(state.copies).toEqual(["Once.md"])
  expect(state.pending).toBe(process.env.MODE === "prior" ? null : proposal)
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
  if (process.env.MODE === "prior") {
    await page.waitForTimeout(3500)
    await expect(modal).toHaveCount(0)
    expect(read()).toMatchObject({ note: before, pending: resubmitted, record: ["task:once"] })
    await proof(page, "08-unhandled", read())
    return
  }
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
