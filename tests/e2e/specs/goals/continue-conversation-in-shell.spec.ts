import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, writeNodeCli } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-648: the AI's CLI ends, its terminal goes on as a shell, and the person
// continues the conversation there by hand. The AI still writes the proposal
// file it was told about at the start.
//
// Each step's values and screenshot are saved first and compared softly after,
// so the spec also runs to its end on an older build, to compare the two.

const GOAL = "Launch the course"
const PROJECT = "Site"
const GOAL_PATH = `Goals/${GOAL}.md`
const PROJECT_PATH = `Projects/${PROJECT}.md`
const RULES = "---\ntype: guide\n---\n\nMy rules\n"

type Output = { outputPath(name: string): string }

/** A stand-in Claude Code that records its arguments and exits when `stop` appears. */
function fakeClaude(testInfo: Output) {
  const dir = testInfo.outputPath("fake")
  const started = path.join(dir, "started.json")
  const stop = path.join(dir, "stop")
  const cli = writeNodeCli(dir, "claude", [
    `const fs = require("node:fs")`,
    `fs.writeFileSync(${JSON.stringify(started + ".part")}, JSON.stringify(process.argv.slice(2)))`,
    `fs.renameSync(${JSON.stringify(started + ".part")}, ${JSON.stringify(started)})`,
    `console.log("fake claude ready")`,
    `setInterval(() => { if (fs.existsSync(${JSON.stringify(stop)})) process.exit(0) }, 200)`,
  ].join("\n"))
  const prompt = async () => (fs.existsSync(started) ? (await readJsonFile<string[]>(started)).at(-1) ?? "" : "")
  return { cli, prompt, stop: () => fs.writeFileSync(stop, "") }
}

interface Session {
  runId: string
  proposalPath: string
}

/** Starts Advance from the tree row at `selector`, and ends the CLI. Its terminal goes on as a shell. */
async function endedSession(page: Page, vaultDir: string, home: string, testInfo: Output, selector: string): Promise<Session> {
  // A quiet login shell, so what is typed reaches a prompt and not a first-run wizard.
  for (const rc of [".zshrc", ".bashrc", ".bash_profile"]) fs.writeFileSync(path.join(home, rc), "PS1='e2e$ '\nPROMPT='e2e$ '\n")
  const fake = fakeClaude(testInfo)
  await enableAiTasks(page, fake.cli, "terminal")
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects",
      goalTreeFilter: { states: ["todo", "in-progress", "done"], due: [], kind: [] },
    })
  }, PLUGIN_ID)
  await createNotes(page, {
    [GOAL_PATH]: "---\nstatus: in-progress\n---\n\n## Purpose\n\nMy purpose\n\n## Success line\n\n",
    [PROJECT_PATH]: `---\nstatus: in-progress\ngoal: "[[${GOAL}]]"\n---\n\nMy body\n`,
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="tree"]').click()
  const row = page.locator(selector)
  await row.hover()
  await row.locator(".goal-tree__ai").click()
  const picker = page.locator(".ai-launch-picker")
  await picker.locator('[data-mode="advance"]').click()
  await picker.locator('[data-ai-start="claude"]').click()

  await expect.poll(fake.prompt, { timeout: 30_000 }).toMatch(/proposal-tc-task-[\w-]+\.json/)
  const name = (await fake.prompt()).match(/proposal-tc-task-[\w-]+\.json/)![0]
  const run = () => page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as {
      aiTaskManager: { getRuns(): Array<{ id: string; host: string; status: string; cliEndedAt?: number }> }
    }
    const { id: runId, status, cliEndedAt } = plugin.aiTaskManager.getRuns().find((candidate) => candidate.host !== "shell")!
    return { runId, status, cliEnded: cliEndedAt !== undefined }
  }, PLUGIN_ID)
  fake.stop()
  await expect.poll(run, { timeout: 40_000 }).toMatchObject({ status: "running", cliEnded: true })
  // The watch looks every 1.5 seconds. Its last look for the CLI is over by now.
  await page.waitForTimeout(4_000)
  return { runId: (await run()).runId, proposalPath: path.join(vaultDir, ".taskchute", "inbox", name) }
}

