import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { NoonClock } from "../../helpers/noonClock"
import {
  SKIP_TASK_ID_CHECKS,
  STARTUP_ID_SENTINEL_SEED,
  checkTaskId,
  dragRowOntoRow,
  dragRowToSlotHeader,
  extractNoteTaskIds,
  mutateMonthStateOutsideNow,
  readDayExecutions,
  readMonthlyState,
  readRunningTimers,
  recordObservation,
  stripChromiumBlockedBeforeUnloadError,
  waitForStartupTaskIdsToFinish,
  waitForTaskListSettled,
} from "../../helpers/tc554"
import { createNotes } from "../../helpers/vault"

// PR #554 operations 4, 5, 6 and 7:
// - Op 4: replace a timed note inside and outside Obsidian -> two separate rows,
//   stopping logs only the original task, and the new note is untouched.
// - Op 5: recipe checks and manual order on a note without an ID survive start and reopen.
// - Op 6 (x3): external <month>-state.json edit right after start preserves both sides.
// - Op 7 (x3 + case-only observation): rename a replaced note without an ID right
//   after an external slot edit -> the renamed row lands in the external slot.

const RECIPE_PATH = "TaskChute/Recipes/Release checklist.md"

/**
 * Exact output of `new RecipeDocumentCodec().stringify(undefined, ...)` in
 * `src/features/recipe/services/RecipeDocumentCodec.ts` (all 4 `SECTION_NAMES`
 * marker pairs: `goal`, `checklist`, `quality-checklist`, `constraints`).
 */
export function recipeMarkdown(): string {
  return [
    "---",
    "taskchute_recipe: true",
    "taskchute_recipe_version: 2",
    'title: "Release checklist"',
    "---",
    "",
    "<!-- taskchute-recipe:goal:start -->",
    "## 完了基準",
    "",
    "Ship the release note",
    "<!-- taskchute-recipe:goal:end -->",
    "",
    "<!-- taskchute-recipe:checklist:start -->",
    "## 手順チェックリスト",
    "",
    "- [ ] Open draft <!-- taskchute-step-id: step-1 -->",
    "- [ ] Check links <!-- taskchute-step-id: step-2 -->",
    "- [ ] Send note <!-- taskchute-step-id: step-3 -->",
    "<!-- taskchute-recipe:checklist:end -->",
    "",
    "<!-- taskchute-recipe:quality-checklist:start -->",
    "## 品質基準チェックリスト",
    "",
    "<!-- taskchute-recipe:quality-checklist:end -->",
    "",
    "<!-- taskchute-recipe:constraints:start -->",
    "## 制約・ルール",
    "",
    "<!-- taskchute-recipe:constraints:end -->",
    "",
  ].join("\n")
}

async function configurePlugin(
  page: Page,
  options: { recipes?: boolean; dayComments?: boolean },
): Promise<void> {
  await page.evaluate(
    async ([id, opts]) => {
      const plugin = window.app.plugins.plugins[id] as {
        settings: Record<string, unknown>
        saveSettings(): Promise<void>
      }
      if (opts.recipes) plugin.settings.recipeFeatureEnabled = true
      if (opts.dayComments) plugin.settings.dayCommentsEnabled = true
      plugin.settings.useOrderBasedSort = true
      await plugin.saveSettings()
    },
    [PLUGIN_ID, options] as const,
  )
}

async function rowStatesForPath(page: Page, taskPath: string): Promise<string[]> {
  return page
    .locator(`.taskchute-view-root .task-item[data-task-path="${taskPath}"]`)
    .evaluateAll((els) =>
      els
        .map((el) => {
          if (el.classList.contains("completed")) return "done"
          if (el.querySelector(".play-stop-button")?.classList.contains("stop")) return "running"
          return "idle"
        })
        .sort(),
    )
}

async function orderedTaskPathsInSlot(page: Page, slot: string): Promise<string[]> {
  return page
    .locator(`.taskchute-view-root .task-item[data-slot="${slot}"]`)
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-task-path") ?? ""))
}

async function readRecipeStepsInPopover(
  page: Page,
  taskPath: string,
): Promise<Array<{ text: string; checked: boolean }>> {
  await taskRow(page, taskPath).locator(".recipe-task-badge").click()
  const popover = page.locator(".recipe-run-popover")
  await expect(popover).toBeVisible()
  const steps = await popover.locator(".recipe-run-step").evaluateAll((els) =>
    els.map((step) => ({
      text: step.querySelector(".recipe-run-step-text")?.textContent?.trim() ?? "",
      checked: Boolean(step.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked),
    })),
  )
  await page.keyboard.press("Escape")
  await expect(popover).toHaveCount(0)
  return steps
}

async function resetTaskViaMenu(page: Page, taskPath: string): Promise<void> {
  await taskRow(page, taskPath).locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Reset to not started" }).click()
}

