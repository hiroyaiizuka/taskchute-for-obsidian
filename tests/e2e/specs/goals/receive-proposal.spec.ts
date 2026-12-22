import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, writeNodeCli } from "../../helpers/aiTask"
import { doctor, proof } from "../../helpers/proposalProof"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"
import { REPO_ROOT } from "../../obsidian/paths"

const source = path.join(REPO_ROOT, "src/features/goal/proposal")
const reviews = fs.existsSync(path.join(source, "ProjectUpdateConfirmModal.ts"))
const selective = fs.existsSync(path.join(source, "UnappliedProposalImporter.ts"))
const resumed = fs.existsSync(path.join(source, "proposalState.ts"))
const sessionTasks = fs.existsSync(path.join(source, "..", "sessionTaskNote.ts"))
const goal = "Goals/Publish.md"
const project = "Projects/Site.md"
const initial = "---\nstatus: in-progress\ngoal: \"[[Publish]]\"\n---\n\nOriginal\n"
const body = (file: string) => fs.readFileSync(file, "utf8")

async function setup(page: Page, vaultDir: string) {
  const prompt = test.info().outputPath("prompt.json")
  const cli = writeNodeCli(test.info().outputPath("bin"), "claude-proof", [
    `require("node:fs").writeFileSync(${JSON.stringify(prompt)}, JSON.stringify(process.argv.at(-1)))`,
    "console.log('Synthetic proposal ready')",
    `const timer = setInterval(() => {
      if (require("node:fs").existsSync(${JSON.stringify(test.info().outputPath("stop"))})) clearInterval(timer)
    }, 200)`,
  ].join("\n"))
  await enableAiTasks(page, cli, "terminal")
  await page.evaluate(id => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects",
      goalTreeFilter: { states: ["todo", "in-progress", "done"], due: [], kind: [] },
    })
  }, PLUGIN_ID)
  await createNotes(page, {
    [goal]: "---\nstatus: in-progress\n---\n\n## Success line\n\n30 sales\n",
    [project]: initial,
  })
  await doctor(page, vaultDir)
  return prompt
}

async function openPicker(page: Page, kind: string, entry: string, mode: string) {
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator(`.navigation-nav-item[data-section="${entry}"]`).click()
  const panel = page.locator(".ai-launch-picker")
  if (entry === "tree") {
    const row = page.locator(kind === "goal" ? '.goal-tree__item[data-goal-path="Goals/Publish.md"] > .goal-tree__row' : ".goal-tree__row--project")
    await row.hover()
    await row.locator(".goal-tree__ai").click()
    await panel.locator(`[data-mode="${mode}"]`).click()
  } else {
    await page.locator(entry === "goals" ? ".goals-view__brainstorm" : ".project-board-card__ai").click()
    await expect(panel.locator("[data-mode]")).toHaveCount(0)
  }
  await expect(panel).toBeVisible()
  await proof(page, "01-picker", { entry, mode, kind })
  await panel.locator('[data-ai-start="claude"]').click()
}

function taskCopies(vaultDir: string) {
  return fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter(name => name.startsWith("Once"))
}

