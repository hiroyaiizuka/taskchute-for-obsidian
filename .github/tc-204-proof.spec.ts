import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Locator } from "@playwright/test"
import type { App } from "obsidian"
import type { TaskInstance } from "@/types"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID, TASK_FOLDER, aiRunLogStatuses, aiRuns, completedTaskPaths, enableAiTasks,
  openTaskChute, processAlive, readRunningTaskPaths, rowState, taskRow, todayKey,
} from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { NoonClock } from "../../helpers/noonClock"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

const task = TASK_FOLDER + "/Morning briefing.md"
const reasons = {
  working: "Its AI is still working in a past chat. Try again when it finishes.",
  asking: "A past chat is waiting for your answer.",
  unsent: "A message in a past chat was not sent yet.",
  idle: "",
}
const x11 = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()

// The fake keeps both turns in its private session, but only indexes the first prompt in Claude's file.
async function writeFakeTranscript(home: string, cwd: string, id: string) {
  const turns = await readJsonFile<{ sessionUpdate: string; content: { text: string } }[]>(
    join(home, ".fake-claude", "sessions", id + ".json"),
  )
  expect(turns.map(t => t.sessionUpdate)).toEqual(["user_message_chunk", "agent_message_chunk", "user_message_chunk", "agent_message_chunk"])
  const lines = turns.map(({ content }, i) => {
    const type = i % 2 === 0 ? "user" : "assistant"
    const message = type === "user" ? { role: type, content: content.text } : { role: type, id: "m" + i, content: [content] }
    return JSON.stringify({ type, uuid: "u" + i, parentUuid: i ? "u" + (i - 1) : null, cwd, message })
  })
  writeFileSync(join(home, ".claude", "projects", "e2e", id + ".jsonl"), lines.join("\n") + "\n")
}