/** Offsets in days from the runner's calendar date to the 15th of the current month. */
async function daysToMidMonth(page: Page): Promise<number> {
  return page.evaluate(() => 15 - new Date().getDate())
}

test.describe("Keep a timer, checks, order and time slot with the note they belong to", () => {
  test.use({ seedVault: STARTUP_ID_SENTINEL_SEED })

  for (const where of ["inside Obsidian", "outside Obsidian"] as const) {
    test(`replacing a timed note ${where} shows the timer and the new note as separate rows and logs only the timed task`, async ({
      obsidian,
    }, testInfo) => {
      const { page, vaultDir } = obsidian
      await waitForStartupTaskIdsToFinish(page, vaultDir)
      const today = await todayKey(page)
      const taskPath = `${TASK_FOLDER}/Shared call.md`
      const fullPath = path.join(vaultDir, taskPath)
      const originalContent = `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n\n# Original task\n`
      const replacementContent = `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n\n# Replacement task\n`

      await createNotes(page, { [taskPath]: originalContent })
      await openTaskChute(page)
      expect(extractNoteTaskIds(fs.readFileSync(fullPath, "utf8"))).toEqual([])

      await taskRow(page, taskPath).locator(".play-stop-button").click()
      await expect.poll(() => rowState(taskRow(page, taskPath))).toBe("running")
      await expect.poll(async () => (await readRunningTimers(vaultDir)).length).toBe(1)

      let originalId: string | undefined
      await checkTaskId(testInfo, `op4 (${where}): original note gets one taskId on start`, async () => {
        await expect.poll(() => extractNoteTaskIds(fs.readFileSync(fullPath, "utf8")).length).toBe(1)
        ;[originalId] = extractNoteTaskIds(fs.readFileSync(fullPath, "utf8"))
      })
      // 比較の時も、ID へ移し終わるのを待ってから置き換える（合否には使わない）
      if (SKIP_TASK_ID_CHECKS) await page.waitForTimeout(5_000)

      await page.evaluate((target) => {
        interface EventRecord {
          source: string
          event: string
          path: string
          oldPath?: string
          cachedTaskId?: unknown
        }
        const log: EventRecord[] = []
        ;(window as unknown as { tc554Events: EventRecord[] }).tc554Events = log
        const app = window.app as unknown as {
          vault: {
            on(name: string, fn: (file: { path: string }, old?: string) => void): void
          }
          metadataCache: {
            on(
              name: string,
              fn: (file: { path: string }, data?: unknown, cache?: { frontmatter?: Record<string, unknown> }) => void,
            ): void
          }
        }
        for (const name of ["create", "modify", "delete", "rename"]) {
          app.vault.on(name, (file, oldPath) => {
            if (file?.path === target || oldPath === target) {
              log.push({ source: "vault", event: name, path: file.path, oldPath })
            }
          })
        }
        app.metadataCache.on("deleted", (file, prevCache) => {
          if (file?.path === target) {
            const fm = (prevCache as { frontmatter?: Record<string, unknown> } | undefined)?.frontmatter
            log.push({ source: "metadataCache", event: "deleted", path: file.path, cachedTaskId: fm?.taskId ?? null })
          }
        })
        app.metadataCache.on("changed", (file, _data, cache) => {
          if (file?.path === target) {
            log.push({ source: "metadataCache", event: "changed", path: file.path, cachedTaskId: cache?.frontmatter?.taskId ?? null })
          }
        })
      }, taskPath)

      if (where === "inside Obsidian") {
        await page.evaluate(
          async ([target, content]) => {
            const vault = window.app.vault as unknown as {
              getAbstractFileByPath(p: string): unknown
              delete(file: unknown): Promise<void>
              create(p: string, data: string): Promise<unknown>
            }
            const existing = vault.getAbstractFileByPath(target)
            if (!existing) throw new Error(`Missing ${target}`)
            await vault.delete(existing)
            await vault.create(target, content)
          },
          [taskPath, replacementContent] as const,
        )
      } else {
        fs.unlinkSync(fullPath)
        await page.waitForFunction(
          (target) => !(window.app.vault as unknown as { getAbstractFileByPath(p: string): unknown }).getAbstractFileByPath(target),
          taskPath,
        )
        fs.writeFileSync(fullPath, replacementContent)
      }

      await expect.poll(() => rowStatesForPath(page, taskPath), { timeout: 15_000 }).toEqual(["idle", "running"])

      const runningStop = page
        .locator(`.taskchute-view-root .task-item[data-task-path="${taskPath}"] .play-stop-button.stop`)
        .first()
      await runningStop.click()

      await expect.poll(() => rowStatesForPath(page, taskPath)).toEqual(["done", "idle"])
      await expect.poll(async () => (await readRunningTimers(vaultDir)).length).toBe(0)
      await expect.poll(async () => (await readDayExecutions(vaultDir, today)).length).toBe(1)
      const executions = await readDayExecutions(vaultDir, today)
      expect(executions).toHaveLength(1)
      await checkTaskId(testInfo, `op4 (${where}): completed log entry carries original taskId`, () => {
        expect(executions[0].taskId).toBe(originalId)
      })
      expect(fs.readFileSync(fullPath, "utf8")).toBe(replacementContent)

      const observedEvents = await page.evaluate(
        () => (window as unknown as { tc554Events: unknown[] }).tc554Events,
      )
      await recordObservation(testInfo, `op4-events-${where.replace(/\s+/g, "-")}`, {
        op: 4,
        where,
        events: observedEvents,
      })
    })
  }

  test("recipe checks and manual row order on a note without an ID stay after starting its timer and reopening Obsidian", async ({
    obsidian,
  }, testInfo) => {
    test.setTimeout(180_000)
    await waitForStartupTaskIdsToFinish(obsidian.page, obsidian.vaultDir)
    const clock = new NoonClock()
    await clock.set(obsidian.page)
    await configurePlugin(obsidian.page, { recipes: true })
    const today = await todayKey(obsidian.page)
    const slot = "12:00-16:00"
    const alpha = `${TASK_FOLDER}/Alpha.md`
    const beta = `${TASK_FOLDER}/Beta.md`
    const gamma = `${TASK_FOLDER}/Gamma.md`
    const betaDisk = path.join(obsidian.vaultDir, beta)
    const keyedPeer = (taskId: string) =>
      `---\ntags:\n  - task\ntaskId: "${taskId}"\ntarget_date: "${today}"\nscheduled_time: "12:00"\n---\n`

    await createNotes(obsidian.page, {
      [RECIPE_PATH]: recipeMarkdown(),
      [alpha]: keyedPeer("tc-alpha"),
      [beta]: `---\ntags:\n  - task\ntarget_date: "${today}"\nscheduled_time: "12:00"\nrecipe: "[[${RECIPE_PATH}]]"\n---\n`,
      [gamma]: keyedPeer("tc-gamma"),
    })
    await openTaskChute(obsidian.page)
    expect(extractNoteTaskIds(fs.readFileSync(betaDisk, "utf8"))).toEqual([])
    await expect(taskRow(obsidian.page, beta).locator(".recipe-task-badge")).toBeVisible()

    // Check two steps and reorder the first step down inside the recipe popover.
    await taskRow(obsidian.page, beta).locator(".recipe-task-badge").click()
    const popover = obsidian.page.locator(".recipe-run-popover")
    await expect(popover).toBeVisible()
    for (const label of ["Open draft", "Send note"]) {
      const box = popover.locator(".recipe-run-step", { hasText: label }).locator('input[type="checkbox"]')
      await box.click()
      await expect(box).toBeChecked()
    }
    const firstStepHandle = popover.locator(".recipe-step-drag-handle").first()
    await firstStepHandle.focus()
    await obsidian.page.keyboard.press("Alt+ArrowDown")
    await expect(popover.locator(".recipe-run-step-text")).toHaveText([
      "Check links",
      "Open draft",
      "Send note",
    ])
    await obsidian.page.keyboard.press("Escape")
    await expect(popover).toHaveCount(0)

    // Manually reorder within the 12:00-16:00 slot to [Gamma, Beta, Alpha].
    await dragRowOntoRow(obsidian.page, taskRow(obsidian.page, gamma), taskRow(obsidian.page, alpha), "top")
    await dragRowOntoRow(obsidian.page, taskRow(obsidian.page, beta), taskRow(obsidian.page, alpha), "top")
    await expect.poll(() => orderedTaskPathsInSlot(obsidian.page, slot)).toEqual([gamma, beta, alpha])

    await expect
      .poll(async () => {
        const state = await readMonthlyState(obsidian.vaultDir, today)
        const day = state?.days[today]
        const orders = day?.orders ?? {}
        const gOrder = orders[`tc-gamma::${slot}`]
        const bOrder = orders[`${beta}::${slot}`]
        const aOrder = orders[`tc-alpha::${slot}`]
        return {
          orderedOnDisk:
            typeof gOrder === "number" &&
            typeof bOrder === "number" &&
            typeof aOrder === "number" &&
            gOrder < bOrder &&
            bOrder < aOrder,
          hasChecksAndStepOrder: Object.values(day?.recipeProgress ?? {}).some(
            (p) =>
              p.checkedStepIds.includes("step-1") &&
              p.checkedStepIds.includes("step-3") &&
              p.stepOrder?.[0] === "step-2",
          ),
        }
      })
      .toEqual({ orderedOnDisk: true, hasChecksAndStepOrder: true })

    await taskRow(obsidian.page, beta).locator(".play-stop-button").click()
    await expect.poll(() => rowState(taskRow(obsidian.page, beta))).toBe("running")
    await expect.poll(async () => (await readRunningTimers(obsidian.vaultDir)).length).toBe(1)

    await checkTaskId(testInfo, "op5: note gets taskId and day state keys follow it before reopen", async () => {
      await expect.poll(() => extractNoteTaskIds(fs.readFileSync(betaDisk, "utf8")).length).toBe(1)
      const [betaId] = extractNoteTaskIds(fs.readFileSync(betaDisk, "utf8"))
      await expect
        .poll(async () => {
          const day = (await readMonthlyState(obsidian.vaultDir, today))?.days[today]
          return {
            orderMigrated: `${betaId}::${slot}` in (day?.orders ?? {}),
            recipeMigrated: `task:${betaId}::${RECIPE_PATH}` in (day?.recipeProgress ?? {}),
          }
        })
        .toEqual({ orderMigrated: true, recipeMigrated: true })
    })

    // 比較の時も、ID へ移し終わるのを待ってから閉じる（合否には使わない）
    if (SKIP_TASK_ID_CHECKS) await obsidian.page.waitForTimeout(5_000)

    // Detach the TaskChute view and flush workspace layout before closing so the
    // reopened window does not restore TaskChuteView under the runner's real wall
    // clock (which would carry 12:00-16:00 idle rows during UTC 16:00-24:00) before NoonClock is set.
    await obsidian.page.evaluate(async () => {
      const ws = window.app.workspace as unknown as {
        detachLeavesOfType(type: string): void
        saveLayout?: () => Promise<void>
      }
      ws.detachLeavesOfType("taskchute-view")
      await ws.saveLayout?.()
    })
    await expect(obsidian.page.locator(".taskchute-view-root")).toHaveCount(0)

    await obsidian.reopen()
    stripChromiumBlockedBeforeUnloadError(obsidian.errors, testInfo)
    await clock.set(obsidian.page)
    await openTaskChute(obsidian.page)
    await obsidian.page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:show-today-tasks`)
    await waitForTaskListSettled(obsidian.page)

    await expect.poll(() => rowState(taskRow(obsidian.page, beta)), { timeout: 20_000 }).toBe("running")
    expect(await readRecipeStepsInPopover(obsidian.page, beta)).toEqual([
      { text: "Check links", checked: false },
      { text: "Open draft", checked: true },
      { text: "Send note", checked: true },
    ])

    // Put Beta back to idle so all three rows share the same state in 12:00-16:00 and reveal their manual order.
    // Wait out any scheduled 500ms TaskNoteWatcher timer (for example after startup ID assignment on caf84845)
    // before opening the task settings menu, because waitForTaskListSettled only awaits reloads already running.
    await obsidian.page.waitForTimeout(700)
    await waitForTaskListSettled(obsidian.page)
    await resetTaskViaMenu(obsidian.page, beta)
    await expect.poll(() => rowState(taskRow(obsidian.page, beta))).toBe("idle")
    await expect.poll(() => orderedTaskPathsInSlot(obsidian.page, slot)).toEqual([gamma, beta, alpha])

    await expect
      .poll(async () => {
        const savedDay = (await readMonthlyState(obsidian.vaultDir, today))?.days[today]
        const hasChecksAndStepOrder = Object.values(savedDay?.recipeProgress ?? {}).some(
          (p) =>
            p.checkedStepIds.includes("step-1") &&
            p.checkedStepIds.includes("step-3") &&
            p.stepOrder?.[0] === "step-2",
        )
        const savedOrders = savedDay?.orders ?? {}
        const betaIdsAfterReopen = extractNoteTaskIds(fs.readFileSync(betaDisk, "utf8"))
        const betaOrderKey =
          betaIdsAfterReopen[0] && `${betaIdsAfterReopen[0]}::${slot}` in savedOrders
            ? `${betaIdsAfterReopen[0]}::${slot}`
            : `${beta}::${slot}`
        const gOrder = savedOrders[`tc-gamma::${slot}`]
        const bOrder = savedOrders[betaOrderKey]
        const aOrder = savedOrders[`tc-alpha::${slot}`]
        return {
          hasChecksAndStepOrder,
          orderedOnDisk:
            typeof gOrder === "number" &&
            typeof bOrder === "number" &&
            typeof aOrder === "number" &&
            gOrder < bOrder &&
            bOrder < aOrder,
        }
      })
      .toEqual({ hasChecksAndStepOrder: true, orderedOnDisk: true })
  })

  for (const round of [1, 2, 3] as const) {
    test(`external slot and day comment written right after start stay alongside local checks and order (run ${round} of 3)`, async ({
      obsidian,
    }, testInfo) => {
      const { page, vaultDir } = obsidian
      await waitForStartupTaskIdsToFinish(page, vaultDir)
      const clock = new NoonClock()
      await clock.set(page)
      await configurePlugin(page, { recipes: true, dayComments: true })
      const today = await todayKey(page)
      const slot = "12:00-16:00"
      const work = `${TASK_FOLDER}/Work.md`
      const third = `${TASK_FOLDER}/Third.md`
      const other = `${TASK_FOLDER}/Other.md`
      const workDisk = path.join(vaultDir, work)
      const externalComment = `External sync comment ${round}`

      await createNotes(page, {
        [RECIPE_PATH]: recipeMarkdown(),
        [work]: `---\ntags:\n  - task\ntarget_date: "${today}"\nscheduled_time: "12:00"\nrecipe: "[[${RECIPE_PATH}]]"\n---\n`,
        [third]: `---\ntags:\n  - task\ntaskId: "tc-third"\ntarget_date: "${today}"\nscheduled_time: "12:00"\n---\n`,
        [other]: `---\ntags:\n  - task\ntaskId: "tc-other"\ntarget_date: "${today}"\n---\n`,
      })
      await openTaskChute(page)
      expect(extractNoteTaskIds(fs.readFileSync(workDisk, "utf8"))).toEqual([])

      // Check step-1 and reorder [Work, Third] -> [Third, Work] in 12:00-16:00.
      await taskRow(page, work).locator(".recipe-task-badge").click()
      const popover = page.locator(".recipe-run-popover")
      await expect(popover).toBeVisible()
      const step1 = popover.locator(".recipe-run-step", { hasText: "Open draft" }).locator('input[type="checkbox"]')
      await step1.click()
      await expect(step1).toBeChecked()
      await page.keyboard.press("Escape")
      await expect(popover).toHaveCount(0)

      await dragRowOntoRow(page, taskRow(page, third), taskRow(page, work), "top")
      await expect.poll(() => orderedTaskPathsInSlot(page, slot)).toEqual([third, work])
      // Wait for both local recipe checks AND local manual row order to flush to
      // <month>-state.json before starting the race against the external write.
      await expect
        .poll(async () => {
          const day = (await readMonthlyState(vaultDir, today))?.days[today]
          const orders = day?.orders ?? {}
          const thirdOrder = orders[`tc-third::${slot}`]
          const workOrder = orders[`${work}::${slot}`]
          return {
            hasRecipeCheck: Object.values(day?.recipeProgress ?? {}).some((p) =>
              p.checkedStepIds.includes("step-1"),
            ),
            hasSavedOrder:
              typeof thirdOrder === "number" &&
              typeof workOrder === "number" &&
              thirdOrder < workOrder,
          }
        })
        .toEqual({ hasRecipeCheck: true, hasSavedOrder: true })

      // Press start, immediately write external changes to <month>-state.json WITHOUT waiting
      // for Obsidian to notice, and immediately perform the next UI operation.
      // Read the timestamp from Obsidian's own clock (NoonClock) so it is always newer than local writes.
      const stamp = (await page.evaluate(() => Date.now())) + 1_000
      await taskRow(page, work).locator(".play-stop-button").click()
      await mutateMonthStateOutsideNow(vaultDir, today, (_monthly, day) => {
        day.slotOverrides!["tc-other"] = "16:00-0:00"
        day.slotOverridesMeta ??= {}
        day.slotOverridesMeta["tc-other"] = { slotKey: "16:00-0:00", updatedAt: stamp }
        day.comments = [{ id: `ext-${round}`, at: stamp, text: externalComment, updatedAt: stamp }]
      })
      // Immediately open the recipe popover without waiting for Obsidian's file watcher.
      await taskRow(page, work).locator(".recipe-task-badge").click()
      await expect(page.locator(".recipe-run-popover")).toBeVisible()
      await page.keyboard.press("Escape")

      await expect.poll(() => rowState(taskRow(page, work))).toBe("running")
      await expect(taskRow(page, other)).toHaveAttribute("data-slot", "16:00-0:00", { timeout: 15_000 })

      await checkTaskId(testInfo, `op6 (run ${round}): note gets taskId and keeps migrated day state`, async () => {
        await expect.poll(() => extractNoteTaskIds(fs.readFileSync(workDisk, "utf8")).length).toBe(1)
        const [workId] = extractNoteTaskIds(fs.readFileSync(workDisk, "utf8"))
        await expect
          .poll(async () => {
            const day = (await readMonthlyState(vaultDir, today))?.days[today]
            return Boolean(day?.recipeProgress?.[`task:${workId}::${RECIPE_PATH}`])
          })
          .toBe(true)
      })

      // Screen checks: external comment, local recipe check, and local manual order.
      await waitForTaskListSettled(page)
      await page.locator(".taskchute-day-comments-button").click()
      await expect(
        page.locator(".taskchute-day-comments-window .taskchute-comment-text"),
      ).toHaveText([externalComment])
      await page.locator(".taskchute-day-comments-window__close").click()

      expect(await readRecipeStepsInPopover(page, work)).toEqual([
        { text: "Open draft", checked: true },
        { text: "Check links", checked: false },
        { text: "Send note", checked: false },
      ])
      // Wait out any scheduled 500ms reload timers (TaskNoteWatcher after ID assignment and
      // external state watcher after <month>-state.json write) before opening the task settings menu.
      await page.waitForTimeout(700)
      await waitForTaskListSettled(page)
      await resetTaskViaMenu(page, work)
      await expect.poll(() => rowState(taskRow(page, work))).toBe("idle")
      await expect.poll(() => orderedTaskPathsInSlot(page, slot)).toEqual([third, work])

      // Disk checks: external slot, external comment, local checks and local orders all remain.
      await expect
        .poll(async () => {
          const finalDay = (await readMonthlyState(vaultDir, today))?.days[today]
          const finalOrders = finalDay?.orders ?? {}
          const workIds = extractNoteTaskIds(fs.readFileSync(workDisk, "utf8"))
          const workOrderKey =
            workIds[0] && `${workIds[0]}::${slot}` in finalOrders ? `${workIds[0]}::${slot}` : `${work}::${slot}`
          const tOrder = finalOrders[`tc-third::${slot}`]
          const wOrder = finalOrders[workOrderKey]
          return {
            otherSlot: finalDay?.slotOverrides?.["tc-other"],
            comments: finalDay?.comments?.map((c) => c.text),
            hasRecipeCheck: Object.values(finalDay?.recipeProgress ?? {}).some((p) =>
              p.checkedStepIds.includes("step-1"),
            ),
            orderedOnDisk: typeof tOrder === "number" && typeof wOrder === "number" && tOrder < wOrder,
          }
        })
        .toEqual({
          otherSlot: "16:00-0:00",
          comments: [externalComment],
          hasRecipeCheck: true,
          orderedOnDisk: true,
        })
    })
  }

  for (const round of [1, 2, 3] as const) {
    test(`renaming a replaced note without an ID right after an external slot edit keeps the external slot and other changes (run ${round} of 3)`, async ({
      obsidian,
    }, testInfo) => {
      const { page, vaultDir } = obsidian
      await waitForStartupTaskIdsToFinish(page, vaultDir)
      const clock = new NoonClock()
      const baseOffset = await daysToMidMonth(page)
      // Set clock to 01:00 AM (0:00-8:00, currentIndex === 0) on both days so none of
      // 8:00-12:00, 12:00-16:00 or 16:00-0:00 is a past slot and boundary carryover cannot run.
      await clock.set(page, { days: baseOffset, minutes: -11 * 60 })
      await configurePlugin(page, { dayComments: true })
      const previousDay = await todayKey(page)

      const sharedPath = `${TASK_FOLDER}/Shared slot.md`
      const renamedPath = `${TASK_FOLDER}/Renamed slot.md`
      const otherPath = `${TASK_FOLDER}/Other row.md`

      await createNotes(page, {
        [sharedPath]: `---\ntags:\n  - task\ntarget_date: "${previousDay}"\n---\n\n# First occupant\n`,
      })
      await openTaskChute(page)
      expect(extractNoteTaskIds(fs.readFileSync(path.join(vaultDir, sharedPath), "utf8"))).toEqual([])

      // On the previous day, move the original note to 16:00-0:00.
      await dragRowToSlotHeader(page, taskRow(page, sharedPath), "16:00-0:00")
      await expect(taskRow(page, sharedPath)).toHaveAttribute("data-slot", "16:00-0:00")
      await expect
        .poll(async () => (await readMonthlyState(vaultDir, previousDay))?.days[previousDay]?.slotOverrides?.[sharedPath])
        .toBe("16:00-0:00")

      // Move to the next day (16th at 01:00 AM) and switch the open TaskChute list to
      // `currentDay` FIRST (so `currentDay` renders empty and settled), then delete and
      // recreate the notes so `TaskNoteWatcher`'s own 500ms settle reload is the ONLY
      // redraw that brings the new rows onto the screen (no overlapping second reload mid-drag).
      await clock.set(page, { days: baseOffset + 1, minutes: -11 * 60 })
      const currentDay = await todayKey(page)
      await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:show-today-tasks`)
      await expect(page.locator(`.taskchute-view-root .task-item[data-task-path="${sharedPath}"]`)).toHaveCount(0)
      await waitForTaskListSettled(page)

      await page.evaluate((target) => {
        const vault = window.app.vault as unknown as {
          getAbstractFileByPath(p: string): unknown
          delete(file: unknown): Promise<void>
        }
        return vault.delete(vault.getAbstractFileByPath(target))
      }, sharedPath)
      await createNotes(page, {
        [sharedPath]: `---\ntags:\n  - task\ntarget_date: "${currentDay}"\n---\n\n# Second occupant\n`,
        [otherPath]: `---\ntags:\n  - task\ntaskId: "tc-other"\ntarget_date: "${currentDay}"\n---\n`,
      })
      await expect(taskRow(page, sharedPath)).toBeVisible()
      await expect(taskRow(page, otherPath)).toBeVisible()
      await waitForTaskListSettled(page)
      expect(extractNoteTaskIds(fs.readFileSync(path.join(vaultDir, sharedPath), "utf8"))).toEqual([])

      // Move the replacement ID-less note to 8:00-12:00.
      await dragRowToSlotHeader(page, taskRow(page, sharedPath), "8:00-12:00")
      await expect(taskRow(page, sharedPath)).toHaveAttribute("data-slot", "8:00-12:00")
      await expect
        .poll(async () => (await readMonthlyState(vaultDir, currentDay))?.days[currentDay]?.slotOverrides?.[sharedPath])
        .toBe("8:00-12:00")

      // Record (observation-only) whether vault.getAbstractFileByPath(oldPath) is still visible
      // at the moment Obsidian fires the vault 'rename' event.
      await page.evaluate(() => {
        interface RenameSighting {
          oldPath: string
          newPath: string
          oldStillVisible: boolean
          oldLookupPath: string | null
          sameObjectAsRenamed: boolean
        }
        const sightings: RenameSighting[] = []
        ;(window as unknown as { tc554RenameSightings: RenameSighting[] }).tc554RenameSightings = sightings
        const vault = window.app.vault as unknown as {
          getAbstractFileByPath(p: string): { path?: string } | null
          on(name: "rename", fn: (file: { path: string }, oldPath: string) => void): void
        }
        vault.on("rename", (file, oldPath) => {
          const foundOld = vault.getAbstractFileByPath(oldPath)
          sightings.push({
            oldPath,
            newPath: file.path,
            oldStillVisible: foundOld !== null,
            oldLookupPath: foundOld?.path ?? null,
            sameObjectAsRenamed: foundOld === file,
          })
        })
      })

      // Write external slot change (12:00-16:00) + another row's change to <month>-state.json
      // WITHOUT waiting for Obsidian to notice, then immediately rename the note.
      // Use Obsidian's NoonClock timestamp so the external edit is always newer than `entry.at`.
      const stamp = (await page.evaluate(() => Date.now())) + 1_000
      const externalComment = `External rename comment ${round}`
      await mutateMonthStateOutsideNow(vaultDir, currentDay, (_monthly, day) => {
        day.slotOverrides![sharedPath] = "12:00-16:00"
        day.slotOverridesMeta ??= {}
        day.slotOverridesMeta[sharedPath] = { slotKey: "12:00-16:00", updatedAt: stamp }
        day.slotOverrides!["tc-other"] = "16:00-0:00"
        day.slotOverridesMeta["tc-other"] = { slotKey: "16:00-0:00", updatedAt: stamp }
        day.comments = [{ id: `op7-${round}`, at: stamp, text: externalComment, updatedAt: stamp }]
      })
      await page.evaluate(
        async ([from, to]) => {
          const app = window.app as unknown as {
            vault: { getAbstractFileByPath(p: string): unknown }
            fileManager: { renameFile(file: unknown, newPath: string): Promise<void> }
          }
          await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), to)
        },
        [sharedPath, renamedPath] as const,
      )

      const sightings = await page.evaluate(
        () => (window as unknown as { tc554RenameSightings: unknown[] }).tc554RenameSightings,
      )
      await recordObservation(testInfo, `op7-old-path-on-rename-run-${round}`, {
        op: 7,
        round,
        renameSightings: sightings,
      })

      // Screen & file assertions: renamed row appears in the external 12:00-16:00 slot,
      // and the other row's change + comment + previous day's slot remain intact.
      await expect(taskRow(page, renamedPath)).toHaveAttribute("data-slot", "12:00-16:00", { timeout: 15_000 })
      await expect(taskRow(page, otherPath)).toHaveAttribute("data-slot", "16:00-0:00", { timeout: 15_000 })

      await expect
        .poll(async () => {
          const monthly = await readMonthlyState(vaultDir, currentDay)
          return {
            currentSlots: monthly?.days[currentDay]?.slotOverrides,
            comments: monthly?.days[currentDay]?.comments?.map((c) => c.text),
            previousDaySlot: monthly?.days[previousDay]?.slotOverrides?.[sharedPath],
          }
        })
        .toEqual({
          currentSlots: {
            [renamedPath]: "12:00-16:00",
            "tc-other": "16:00-0:00",
          },
          comments: [externalComment],
          previousDaySlot: "16:00-0:00",
        })
    })
  }

  test("records whether a case-only rename on Linux carries the time slot along (observation only)", async ({
    obsidian,
  }, testInfo) => {
    const { page, vaultDir } = obsidian
    await waitForStartupTaskIdsToFinish(page, vaultDir)
    const clock = new NoonClock()
    const baseOffset = await daysToMidMonth(page)
    await clock.set(page, { days: baseOffset, minutes: -11 * 60 })
    const previousDay = await todayKey(page)

    const upperPath = `${TASK_FOLDER}/CaseTarget.md`
    const lowerPath = `${TASK_FOLDER}/casetarget.md`

    await createNotes(page, {
      [upperPath]: `---\ntags:\n  - task\ntarget_date: "${previousDay}"\n---\n\n# First occupant\n`,
    })
    await openTaskChute(page)
    await dragRowToSlotHeader(page, taskRow(page, upperPath), "16:00-0:00")
    await expect
      .poll(async () => (await readMonthlyState(vaultDir, previousDay))?.days[previousDay]?.slotOverrides?.[upperPath])
      .toBe("16:00-0:00")

    await clock.set(page, { days: baseOffset + 1, minutes: -11 * 60 })
    const currentDay = await todayKey(page)
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:show-today-tasks`)
    await expect(page.locator(`.taskchute-view-root .task-item[data-task-path="${upperPath}"]`)).toHaveCount(0)
    await waitForTaskListSettled(page)

    await page.evaluate((target) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(p: string): unknown
        delete(file: unknown): Promise<void>
      }
      return vault.delete(vault.getAbstractFileByPath(target))
    }, upperPath)
    await createNotes(page, {
      [upperPath]: `---\ntags:\n  - task\ntarget_date: "${currentDay}"\n---\n\n# Second occupant\n`,
    })
    await expect(taskRow(page, upperPath)).toBeVisible()
    await waitForTaskListSettled(page)
    expect(extractNoteTaskIds(fs.readFileSync(path.join(vaultDir, upperPath), "utf8"))).toEqual([])

    await dragRowToSlotHeader(page, taskRow(page, upperPath), "8:00-12:00")
    await expect
      .poll(async () => (await readMonthlyState(vaultDir, currentDay))?.days[currentDay]?.slotOverrides?.[upperPath])
      .toBe("8:00-12:00")

    const outcome = await page.evaluate(
      async ([from, to]) => {
        const sightings: Array<Record<string, unknown>> = []
        const app = window.app as unknown as {
          vault: {
            getAbstractFileByPath(p: string): { path?: string } | null
            on(name: "rename", fn: (file: { path: string }, oldPath: string) => void): void
          }
          fileManager: { renameFile(file: unknown, newPath: string): Promise<void> }
        }
        app.vault.on("rename", (file, oldPath) => {
          const foundOld = app.vault.getAbstractFileByPath(oldPath)
          const foundNew = app.vault.getAbstractFileByPath(to)
          sightings.push({
            oldPath,
            newPath: file.path,
            oldStillVisible: foundOld !== null,
            oldLookupPath: foundOld?.path ?? null,
            newLookupPath: foundNew?.path ?? null,
          })
        })
        let renameError: string | null = null
        try {
          await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), to)
        } catch (error) {
          renameError = error instanceof Error ? error.message : String(error)
        }
        return { renameError, sightings }
      },
      [upperPath, lowerPath] as const,
    )

    // Wait for any in-flight day-state writes and view reloads in the plugin to finish.
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as {
        dayStateService?: { isCurrent?: (monthKey: string) => Promise<boolean> }
      }
      const d = new Date()
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
      await plugin.dayStateService?.isCurrent?.(month)
    }, PLUGIN_ID)
    await page.evaluate(async () => {
      const leaf = window.app.workspace.getLeavesOfType("taskchute-view")[0] as {
        view: { taskReloadCoordinator: { settled(): Promise<void> } }
      }
      await leaf.view.taskReloadCoordinator.settled()
    })

    const visibleRows = await page
      .locator(".taskchute-view-root .task-item")
      .evaluateAll((els) =>
        els.map((el) => ({
          path: el.getAttribute("data-task-path"),
          slot: el.getAttribute("data-slot"),
        })),
      )
    const monthly = await readMonthlyState(vaultDir, currentDay)

    await recordObservation(testInfo, "op7-case-only-rename", {
      op: 7,
      variant: "case-only-rename",
      platform: process.platform,
      skipTaskIdChecks: SKIP_TASK_ID_CHECKS,
      ...outcome,
      diskFilesInTaskFolder: fs.readdirSync(path.join(vaultDir, TASK_FOLDER)),
      visibleRows,
      currentDaySlotOverrides: monthly?.days[currentDay]?.slotOverrides ?? {},
      previousDaySlotOverrides: monthly?.days[previousDay]?.slotOverrides ?? {},
    })
  })
})