const quoted = (file: string) => `'${file.replace(/'/g, `'\\''`)}'`

/** Copies a file by typing `cp` into the session's shell. */
async function copyInShell(page: Page, session: Session, from: string, to: string): Promise<void> {
  await page.evaluate(
    ([id, runId, line]) => {
      const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { sendTerminalInput(runId: string, data: string): void } }
      plugin.aiTaskManager.sendTerminalInput(runId, line)
    },
    [PLUGIN_ID, session.runId, `cp ${quoted(from)} ${quoted(to)}\r`] as const,
  )
}

/** The proposal reaches its file from the session's shell, as when the AI resumed there writes it. */
async function proposeFromShell(page: Page, session: Session, testInfo: Output, proposal: object): Promise<void> {
  const draft = testInfo.outputPath("proposal.json")
  const ready = testInfo.outputPath("shell-ready.json")
  const sent = testInfo.outputPath("proposal-sent.json")
  fs.writeFileSync(draft, JSON.stringify({ version: 1, tasks: [], ...proposal }))
  await expect
    .poll(async () => {
      if (!fs.existsSync(ready)) await copyInShell(page, session, draft, ready)
      return fs.existsSync(ready)
    }, { message: "the shell takes what is typed", timeout: 40_000, intervals: [2_000] })
    .toBe(true)
  await copyInShell(page, session, draft, session.proposalPath)
  await copyInShell(page, session, draft, sent)
  await expect.poll(() => fs.existsSync(sent), { timeout: 20_000 }).toBe(true)
}

/** Keeps the text of every notice: each one is gone after a few seconds. */
async function collectNotices(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    // The first notice arrives twice: in its container, and by itself.
    const counted = new Set<Element>()
    const seen: string[] = ((window as unknown as { e2eNotices: string[] }).e2eNotices = [])
    new MutationObserver((records) => {
      for (const node of records.flatMap((record) => Array.from(record.addedNodes))) {
        if (!(node instanceof HTMLElement)) continue
        const notice = node.matches(".notice") ? node : node.querySelector(".notice")
        if (!notice || counted.has(notice)) continue
        counted.add(notice)
        seen.push(notice.textContent ?? "")
      }
    }).observe(document.body, { childList: true, subtree: true })
  })
  return () => page.evaluate(() => (window as unknown as { e2eNotices: string[] }).e2eNotices)
}

/** Opens a note beside the terminal, so the screenshots show it. */
async function showNote(page: Page, note: string): Promise<void> {
  await page.evaluate(async (link) => {
    const workspace = window.app.workspace as unknown as { openLinkText(link: string, from: string, where: string): Promise<void> }
    await workspace.openLinkText(link, "", "split")
  }, note)
}

const bodyOf = (file: string) => fs.readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim()

test.describe("Continue a conversation in its terminal after the AI ended", () => {
  test("What the AI proposes for a goal from the shell is written to its empty sections, and replaces a written one only once selected", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const session = await endedSession(page, vaultDir, home!, testInfo, `.goal-tree__item[data-goal-path="${GOAL_PATH}"] > .goal-tree__row`)
    const notices = await collectNotices(page)
    await showNote(page, GOAL_PATH)
    const review = page.locator(".taskchute-proposal-confirm")
    const values = async () => ({
      review: await review.locator("input").evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).dataset.field ?? "")),
      goal: bodyOf(path.join(vaultDir, GOAL_PATH)),
      taskMade: fs.existsSync(path.join(vaultDir, TASK_FOLDER, "Task A.md")),
      notices: await notices(),
      proposalLeft: fs.existsSync(session.proposalPath),
    })
    const before = await values()
    await page.screenshot({ path: testInfo.outputPath("goal-1-cli-ended.png") })

    await proposeFromShell(page, session, testInfo, {
      target: { kind: "goal", name: GOAL }, tasks: [{ name: "Task A" }], update: { purpose: "Purpose from the shell", successLine: "50 sign-ups" },
    })
    await page.waitForTimeout(8_000)
    const proposed = await values()
    await page.screenshot({ path: testInfo.outputPath("goal-2-proposed-from-shell.png") })
    if (proposed.review.includes("purpose")) {
      await review.locator('[data-field="purpose"]').check()
      await page.screenshot({ path: testInfo.outputPath("goal-3-selected.png") })
      await review.locator("button.mod-cta").click()
      await expect(review).toHaveCount(0)
      await page.waitForTimeout(2_000)
    }
    const saved = await values()
    await page.screenshot({ path: testInfo.outputPath("goal-4-end.png") })
    fs.writeFileSync(testInfo.outputPath("goal-values.json"), JSON.stringify({ before, proposed, saved }, null, 2))

    expect(before).toMatchObject({ taskMade: false, review: [] })
    expect(before.goal).toContain("My purpose")
    expect.soft(proposed).toMatchObject({ taskMade: true, review: ["purpose"] })
    expect.soft(proposed.goal).toContain("My purpose")
    expect.soft(proposed.goal).toContain("50 sign-ups")
    expect.soft(saved.goal).toContain("Purpose from the shell")
    expect.soft(saved.goal).not.toContain("My purpose")
    expect.soft(saved.notices.filter((text) => text.includes("Applied 3."))).toHaveLength(1)
    expect.soft(saved.proposalLeft).toBe(false)
  })

  test("What the AI proposes for a project note and its instructions from the shell waits until it is selected and saved", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const session = await endedSession(page, vaultDir, home!, testInfo, ".goal-tree__row--project")
    const linked = /ai_instructions: "?\[\[(.+?)(?:\|.*?)?\]\]/.exec(fs.readFileSync(path.join(vaultDir, PROJECT_PATH), "utf8"))
    expect(linked, "the session gave the project its instructions note").not.toBeNull()
    const rulesPath = `${linked![1].replace(/\.md$/, "")}.md`
    await page.evaluate(
      ([file, text]) => (window.app.vault as unknown as { adapter: { write(path: string, data: string): Promise<void> } }).adapter.write(file, text),
      [rulesPath, RULES] as const,
    )
    const notices = await collectNotices(page)
    await showNote(page, PROJECT_PATH)
    const review = page.locator(".taskchute-proposal-confirm")
    const values = async () => ({
      project: bodyOf(path.join(vaultDir, PROJECT_PATH)),
      instructions: bodyOf(path.join(vaultDir, rulesPath)),
      taskMade: fs.existsSync(path.join(vaultDir, TASK_FOLDER, "Task A.md")),
      review: await review.locator("input").evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).dataset.field ?? "")),
      notices: await notices(),
      proposalLeft: fs.existsSync(session.proposalPath),
    })
    const before = await values()
    await page.screenshot({ path: testInfo.outputPath("project-1-cli-ended.png") })

    await proposeFromShell(page, session, testInfo, {
      target: { kind: "project", name: PROJECT }, tasks: [{ name: "Task A" }],
      update: { content: "Body from the shell", instructions: "Rules from the shell" },
    })
    await page.waitForTimeout(8_000)
    const proposed = await values()
    await page.screenshot({ path: testInfo.outputPath("project-2-proposed-from-shell.png") })
    if (proposed.review.includes("content")) {
      await review.locator('[data-field="content"]').check()
      await page.screenshot({ path: testInfo.outputPath("project-3-selected.png") })
      await review.locator("button.mod-cta").click()
      await expect(review).toHaveCount(0)
      await page.waitForTimeout(2_000)
    }
    const saved = await values()
    await page.screenshot({ path: testInfo.outputPath("project-4-end.png") })
    fs.writeFileSync(testInfo.outputPath("project-values.json"), JSON.stringify({ before, proposed, saved }, null, 2))

    expect(before).toMatchObject({ project: "My body", instructions: "My rules", taskMade: false, review: [] })
    expect.soft(proposed).toMatchObject({
      project: "My body", instructions: "My rules", taskMade: true, review: ["content", "instructions"],
    })
    expect.soft(saved).toMatchObject({ project: "Body from the shell", instructions: "My rules", review: [] })
  })
})