for (const state of ["working", "asking", "unsent", "idle"] as const) {
  test("Play after continuing from history - " + state, async ({ obsidian, home }) => {
    test.setTimeout(100_000)
    const { page, vaultDir } = obsidian
    const candidate = process.env.EDITION === "candidate"
    const prefix = "evidence/" + process.env.EDITION + "-" + state
    const record = candidate && state === "working"
    const win = x11("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
    expect(win).toMatch(/^\d+$/)
    x11("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
    await page.setViewportSize({ width: 1440, height: 900 })
    const second: FakeStep[] = state === "asking" ? [{ ask: "Read the agenda" }]
      : state === "working" ? [reply("Checking the agenda."), "until-stopped"] : [reply("The meeting starts at ten.")]
    const agent = writeFakeAgent(home!, { turns: [[reply("The agenda is ready.")], second] })
    await enableAiTasks(page, agent.cli)
    await createNotes(page, {
      [task]: ['---', 'tags: [task]', 'target_date: "' + await todayKey(page) + '"', 'ai_task: true',
        'ai_task_host: claude', '---', '', '## Prompt', '', 'Prepare the agenda.', ''].join("\n"),
    })
    await openTaskChute(page)
    const row = taskRow(page, task)
    const play = row.locator(".play-stop-button")
    const tabs = page.locator(".ai-chat__open-tab")
    const input = page.locator(".ai-chat__input")
    const replies = page.locator(".ai-chat__reply")
    const back = page.locator(".ai-chat__back")
    const permission = page.locator(".ai-chat__card", { hasText: "Read the agenda" }).getByRole("button", { name: "Allow", exact: true })
    const prompts = () => agent.received().filter(e => e.method === "session/prompt").map(e => e.params.sessionId)
    const active = async () => (await aiRuns(page)).filter(r => ["starting", "running", "stopping"].includes(r.status))
    const timers = () => readRunningTaskPaths(vaultDir)
    const entries = () => completedTaskPaths(vaultDir)
    const trace: unknown[] = []
    async function snapshot(step: string) {
      const threads = await page.evaluate(path => {
        const app = window.app as unknown as { loadLocalStorage(k: string): { threads: { sessionId: string; task: string }[] } }
        return app.loadLocalStorage("taskchute-plus.ai-chat-threads")?.threads.filter(t => t.task === path).map(t => t.sessionId) ?? []
      }, task)
      const data = {
        step, row: await rowState(row), timers: await timers(), completed: await entries(), threads,
        active: await active(), tabs: await tabs.count(), starts: agent.starts().length,
        liveAgents: agent.received().filter(e => e.method === "started" && processAlive(Number(e.params.pid))).length,
        newSessions: agent.received().filter(e => e.method === "session/new").length,
        prompts: prompts(), notices: await page.locator(".notice:visible").allTextContents(),
      }
      trace.push(data)
      writeFileSync(prefix + ".json", JSON.stringify(trace, null, 2))
      return data
    }

    await play.click()
    await expect(replies).toHaveText("The agenda is ready.", { timeout: 20_000 })
    await expect.poll(timers).toEqual([task])
    await page.evaluate(() => {
      const ws = window.app.workspace as unknown as { rightSplit: { setSize(n: number): void }; leftSplit: { collapse(): void } }
      ws.leftSplit.collapse()
      ws.rightSplit.setSize(460)
    })
    await page.waitForTimeout(600)
    const original = prompts()[0]
    expect(original).toMatch(/^[a-f0-9-]{36}$/)
    const history = page.locator('.ai-chat__row[data-session="' + original + '"]')
    const origin = await page.evaluate(() => ({ x: window.screenX, y: window.screenY + window.outerHeight - window.innerHeight }))
    async function click(target: Locator) {
      if (!record) return target.click()
      await target.click({ trial: true })
      const box = (await target.boundingBox())!
      x11("mousemove", String(Math.round(origin.x + box.x + box.width / 2)), String(Math.round(origin.y + box.y + box.height / 2)))
      await page.waitForTimeout(380)
      x11("mousedown", "1")
      await page.waitForTimeout(140)
      x11("mouseup", "1")
      await page.waitForTimeout(650)
    }

    const video = record ? spawn("ffmpeg", ["-v", "error", "-f", "x11grab", "-draw_mouse", "1", "-framerate", "20",
      "-video_size", "1440x900", "-i", process.env.DISPLAY + "+0,0", "-c:v", "libx264", "-preset", "ultrafast",
      "-crf", "12", "-pix_fmt", "yuv420p", "tmp/play.mp4"], { stdio: ["pipe", "ignore", "inherit"] }) : null
    const closed = video && once(video, "close")
    try {
      if (record) await page.waitForTimeout(1500)
      await click(play)
      await expect.poll(() => rowState(row)).toBe("done")
      await expect.poll(() => aiRunLogStatuses(vaultDir)).toEqual({ [task]: "stopped" })
      await expect.poll(entries).toEqual([task])
      await expect.poll(timers).toEqual([])
      await snapshot("stopped")
      if (await tabs.count()) await click(tabs.locator(".ai-chat__open-tab-close"))
      await expect(tabs).toHaveCount(0)
      await click(row.locator(".settings-task-button"))
      await click(page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Reset to not started" }))
      await expect.poll(() => rowState(row)).toBe("idle")
      await expect.poll(entries).toEqual([])
      await click(page.locator(".ai-chat__list-tab", { hasText: "All" }))
      await click(history)
      await expect(replies).toHaveText("The agenda is ready.", { timeout: 20_000 })
      await snapshot("history")
      await click(input)
      await input.pressSequentially("What time is it?", { delay: record ? 70 : 0 })
      await input.press("Enter")
      await expect.poll(prompts).toEqual([original, original])
      if (state === "asking") await expect(permission).toBeVisible()
      else await expect(replies.last()).toHaveText(state === "working" ? "Checking the agenda." : "The meeting starts at ten.")
      if (state === "unsent") await input.fill("Keep this draft")
      if (state === "idle" || state === "unsent") await expect(page.locator(".ai-chat__working")).toHaveCount(0)
      if (state === "idle") await writeFakeTranscript(home!, vaultDir, String(original))
      if (record) await page.waitForTimeout(1000)
      await click(back)
      await expect(input).toBeHidden()
      await expect(page.locator(".notice:visible")).toHaveCount(0)
      const before = await snapshot("before-play")
      expect(before).toMatchObject({ row: "idle", timers: [], completed: [], threads: [original], tabs: 1, active: [{ taskPath: "" }] })
      await page.screenshot({ path: prefix + "-before.png" })
      await click(play)
      const refused = candidate && state !== "idle"
      if (refused) {
        await expect(page.locator(".notice", { hasText: '"Morning briefing" was not started. ' + reasons[state] })).toBeVisible()
        await expect(input).toBeVisible()
        if (state === "asking") await expect(permission).toBeVisible()
        if (state === "working") await expect(replies.last()).toHaveText("Checking the agenda.")
        if (state === "unsent") await expect(input).toHaveValue("Keep this draft")
      } else {
        await expect.poll(() => prompts().length, { timeout: 20_000 }).toBe(3)
        await expect(replies).toHaveText("The agenda is ready.")
        await expect.poll(timers).toEqual([task])
        await expect(page.locator(".notice:visible")).toHaveCount(0)
      }
      await page.waitForTimeout(1500)
      const after = await snapshot("after-play")
      await page.screenshot({ path: prefix + "-after.png" })
      expect(after.starts - before.starts).toBe(refused ? 0 : 1)
      expect(after.newSessions - before.newSessions).toBe(refused ? 0 : 1)
      expect(after.completed).toEqual([])
      expect(after.tabs).toBe(candidate ? 1 : 2)
      expect(after.liveAgents).toBe(candidate ? 1 : 2)
      if (refused) {
        expect(after).toMatchObject({ row: "idle", timers: [], active: before.active, threads: [original], prompts: before.prompts })
        expect(agent.answers()).toEqual([])
      } else {
        expect(after.row).toBe("running")
        expect(after.active.map(r => r.taskPath).sort()).toEqual(candidate ? [task] : ["", task])
        expect(after.timers).toEqual([task])
        expect(after.prompts[2]).not.toBe(original)
        expect(after.threads).toEqual([original, after.prompts[2]])
        if (candidate) {
          await back.click()
          await history.click()
          await expect(replies).toHaveText(["The agenda is ready.", "The meeting starts at ten."])
          await expect(page.locator(".ai-chat__user-text").last()).toHaveText("What time is it?")
          await expect(tabs).toHaveCount(2)
          const restored = await snapshot("original-reopened")
          expect(restored.prompts).toEqual(after.prompts)
          expect(restored.starts).toBe(after.starts)
          expect(restored.timers).toEqual([task])
          await page.screenshot({ path: prefix + "-restored.png" })
        }
      }
    } catch (error) {
      await snapshot("failure")
      await page.screenshot({ path: prefix + "-failure.png" })
      throw error
    } finally {
      if (video && closed) {
        video.stdin.end("q")
        expect((await closed)[0]).toBe(0)
      }
    }
  })
}

const timedCases = ["recover-working", "recover-idle", "stopped-idle"] as const
for (const mode of process.env.EDITION === "candidate" ? timedCases : []) {
  test("Play on a duplicate with a timed chat - " + mode, async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const recovering = mode !== "stopped-idle"
    const clock = new NoonClock()
    const { vaultDir } = obsidian
    let { page } = obsidian
    await clock.set(page)
    const day = await todayKey(page)
    const agent = writeFakeAgent(home!, { turns: [
      recovering ? [reply("Starting."), "until-stopped"] : [reply("Starting.")],
      mode === "recover-working" ? [reply("Checking."), "until-stopped"] : [reply("Ready.")],
    ] })
    await enableAiTasks(page, agent.cli)
    await createNotes(page, {
      [task]: ['---', 'tags: [task]', 'target_date: "' + day + '"', 'ai_task: true',
        'ai_task_host: claude', '---', '', '## Prompt', '', 'Prepare the agenda.', ''].join("\n"),
    })
    await openTaskChute(page)
    const folder = join(vaultDir, "TaskChute", "Logs")
    const timers = async () => (await readJsonFile<{ instanceId: string; startTime: string }[]>(join(folder, "running-task.json")))
      .map(({ instanceId, startTime }) => ({ instanceId, startTime }))
    const prompts = () => agent.received().filter(e => e.method === "session/prompt").map(e => e.params.sessionId)
    const prefix = "evidence/candidate-" + mode
    const play = taskRow(page, task).locator(".play-stop-button")
    await play.click()
    await expect(page.locator(".ai-chat__reply")).toHaveText("Starting.", { timeout: 20_000 })
    await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([task])
    const original = await timers()
    if (recovering) {
      await obsidian.reopen()
      page = obsidian.page
      await clock.set(page, { minutes: 5 })
      await enableAiTasks(page, agent.cli)
      await openTaskChute(page)
      await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: task, status: "interrupted" }])
      await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
      await page.locator(".ai-chat__row[data-run]", { hasText: "Morning briefing" }).click()
      await page.getByRole("button", { name: "Continue", exact: true }).click()
    } else {
      await play.click()
      await expect.poll(() => rowState(taskRow(page, task))).toBe("done")
      await expect.poll(timers).toEqual([])
      await clock.set(page, { minutes: 5 })
      const input = page.locator(".ai-chat__input")
      await input.fill("Continue the briefing")
      await input.press("Enter")
    }
    const working = mode === "recover-working"
    await expect(page.locator(".ai-chat__reply").last()).toHaveText(working ? "Checking." : "Ready.", { timeout: 20_000 })
    await expect(page.locator(".ai-chat__working")).toHaveCount(working ? 1 : 0)
    await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([task])
    expect(prompts()).toEqual([prompts()[0], prompts()[0]])
    const before = await timers()
    if (recovering) expect(before).toEqual(original)
    else expect(before[0].startTime).not.toBe(original[0].startTime)
    const rows = page.locator('.task-item[data-task-path="' + task + '"]')
    await rows.filter({ has: page.locator(".play-stop-button.stop") }).locator(".settings-task-button").click()
    await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Duplicate task" }).click()
    const copy = page.locator('.task-item:not(.completed)[data-task-path="' + task + '"]:has(.play-stop-button:not(.stop))')
    await expect(copy).toHaveCount(1)
    const copyId = await copy.getAttribute("data-instance-id")
    const starts = agent.starts().length
    const replyAt = await page.evaluate(() => Date.now())
    await clock.set(page, { minutes: 60 })
    const pressedAt = await page.evaluate(() => Date.now())
    await copy.locator(".play-stop-button").click()
    await page.waitForTimeout(2000)
    const after = await timers()
    const runningRows = await rows.filter({ has: page.locator(".play-stop-button.stop") }).count()
    const active = (await aiRuns(page)).filter(r => r.status === "running")
    const completed = await completedTaskPaths(vaultDir)
    type Entry = { instanceId: string; startTime: string; stopTime: string; durationSec: number }
    const records = completed.length ? (await readJsonFile<{ taskExecutions: Record<string, Entry[]> }>(
      join(folder, day.slice(0, 7) + "-tasks.json"),
    )).taskExecutions[day].map(({ instanceId, startTime, stopTime, durationSec }) => ({ instanceId, startTime, stopTime, durationSec })) : []
    const added = agent.starts().length - starts
    writeFileSync(prefix + ".json", JSON.stringify({ original, before, after, copyId, runningRows, active, added,
      prompts: prompts(), records, replyObservedBy: working ? null : replyAt, pressedAt }, null, 2))
    expect(active).toEqual([{ taskPath: task, status: "running" }])
    expect(runningRows).toBe(recovering ? 2 : 1)
    expect(after).toHaveLength(runningRows)
    expect(after.map(t => t.instanceId)).toContain(copyId)
    expect(added).toBe(recovering ? 0 : 1)
    if (recovering) {
      expect(after).toContainEqual(before[0])
      expect(records).toEqual([])
      expect(prompts()).toHaveLength(2)
    } else {
      const ended = records.find(r => r.instanceId === before[0].instanceId)!
      const stop = Date.parse(day + "T" + ended.stopTime)
      expect(Math.abs(stop - pressedAt)).toBeLessThan(3000)
      expect(stop - replyAt).toBeGreaterThan(54 * 60_000)
      expect(prompts()).toHaveLength(3)
      expect(prompts()[2]).not.toBe(prompts()[0])
    }
  })
}