test.describe("Receive an AI proposal", () => {
  for (const [kind, entry, mode] of [
    ["goal", "tree", "advance"], ["goal", "tree", "brainstorm"], ["goal", "goals", "brainstorm"],
    ["project", "tree", "advance"], ["project", "tree", "brainstorm"], ["project", "projects", "brainstorm"],
  ]) {
    test(`${kind} ${mode} from ${entry} applies the agreed work once`, async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      const promptFile = await setup(page, vaultDir)
      await openPicker(page, kind, entry, mode)
      await expect.poll(() => fs.existsSync(promptFile), { timeout: 30000 }).toBe(true)
      const prompt = await readJsonFile<string>(promptFile)
      const name = kind === "goal" ? "Publish" : "Site"
      const verb = mode === "advance" ? "Move" : "Brainstorm"
      expect(prompt).toContain(`${verb} the TaskChute ${kind} "${name}"`)
      const match = prompt.match(/proposal-(?:(tc-task-[A-Za-z0-9-]+)-)?\d+-[0-9a-f]{5}\.json/)
      const inbox = match?.[0]
      expect(inbox).toBeTruthy()
      const file = path.join(vaultDir, ".taskchute/inbox", inbox!)
      expect(prompt).toContain(file)
      let sessionTask: string | undefined
      if (sessionTasks || resumed) {
        const id = match?.[1]
        expect(id).toBeTruthy()
        const folder = path.join(vaultDir, TASK_FOLDER)
        const sessions = fs.readdirSync(folder)
          .filter(entryName => entryName.endsWith(".md"))
          .map(entryName => body(path.join(folder, entryName)))
          .filter(text => text.includes("ai_task_session: true"))
        expect(sessions).toHaveLength(1)
        sessionTask = sessions[0]
        expect(sessionTask).toContain(`taskId: "${id}"`)
        expect(sessionTask).toContain(`${kind}: "[[${name}]]"`)
      }
      const note = path.join(vaultDir, kind === "goal" ? goal : project)
      const before = body(note)
      const target = { version: 1, target: { kind, name } }
      const update = kind === "goal" ? { successLine: "60 sales" } : { content: "Draft" }
      await proof(page, "02-session", { inbox, sessionTask, before, verb })
      fs.writeFileSync(file, JSON.stringify({ ...target, tasks: [{ name: "Once" }], update }))
      const modal = page.locator(".taskchute-proposal-confirm")
      const cancel = reviews && kind === "project" && mode === "advance"
      if (reviews && kind === "project") {
        const check = modal.locator('[data-field="content"]')
        await expect(check).toBeVisible()
        await expect(check).not.toBeChecked()
        await expect(modal.locator(".mod-cta")).toBeDisabled()
        expect(body(note)).toBe(before)
        await proof(page, "03-review", { before, cancel })
        if (cancel) await modal.getByRole("button", { name: "Cancel" }).click()
        else {
          await check.check()
          await modal.locator(".mod-cta").click()
        }
        await expect(modal).toHaveCount(0)
      }
      await expect.poll(() => fs.existsSync(file)).toBe(false)
      const once = path.join(vaultDir, TASK_FOLDER, "Once.md")
      await expect.poll(() => fs.existsSync(once)).toBe(true)
      if (!cancel) await expect.poll(() => body(note)).toContain(kind === "goal" ? "60 sales" : "Draft")
      const saved = body(note)
      if (cancel) expect(saved).toBe(before)
      await proof(page, "04-received", { saved, task: body(once) })

      // The next task proves the queue advanced past the repeated revision.
      const repeated = reviews && !cancel ? update : undefined
      const expected = repeated ? saved + "\nManual edit\n" : saved
      if (repeated) {
        await page.evaluate(async ([relative, text]) => {
          const vault = window.app.vault as unknown as {
            getAbstractFileByPath(path: string): unknown
            modify(file: unknown, body: string): Promise<void>
          }
          await vault.modify(vault.getAbstractFileByPath(relative), text)
        }, [kind === "goal" ? goal : project, expected])
        expect(body(note)).toBe(expected)
        await proof(page, "04-manual", { note: body(note) })
      }
      fs.writeFileSync(file, JSON.stringify({ ...target, tasks: [{ name: "Once" }], update: repeated }))
      await expect.poll(() => fs.existsSync(file)).toBe(false)
      fs.writeFileSync(file, JSON.stringify({ ...target, tasks: [{ name: "Next" }] }))
      await expect.poll(() => fs.existsSync(path.join(vaultDir, TASK_FOLDER, "Next.md"))).toBe(true)
      await expect(modal).toHaveCount(0)
      expect(taskCopies(vaultDir)).toEqual(["Once.md"])
      expect(body(note)).toBe(expected)
      await proof(page, "05-replayed", { note: body(note), copies: taskCopies(vaultDir), task: body(once) })
    })
  }

  if (resumed) test("Ending a project session during review preserves the proposal and its successful task", async ({ obsidian, home }) => {
    test.setTimeout(100000)
    const { page, vaultDir } = obsidian
    const promptFile = await setup(page, vaultDir)
    await openPicker(page, "project", "tree", "advance")
    await expect.poll(() => fs.existsSync(promptFile), { timeout: 30000 }).toBe(true)
    const prompt = await readJsonFile<string>(promptFile)
    const inbox = prompt.match(/proposal-tc-task-[A-Za-z0-9-]+-\d+-[0-9a-f]{5}\.json/)?.[0]
    expect(inbox).toBeTruthy()
    const file = path.join(vaultDir, ".taskchute/inbox", inbox!)
    expect(prompt).toContain(file)
    const record = file.replace(/\.json$/, ".written.json")
    const note = path.join(vaultDir, project)
    const before = body(note)
    expect(before).toMatch(/\n---\n\nOriginal\n$/)
    const proposal = JSON.stringify({
      version: 1, target: { kind: "project", name: "Site" }, tasks: [{ name: "Once" }], update: { content: "Draft" },
    })
    fs.writeFileSync(file, proposal)
    const review = page.locator(".taskchute-proposal-confirm")
    await expect(review).toBeVisible()
    expect(body(note)).toBe(before)
    await proof(page, "02-end-session", { proposal, note: body(note) })
    fs.writeFileSync(test.info().outputPath("stop"), "")
    await expect(review).toHaveCount(0, { timeout: 20000 })
    await expect.poll(() => fs.existsSync(record)).toBe(true)
    expect(await readJsonFile(record)).toEqual(["task:once"])
    expect(body(file)).toBe(proposal)
    expect(body(note)).toBe(before)
    await proof(page, "03-pending", { record: body(record), proposal: body(file), note: body(note) })
    if (selective) {
      await page.locator(".taskchute-proposal-review").last().click({ timeout: 45000 })
      await expect(review.locator('[data-field="task-0"]')).toBeDisabled()
    } else {
      // Before selective import, the session history is the path back to the pending proposal.
      if (!home) throw new Error("An isolated session history is required")
      const dir = path.join(home, ".claude/projects/p")
      fs.mkdirSync(dir, { recursive: true })
      const id = "11111111-1111-4111-8111-111111111111"
      fs.writeFileSync(path.join(dir, id + ".jsonl"), [
        { type: "user", cwd: vaultDir, message: { role: "user", content: prompt } },
        { type: "ai-title", aiTitle: "Site proposal" },
        { type: "assistant", cwd: vaultDir, message: { role: "assistant", content: [{ type: "text", text: "Draft" }] } },
      ].map(line => JSON.stringify(line)).join("\n") + "\n")
      fs.unlinkSync(test.info().outputPath("stop"))
      await page.evaluate(command => window.app.commands.executeCommandById(command), PLUGIN_ID + ":open-session-history")
      await page.locator('.ai-session-history__row[data-session-host="claude"] .ai-session-history__resume').click()
      await expect.poll(() => body(promptFile), { timeout: 30000 }).toContain(id)
      expect(body(file)).toBe(proposal)
      expect(body(note)).toBe(before)
      await proof(page, "03-resumed", { id, pending: body(file), note: body(note) })
      fs.writeFileSync(file, JSON.stringify(JSON.parse(proposal), null, 2))
      await expect(review).toBeVisible()
      expect(taskCopies(vaultDir)).toEqual(["Once.md"])
    }
    await review.locator('[data-field="content"]').check()
    await proof(page, "03-recover", { proposal: body(file), record: body(record), note: body(note) })
    await review.locator(".mod-cta").click()
    await expect.poll(() => fs.existsSync(file)).toBe(false)
    expect(body(note)).toBe(before.replace(/Original\n$/, "Draft\n"))
    expect(taskCopies(vaultDir)).toEqual(["Once.md"])
    expect(await readJsonFile(record)).toHaveLength(2)
    await proof(page, "04-recovered", { record: body(record), note: body(note), copies: taskCopies(vaultDir) })
  })

  if (selective) test("An unattended proposal keeps the unselected field for a second review", async ({ obsidian }) => {
    test.setTimeout(90000)
    const { page, vaultDir } = obsidian
    await setup(page, vaultDir)
    const dir = path.join(vaultDir, ".taskchute/inbox")
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, "proposal-123456789-abcde.json")
    const record = file.replace(/\.json$/, ".written.json")
    const note = path.join(vaultDir, goal)
    const before = body(note)
    const proposal = JSON.stringify({
      version: 1, target: { kind: "goal", name: "Publish" }, tasks: [{ name: "Once" }], update: { successLine: "60 sales" },
    })
    fs.writeFileSync(file, proposal)
    const offer = page.locator(".taskchute-proposal-review").last()
    const modal = page.locator(".taskchute-proposal-import")
    await offer.click({ timeout: 45000 })
    await expect(modal.locator(".mod-cta")).toBeDisabled()
    await modal.locator('[data-field="task-0"]').check()
    await expect(modal.locator('[data-field="successLine"]')).not.toBeChecked()
    await proof(page, "01-select-task", { before, proposal })
    await modal.locator(".mod-cta").click()
    await expect(modal).toHaveCount(0)
    await expect.poll(() => fs.existsSync(record)).toBe(true)
    expect(await readJsonFile(record)).toEqual(["task:once"])
    expect(body(note)).toBe(before)
    expect(body(file)).toBe(proposal)
    await offer.click()
    await expect(modal.locator('[data-field="task-0"]')).toBeDisabled()
    await modal.locator('[data-field="successLine"]').check()
    await proof(page, "02-select-field", { unchanged: body(note), pending: body(file), record: body(record) })
    await modal.locator(".mod-cta").click()
    await expect.poll(() => fs.existsSync(file)).toBe(false)
    expect(body(note)).toContain("60 sales")
    expect(await readJsonFile(record)).toHaveLength(2)
    expect(taskCopies(vaultDir)).toEqual(["Once.md"])
    await proof(page, "03-complete", { note: body(note), record: body(record), copies: taskCopies(vaultDir) })
  })
})
