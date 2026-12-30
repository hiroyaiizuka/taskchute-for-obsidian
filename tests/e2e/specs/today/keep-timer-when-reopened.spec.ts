import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import {
  SKIP_TASK_ID_CHECKS,
  STARTUP_ID_SENTINEL_SEED,
  checkTaskId,
  extractNoteTaskIds,
  readDayExecutions,
  readRunningTimers,
  recordObservation,
  stripChromiumBlockedBeforeUnloadError,
  waitForStartupTaskIdsToFinish,
} from "../../helpers/tc554"
import { createNotes } from "../../helpers/vault"

// PR #554 operations 2 & 3:
// - Op 2: start a note without an ID, close and reopen Obsidian, then stop:
//   still one running row after reopening, and stopping logs one run with the note's taskId.
// - Op 3: start a note without an ID, press stop and close Obsidian right away:
//   one completed run in today's log and no leftover running row after reopening.
//   A forced kill right after stop is also recorded (observation only).

test.describe("Keep a timer and its completion across closing and reopening Obsidian", () => {
  test.use({ seedVault: STARTUP_ID_SENTINEL_SEED })

  test("reopening Obsidian on a running note without an ID keeps one running row and logs one run", async ({
    obsidian,
  }, testInfo) => {
    test.setTimeout(180_000)
    await waitForStartupTaskIdsToFinish(obsidian.page, obsidian.vaultDir)
    const today = await todayKey(obsidian.page)
    const taskPath = `${TASK_FOLDER}/Morning summary.md`
    const fullPath = path.join(obsidian.vaultDir, taskPath)

    await createNotes(obsidian.page, {
      [taskPath]: `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n`,
    })
    await openTaskChute(obsidian.page)
    expect(extractNoteTaskIds(fs.readFileSync(fullPath, "utf8"))).toEqual([])

    const firstRow = taskRow(obsidian.page, taskPath)
    await firstRow.locator(".play-stop-button").click()
    await expect.poll(() => rowState(firstRow)).toBe("running")
    await expect.poll(async () => (await readRunningTimers(obsidian.vaultDir)).length).toBe(1)

    let idBeforeReopen: string | undefined
    await checkTaskId(testInfo, "op2: note receives one taskId and timer records noteId before reopen", async () => {
      await expect
        .poll(() => extractNoteTaskIds(fs.readFileSync(fullPath, "utf8")).length)
        .toBe(1)
      ;[idBeforeReopen] = extractNoteTaskIds(fs.readFileSync(fullPath, "utf8"))
      expect(idBeforeReopen).toMatch(/^tc-task-/)
      await expect
        .poll(async () => {
          const timers = await readRunningTimers(obsidian.vaultDir)
          return timers[0]?.noteId ?? timers[0]?.taskId
        })
        .toBe(idBeforeReopen)
    })

    // 比較の時も、ID へ移し終わるのを待ってから閉じる（合否には使わない）
    if (SKIP_TASK_ID_CHECKS) await obsidian.page.waitForTimeout(5_000)
    await obsidian.reopen()
    stripChromiumBlockedBeforeUnloadError(obsidian.errors, testInfo)
    const { page, vaultDir } = obsidian
    await openTaskChute(page)

    const rowsForTask = page.locator(`.taskchute-view-root .task-item[data-task-path="${taskPath}"]`)
    const runningButtons = page.locator(".taskchute-view-root .task-item .play-stop-button.stop")
    await expect.poll(() => rowState(taskRow(page, taskPath)), { timeout: 20_000 }).toBe("running")
    await expect(rowsForTask).toHaveCount(1)
    await expect(runningButtons).toHaveCount(1)

    await taskRow(page, taskPath).locator(".play-stop-button").click()
    await expect.poll(() => rowState(taskRow(page, taskPath))).toBe("done")
    await expect(rowsForTask).toHaveCount(1)
    await expect(runningButtons).toHaveCount(0)

    await expect.poll(async () => (await readRunningTimers(vaultDir)).length).toBe(0)
    await expect.poll(async () => (await readDayExecutions(vaultDir, today)).length).toBe(1)
    const [logged] = await readDayExecutions(vaultDir, today)
    expect(logged.taskPath).toBe(taskPath)

    const noteIdsAfterReopen = extractNoteTaskIds(fs.readFileSync(fullPath, "utf8"))
    await checkTaskId(testInfo, "op2: completed log taskId matches the note's single taskId", () => {
      expect(noteIdsAfterReopen).toEqual([idBeforeReopen])
      expect(logged.taskId).toBe(idBeforeReopen)
    })

    await recordObservation(testInfo, "op2-summary", {
      op: 2,
      noteIdsAfterReopen,
      loggedTaskId: logged.taskId ?? null,
    })
  })

  test("closing Obsidian right after stopping logs one completed run and leaves no running row", async ({
    obsidian,
  }, testInfo) => {
    test.setTimeout(180_000)
    await waitForStartupTaskIdsToFinish(obsidian.page, obsidian.vaultDir)
    const today = await todayKey(obsidian.page)
    const normalPath = `${TASK_FOLDER}/Quick finish.md`
    const normalDisk = path.join(obsidian.vaultDir, normalPath)

    await createNotes(obsidian.page, {
      [normalPath]: `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n`,
    })
    await openTaskChute(obsidian.page)
    expect(extractNoteTaskIds(fs.readFileSync(normalDisk, "utf8"))).toEqual([])

    const row = taskRow(obsidian.page, normalPath)
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row)).toBe("running")
    await expect.poll(async () => (await readRunningTimers(obsidian.vaultDir)).length).toBe(1)

    // Press stop and close Obsidian immediately without waiting for the UI or disk to settle.
    await row.locator(".play-stop-button").click()
    await obsidian.reopen()
    stripChromiumBlockedBeforeUnloadError(obsidian.errors, testInfo)

    await openTaskChute(obsidian.page)
    await expect
      .poll(() => rowState(taskRow(obsidian.page, normalPath)), { timeout: 20_000 })
      .toBe("done")
    await expect(
      obsidian.page.locator(`.taskchute-view-root .task-item[data-task-path="${normalPath}"]`),
    ).toHaveCount(1)
    await expect(
      obsidian.page.locator(".taskchute-view-root .task-item .play-stop-button.stop"),
    ).toHaveCount(0)
    await expect.poll(() => readRunningTimers(obsidian.vaultDir)).toEqual([])
    await expect
      .poll(async () => {
        const runs = await readDayExecutions(obsidian.vaultDir, today)
        return runs.filter((entry) => entry.taskPath === normalPath).length
      })
      .toBe(1)
  })

  test("records what remains when Obsidian is force-killed right after stopping (observation only)", async ({
    obsidian,
  }, testInfo) => {
    test.setTimeout(180_000)
    await waitForStartupTaskIdsToFinish(obsidian.page, obsidian.vaultDir)
    const today = await todayKey(obsidian.page)
    const killedPath = `${TASK_FOLDER}/Killed finish.md`
    const killedDisk = path.join(obsidian.vaultDir, killedPath)

    await createNotes(obsidian.page, {
      [killedPath]: `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n`,
    })
    await openTaskChute(obsidian.page)
    expect(extractNoteTaskIds(fs.readFileSync(killedDisk, "utf8"))).toEqual([])

    const killedRow = taskRow(obsidian.page, killedPath)
    await expect(killedRow).toBeVisible()
    await killedRow.locator(".play-stop-button").click()
    await expect.poll(() => rowState(killedRow)).toBe("running")
    await expect.poll(async () => (await readRunningTimers(obsidian.vaultDir)).length).toBe(1)

    await killedRow.locator(".play-stop-button").click()
    await obsidian.reopen({ killed: true })
    stripChromiumBlockedBeforeUnloadError(obsidian.errors, testInfo)

    await openTaskChute(obsidian.page)
    await expect(taskRow(obsidian.page, killedPath)).toBeVisible({ timeout: 20_000 })
    await obsidian.page.evaluate(async () => {
      const leaf = window.app.workspace.getLeavesOfType("taskchute-view")[0] as {
        view: { taskReloadCoordinator: { settled(): Promise<void> } }
      }
      await leaf.view.taskReloadCoordinator.settled()
    })
    await obsidian.page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as {
        dayStateService?: { isCurrent?: (monthKey: string) => Promise<boolean> }
      }
      const d = new Date()
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
      await plugin.dayStateService?.isCurrent?.(month)
    }, PLUGIN_ID)

    const killedState = await rowState(taskRow(obsidian.page, killedPath))
    const leftoverTimers = await readRunningTimers(obsidian.vaultDir)
    const killedRuns = (await readDayExecutions(obsidian.vaultDir, today)).filter(
      (entry) => entry.taskPath === killedPath,
    )
    await recordObservation(testInfo, "op3-killed-after-stop", {
      op: 3,
      variant: "killed",
      rowStateAfterReopen: killedState,
      runningTimerPaths: leftoverTimers.map((t) => t.taskPath),
      loggedRunCount: killedRuns.length,
    })
  })
})