for (const scenario of ["working", "draft", "share", "reload"] as const) {
  const reload = scenario === "reload"
  const title = reload ? "Remeasure once while the list reloads during folder approval" : "Remeasure the completed row twice - " + scenario
  test(title, async ({ obsidian, home }) => {
    test.setTimeout(100_000)
    const { page, vaultDir } = obsidian
    const prefix = "evidence/" + process.env.EDITION + "-remeasure-" + scenario
    const past = scenario === "working" || scenario === "draft"
    const guarded = process.env.EDITION === "candidate" && past
    const agent = writeFakeAgent(home!, { turns: [[reply("Agenda ready.")], [reply("Checking details."), "until-stopped"]] })
    await page.setViewportSize({ width: 1440, height: 900 })
    await enableAiTasks(page, agent.cli)
    const day = await todayKey(page)
    await createNotes(page, {
      [task]: ['---', 'tags: [task]', 'target_date: "' + day + '"', 'ai_task: true',
        'ai_task_host: claude', '---', '', '## Prompt', '', 'Prepare the agenda.', ''].join("\n"),
    })
    await openTaskChute(page)
    const rows = page.locator('.taskchute-view-root .task-item[data-task-path="' + task + '"]')
    const done = rows.locator(".play-stop-button", { hasText: "☑" })
    const input = page.locator(".ai-chat__input")
    const replies = page.locator(".ai-chat__reply")
    const back = page.locator(".ai-chat__back")
    const prompts = () => agent.received().filter(e => e.method === "session/prompt").map(e => e.params.sessionId)
    const logs = join(vaultDir, "TaskChute", "Logs")
    const month = day.slice(0, 7)
    const trace: unknown[] = []
    type Copy = { instanceId: string; originalPath: string }
    type Entry = { instanceId: string; startTime: string; stopTime: string }
    async function sample(step: string) {
      const stateFile = join(logs, month + "-state.json")
      const state = existsSync(stateFile)
        ? await readJsonFile<{ days: Record<string, { duplicatedInstances?: Copy[] }> }>(stateFile) : null
      const log = await readJsonFile<{ taskExecutions: Record<string, Entry[]> }>(join(logs, month + "-tasks.json"))
      const timers = await readJsonFile<{ instanceId: string }[]>(join(logs, "running-task.json"))
      const data = {
        step,
        displayed: await rows.evaluateAll(nodes => nodes.map(el => ({
          id: el.getAttribute("data-instance-id"),
          state: el.classList.contains("completed") ? "done" : el.querySelector(".play-stop-button.stop") ? "running" : "idle",
        }))),
        statePresent: !!state,
        copies: (state?.days[day]?.duplicatedInstances ?? []).filter(c => c.originalPath === task).map(c => c.instanceId).sort(),
        timers: timers.map(t => t.instanceId).sort(),
        completed: log.taskExecutions[day].map(({ instanceId, startTime, stopTime }) => ({ instanceId, startTime, stopTime })),
        active: (await aiRuns(page)).filter(r => r.status === "running"),
        starts: agent.starts().length, prompts: prompts(), tabs: await page.locator(".ai-chat__open-tab").count(),
        draft: await input.isVisible() ? await input.inputValue() : null,
        replies: await page.locator(".ai-chat__reply:visible").allTextContents(),
        notices: await page.locator(".notice:visible").allTextContents(),
      }
      trace.push(data)
      writeFileSync(prefix + ".json", JSON.stringify(trace, null, 2))
      return data
    }

    const play = rows.locator(".play-stop-button")
    await play.click()
    await expect(replies).toHaveText("Agenda ready.", { timeout: 20_000 })
    const original = prompts()[0]
    expect(original).toMatch(/^[a-f0-9-]{36}$/)
    await play.click()
    await expect(done).toBeVisible()
    await expect.poll(() => aiRunLogStatuses(vaultDir)).toEqual({ [task]: "stopped" })
    await expect.poll(() => completedTaskPaths(vaultDir)).toEqual([task])
    await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([])
    if (await page.locator(".ai-chat__open-tab").count()) await page.locator(".ai-chat__open-tab-close").click()
    await expect(page.locator(".ai-chat__open-tab")).toHaveCount(0)
    const stopped = await sample("stopped")
    expect(stopped.copies).toEqual([])
    const draft = "Keep my agenda notes"
    async function openOriginal() {
      await page.locator(".ai-chat__list-tab", { hasText: "All" }).click()
      await page.locator('.ai-chat__row[data-session="' + original + '"]').click()
      await expect(replies).toHaveText("Agenda ready.")
      if (scenario === "working") {
        await input.fill("Check details")
        await input.press("Enter")
        await expect(replies.last()).toHaveText("Checking details.")
        expect(prompts()).toEqual([original, original])
      } else await input.fill(draft)
    }

    const folder = reload ? mkdtempSync(join(home!, "briefing-")) : undefined
    type TaskLeaf = { view: { taskInstances: TaskInstance[] } }
    if (folder) {
      await page.evaluate(async ([path, cwd]) => {
        const app = window.app as unknown as App
        await app.fileManager.processFrontMatter(app.vault.getFileByPath(path)!, fm => { fm.ai_task_cwd = cwd })
      }, [task, folder])
      await page.waitForFunction(([path, cwd]) => {
        const { view } = window.app.workspace.getLeavesOfType("taskchute-view")[0] as TaskLeaf
        return view.taskInstances.some(row => row.task.path === path && row.state === "done" && row.task.frontmatter?.ai_task_cwd === cwd)
      }, [task, folder])
    }
    if (past) await openOriginal()
    const reason = reasons[scenario === "working" ? "working" : "unsent"]
    const notice = page.locator(".notice", { hasText: reason })
    for (const attempt of reload ? [1] : [1, 2]) {
      if (scenario === "share" && attempt === 2) {
        await back.click()
        await openOriginal()
      }
      if (past) {
        await back.click()
        await expect(input).toBeHidden()
      }
      await expect(page.locator(".notice:visible")).toHaveCount(0, { timeout: 15_000 })
      const before = await sample("before-" + attempt)
      if (attempt === 1) await page.screenshot({ path: prefix + "-before.png" })
      await done.click()
      if (folder) {
        const dialog = page.locator(".modal-container .taskchute-confirm-modal")
        await expect(dialog).toContainText(folder)
        const sourceId = stopped.displayed[0].id
        const other = TASK_FOLDER + "/Inbox review.md"
        const reloaded = await page.evaluateHandle(([id, path]) => {
          const { view } = window.app.workspace.getLeavesOfType("taskchute-view")[0] as TaskLeaf
          const source = view.taskInstances.find(row => row.instanceId === id && row.state === "done")
          if (!source) throw new Error("Missing completed row at approval")
          return () => view.taskInstances.some(row => row.task.path === path) &&
            view.taskInstances.some(row => row !== source && row.instanceId === id && row.state === "done" &&
              row.task.file === source.task.file && row.date === source.date)
        }, [sourceId, other])
        writeFileSync(join(vaultDir, other), ['---', 'tags: [task]', 'target_date: "' + day + '"',
          'ai_task: true', 'ai_task_host: claude', '---', ''].join("\n"), { flag: "wx" })
        await expect.poll(() => reloaded.evaluate(check => check()), { timeout: 15_000 }).toBe(true)
        await expect(taskRow(page, other)).toBeVisible()
        await expect(dialog).toBeVisible()
        const pending = await sample("same-completion-reloaded-during-approval")
        expect(pending.completed).toEqual(stopped.completed)
        expect(pending.starts).toBe(before.starts)
        expect(pending.prompts).toEqual(before.prompts)
        expect(pending.timers).toEqual([])
        expect(pending.copies).toHaveLength(process.env.EDITION === "candidate" ? 0 : 1)
        await dialog.getByRole("button", { name: "Allow this folder" }).click()
      }
      if (guarded) {
        await expect(notice).toBeVisible()
        await expect(input).toBeVisible()
        if (scenario === "working") await expect(replies.last()).toHaveText("Checking details.")
        else await expect(input).toHaveValue(draft)
      } else {
        await expect.poll(() => readRunningTaskPaths(vaultDir)).toHaveLength(attempt)
        if (attempt === 1) await expect.poll(() => prompts().length).toBe(before.prompts.length + 1)
        await expect(page.locator(".notice:visible")).toHaveCount(0, { timeout: 15_000 })
      }
      await page.waitForTimeout(1000)
      const after = await sample("after-" + attempt)
      if (attempt === 2 || reload) await page.screenshot({ path: prefix + "-after.png" })
      const extra = guarded || attempt === 2 ? 0 : 1
      expect(after.starts - before.starts).toBe(extra)
      expect(after.prompts.slice(0, before.prompts.length)).toEqual(before.prompts)
      expect(after.prompts).toHaveLength(before.prompts.length + extra)
      expect(after.completed).toEqual(stopped.completed)
      expect(after.copies).toHaveLength(guarded ? 0 : attempt)
      expect(after.timers).toEqual(after.copies)
      expect(after.displayed.filter(r => r.state === "running").map(r => r.id).sort()).toEqual(after.copies)
      expect(after.displayed.filter(r => r.state !== "running")).toEqual(stopped.displayed)
      if (guarded) {
        expect(after.active).toEqual(before.active)
        expect(after.tabs).toBe(1)
      }
      if (folder) {
        expect(agent.starts().at(-1)?.cwd).toBe(folder)
        expect(after.prompts.at(-1)).not.toBe(original)
      }
      if (!past) {
        expect(after.active).toEqual([{ taskPath: task, status: "running" }])
        if (attempt === 2) expect(after.draft).toBe(draft)
      }
    }
    const final = await sample("before-reopen")
    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(page)
    await expect(done).toBeVisible()
    await expect(rows.locator(".play-stop-button.stop")).toHaveCount(final.timers.length)
    await page.waitForTimeout(1000)
    const reloaded = await sample("reopened")
    await page.screenshot({ path: prefix + "-reopened.png" })
    expect(reloaded.copies).toEqual(final.copies)
    expect(reloaded.timers).toEqual(final.timers)
    expect(reloaded.completed).toEqual(stopped.completed)
    expect(reloaded.displayed).toHaveLength(final.displayed.length)
    expect(reloaded.displayed).toEqual(expect.arrayContaining(final.displayed))
    expect(reloaded.prompts).toEqual(final.prompts)
    expect(reloaded.starts).toBe(final.starts)
    expect(reloaded.active).toEqual(final.active)
    if (guarded || scenario === "share") {
      expect(reloaded.replies[0]).toBe("Agenda ready.")
      if (scenario === "working") expect(reloaded.replies.at(-1)).toBe("Checking details.")
      else expect(reloaded.draft).toBe(draft)
    }
  })
}
