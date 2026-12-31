import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, rowState, taskRow } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { waitForTaskListSettled } from "../../helpers/tc554"
import type { ObsidianSession } from "../../obsidian/launch"
import { add, choice, chooser, closeSettings, data, day, draft, input, posts, preferences, start,
  type Comment, type Folder } from "../tc554/common"
import { held, install, release } from "../tc554/gates"
import { record, step } from "../tc554/trace"

// What a person does around the log folder's choice, on the real screens. Every
// test reads both folders back, live and after Obsidian is started again.

test.describe.configure({ timeout: 120000 })

const date = new Date().toISOString().slice(0, 10)
const otherDate = date.slice(0, 8) + (date.endsWith("-01") ? "02" : "01")
const month = date.slice(0, 7) + "-state.json"
const report = TASK_FOLDER + "/Write report.md"
const stretch = TASK_FOLDER + "/Stretch.md"
const rewritten = "Outline finished before lunch"
const notes = {
  [report]: "---\ntags: [task]\ntarget_date: \"" + date + "\"\n---\n",
  [stretch]: "---\ntags: [task]\nisRoutine: true\nroutine_type: daily\nroutine_interval: 1\nroutine_enabled: true\nroutine_start: \"" + date + "\"\n---\n",
}
const at = Date.parse(date + "T00:00:00Z")
/** A month whose texts name the folder it belongs to. */
const monthOf = (name: string) => JSON.stringify({ days: {
  [otherDate]: { comments: [{ id: name + "-other", text: "Another day in " + name, at, updatedAt: at }] },
  [date]: { comments: [{ id: name + "-today", text: "Today in " + name, at, updatedAt: at }] },
} })
const today = (name: string) => "Today in " + name

interface DayFile { comments?: Comment[]; duplicatedInstances?: unknown[]; hiddenRoutines?: unknown[]; deletedInstances?: unknown[] }
interface Found { comments: string[]; copies: number; hidden: boolean; otherDay: string[] }
async function read(s: ObsidianSession, folder: string): Promise<Found | null> {
  const file = path.join(s.vaultDir, folder, month)
  if (!fs.existsSync(file)) return null
  const { days } = await readJsonFile<{ days: Record<string, DayFile> }>(file)
  const texts = (key: string) => (days[key]?.comments ?? []).filter(c => c.deletedAt === undefined).map(c => c.text)
  const found = days[date] ?? {}
  return {
    comments: texts(date),
    copies: (found.duplicatedInstances ?? []).length,
    hidden: JSON.stringify([found.hiddenRoutines ?? [], found.deletedInstances ?? []]).includes("Stretch"),
    otherDay: texts(otherDate),
  }
}
const place = (folder: Folder) => "TaskChute/" + folder
const other = (folder: Folder): Folder => folder === "Log" ? "Logs" : "Log"
async function folders(s: ObsidianSession, expected: Record<string, Found | null>) {
  const names = Object.keys(expected)
  const both = async () => Object.fromEntries(await Promise.all(names.map(async name => [name, await read(s, name)] as const)))
  await expect.poll(both).toEqual(expected)
  record("folders", { found: await both() })
}
const kept = (name: string, comments = [today(name)]): Found =>
  ({ comments, copies: 0, hidden: false, otherDay: ["Another day in " + name] })
const alone = (folder: Folder, found: Partial<Found>) =>
  ({ [place(folder)]: { comments: [], copies: 0, hidden: false, otherDay: [], ...found }, [place(other(folder))]: null })

async function menu(p: Page, file: string, label: string) {
  await taskRow(p, file).locator(".settings-task-button").click()
  await p.locator(".task-settings-tooltip .tooltip-item", { hasText: label }).click()
}
const copies = (p: Page) => p.locator('.taskchute-view-root .task-item[data-task-path="' + report + '"]')
const notice = (p: Page, text: string) => p.locator(".notice").filter({ hasText: text })
async function saveKey(s: ObsidianSession, key: string) {
  return (await readJsonFile<Record<string, unknown>>(path.join(s.vaultDir, data)))[key]
}
const savedLog = async (s: ObsidianSession) => (await saveKey(s, "folderNames") as { log?: string } | undefined)?.log
async function cancel(p: Page) {
  step("cancel")
  await chooser(p).getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(chooser(p)).toHaveCount(0)
  await waitForTaskListSettled(p)
}

/** Brings back the undecided state over a list already on screen, as C2 does. */
async function forgetFolder(p: Page) {
  step("fixture: forget log selection")
  await p.evaluate(async id => {
    const plugin = window.app.plugins.plugins[id] as {
      settings: { folderNames: { log?: string } }; saveSettings(): Promise<void>
    }
    delete plugin.settings.folderNames.log
    await plugin.saveSettings()
  }, PLUGIN_ID)
}

/** The text a person wrote is on screen: in its editor, or in the dialog that offers it to copy. */
async function stillOnScreen(p: Page, editor: Locator, text: string) {
  const offered = p.locator(".taskchute-comment-entry-modal textarea")
  const where = async () => {
    if (await offered.count() && await offered.first().inputValue() === text) return "offered"
    if (await editor.count() && await editor.first().inputValue() === text) return "editor"
    return "nowhere"
  }
  await expect.poll(where).not.toBe("nowhere")
  await waitForTaskListSettled(p)
  const found = await where()
  record("text kept", { where: found })
  expect(found).not.toBe("nowhere")
  return found
}

async function editInCompletionDialog(p: Page) {
  const row = taskRow(p, report)
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("running")
  await row.hover()
  await row.locator(".comment-button").click()
  const popover = p.locator(".taskchute-task-comments-popover")
  await input(popover).fill(draft)
  await add(popover).click()
  await expect(posts(popover)).toHaveText([draft])
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("done")
  await row.hover()
  await row.locator(".comment-button").click()
  const item = p.locator(".taskchute-comment-recap .taskchute-comment-list > li", { hasText: draft })
  await item.hover()
  await item.locator(".taskchute-comment-edit").click()
  const editor = p.locator(".taskchute-comment-recap li.is-editing textarea")
  await expect(editor).toBeFocused()
  await editor.fill(rewritten)
  return editor
}

test.describe("undecided, both folders without a month", () => {
  test.use({ seedVault: {
    [data]: JSON.stringify({ dayCommentsEnabled: true }),
    ...notes,
    "TaskChute/Log/first.md": "First\n",
    "TaskChute/Logs/second.md": "Second\n",
  } })
  const nothing = { [place("Log")]: null, [place("Logs")]: null }

  for (const folder of ["Log", "Logs"] as const) {
    test("M1 Add pressed with the choice of " + folder + " and again right after it", async ({ obsidian: s }) => {
      expect(await start(s)).toBe(date)
      const p = s.page
      const panel = await day(p)
      await input(panel).fill(draft)
      await add(panel).click()
      await expect(choice(p, folder)).toBeVisible()
      // In the renderer: a click sent from here would arrive after the choice is saved.
      await p.evaluate(({ id, folder }) => {
        const log = document.body.dataset
        const press = (when: string) => {
          const panel = document.querySelector(".taskchute-day-comments-window")
          const text = panel?.querySelector("textarea")?.value ?? ""
          log.tc554Presses = (log.tc554Presses ?? "") + when + ":" + (text ? "text" : "empty") + " "
          panel?.querySelector<HTMLButtonElement>(".taskchute-comment-composer__add")?.click()
        }
        const plugin = window.app.plugins.plugins[id] as {
          pathManager: { onFolderChosen(listener: () => void): () => void }
        }
        const stop = plugin.pathManager.onFolderChosen(() => {
          stop()
          press("chosen")
          window.setTimeout(() => press("next"), 0)
        })
        document.querySelector<HTMLButtonElement>('[data-folder-choice="' + folder + '"]')!.click()
        press("click")
      }, { id: PLUGIN_ID, folder })
      await expect(chooser(p)).toHaveCount(0)
      const presses = () => p.evaluate(() => document.body.dataset.tc554Presses ?? "")
      await expect.poll(presses).toContain("next")
      await waitForTaskListSettled(p)
      const waiting = await input(panel).inputValue()
      record("presses", { presses: await presses(), waiting: waiting === draft, empty: !waiting })
      if (waiting) {
        // Taken as still choosing: nothing is posted, and the text waits for the next Add.
        expect(waiting).toBe(draft)
        await expect(posts(panel)).toHaveCount(0)
        await folders(s, nothing)
        await add(panel).click()
      }
      const expected = alone(folder, { comments: [draft] })
      await expect(posts(panel)).toHaveText([draft])
      await expect(input(panel)).toHaveValue("")
      await folders(s, expected)
      step("reopen")
      await s.reopen()
      await start(s)
      await expect(posts(await day(s.page))).toHaveText([draft])
      await folders(s, expected)
    })

    test("M2 duplicate a task, cancel, then choose " + folder, async ({ obsidian: s }) => {
      expect(await start(s)).toBe(date)
      const p = s.page
      await expect(copies(p)).toHaveCount(1)
      await menu(p, report, "Duplicate task")
      await cancel(p)
      await expect(copies(p)).toHaveCount(1)
      await folders(s, nothing)
      step("choose")
      await menu(p, report, "Duplicate task")
      await choice(p, folder).click()
      await expect(copies(p)).toHaveCount(2)
      const expected = alone(folder, { copies: 1 })
      await folders(s, expected)
      step("reopen")
      await s.reopen()
      await start(s)
      await expect(copies(s.page)).toHaveCount(2)
      await folders(s, expected)
    })

    test("M3 take a routine off today, cancel, then choose " + folder, async ({ obsidian: s }) => {
      expect(await start(s)).toBe(date)
      const p = s.page
      const remove = async () => {
        await menu(p, stretch, "Delete task")
        await p.locator(".modal-container .mod-warning").click()
        await expect(chooser(p)).toBeVisible()
      }
      await expect(taskRow(p, stretch)).toBeVisible()
      await remove()
      await cancel(p)
      await expect(taskRow(p, stretch)).toBeVisible()
      await folders(s, nothing)
      step("choose")
      await remove()
      await choice(p, folder).click()
      await expect(taskRow(p, stretch)).toHaveCount(0)
      const expected = alone(folder, { hidden: true })
      await folders(s, expected)
      expect(fs.readFileSync(path.join(s.vaultDir, stretch), "utf8")).toContain("isRoutine: true")
      step("reopen")
      await s.reopen()
      await start(s)
      await expect(taskRow(s.page, report)).toBeVisible()
      await expect(taskRow(s.page, stretch)).toHaveCount(0)
      await folders(s, expected)
    })
  }
})

const twoMonths = (log?: Folder) => ({
  [data]: JSON.stringify({ dayCommentsEnabled: true, ...(log ? { folderNames: { log } } : {}) }),
  ...notes,
  ["TaskChute/Log/" + month]: monthOf("Log"),
  ["TaskChute/Logs/" + month]: monthOf("Logs"),
})

test.describe("undecided, both folders with today's month", () => {
  test.use({ seedVault: twoMonths() })

  test("M4 duplicate while Log is being saved, then change to Logs", async ({ obsidian: s }) => {
    expect(await start(s)).toBe(date)
    const p = s.page
    const { prefs, select } = await preferences(p)
    await install(p, "switch")
    await select.selectOption("Log")
    await held(p)
    await p.bringToFront()
    await menu(p, report, "Duplicate task")
    step("change to Logs")
    await prefs.bringToFront()
    await select.selectOption("Logs")
    await release(p)
    await expect.poll(() => savedLog(s)).toBe("Logs")
    await closeSettings(p, prefs)
    await waitForTaskListSettled(p)
    const panel = await day(p)
    await expect(posts(panel)).toHaveText([today("Logs")])
    await input(panel).fill(draft)
    await add(panel).click()
    await expect(posts(panel)).toHaveText([today("Logs"), draft])
    await expect.poll(async () => (await read(s, place("Logs")))?.comments).toEqual([today("Logs"), draft])
    await waitForTaskListSettled(p)
    const log = (await read(s, place("Log")))?.copies ?? 0
    const logs = (await read(s, place("Logs")))?.copies ?? 0
    const shown = await copies(p).count() - 1
    record("the copy", { log, logs, shown, notices: await p.locator(".notice").count() })
    // Wherever the copy went, the list shows what the folder in use holds, and it is in one folder at most.
    expect(shown).toBe(logs)
    expect(log + logs).toBeLessThanOrEqual(1)
    const expected = {
      [place("Log")]: { ...kept("Log"), copies: log },
      [place("Logs")]: { ...kept("Logs", [today("Logs"), draft]), copies: logs },
    }
    await folders(s, expected)
    step("reopen")
    await s.reopen()
    await start(s)
    await expect(posts(await day(s.page))).toHaveText([today("Logs"), draft])
    await expect(copies(s.page)).toHaveCount(1 + shown)
    await folders(s, expected)
  })
})

test.describe("a rewrite begun before the folder is asked for", () => {
  test.use({ seedVault: twoMonths("Log") })

  for (const folder of ["Log", "Logs"] as const) {
    test("M5 in the list: cancel, then " + folder, async ({ obsidian: s }) => {
      expect(await start(s)).toBe(date)
      const p = s.page
      const panel = await day(p)
      await expect(posts(panel)).toHaveText([today("Log")])
      await panel.locator(".taskchute-comment-list > li").hover()
      await panel.locator(".taskchute-comment-edit").click()
      const editor = panel.locator("li.is-editing textarea")
      await expect(editor).toBeFocused()
      await editor.fill(rewritten)
      await forgetFolder(p)
      await expect(editor).toHaveValue(rewritten)
      const untouched = { [place("Log")]: kept("Log"), [place("Logs")]: kept("Logs") }
      await editor.press("Enter")
      await cancel(p)
      await expect(notice(p, "was not changed")).toBeVisible()
      expect(await stillOnScreen(p, editor, rewritten)).toBe("editor")
      await folders(s, untouched)
      step("choose")
      await editor.press("Enter")
      await choice(p, folder).click()
      await expect(chooser(p)).toHaveCount(0)
      await expect.poll(() => savedLog(s)).toBe(folder)
      const where = await stillOnScreen(p, editor, rewritten)
      await folders(s, untouched)
      let expected = untouched
      if (folder === "Log") {
        expect(where).toBe("editor")
        await expect(notice(p, "has not been changed yet")).toBeVisible()
        await editor.press("Enter")
        await expect(posts(panel)).toHaveText([rewritten])
        expected = { ...untouched, [place("Log")]: kept("Log", [rewritten]) }
        await folders(s, expected)
      }
      step("reopen")
      await s.reopen()
      await start(s)
      await expect(posts(await day(s.page))).toHaveText([folder === "Log" ? rewritten : today("Logs")])
      await folders(s, expected)
    })

    test("M6 in the completion dialog: " + folder, async ({ obsidian: s }) => {
      expect(await start(s)).toBe(date)
      const p = s.page
      const editor = await editInCompletionDialog(p)
      await forgetFolder(p)
      await expect(editor).toHaveValue(rewritten)
      const untouched = { [place("Log")]: kept("Log", [today("Log"), draft]), [place("Logs")]: kept("Logs") }
      await folders(s, untouched)
      step("choose")
      await editor.press("Enter")
      await choice(p, folder).click()
      await expect(chooser(p)).toHaveCount(0)
      await expect.poll(() => savedLog(s)).toBe(folder)
      const where = await stillOnScreen(p, editor, rewritten)
      await folders(s, untouched)
      let expected = untouched
      if (folder === "Log") {
        expect(where).toBe("editor")
        await editor.press("Enter")
        await expect(p.locator(".taskchute-comment-recap .taskchute-comment-text")).toHaveText([rewritten])
        expected = { ...untouched, [place("Log")]: kept("Log", [today("Log"), rewritten]) }
        await folders(s, expected)
      } else if (where === "editor") {
        // Pressing it again must not put the text into the other folder either.
        await editor.press("Enter")
        await stillOnScreen(p, editor, rewritten)
        await folders(s, untouched)
      }
      step("reopen")
      await s.reopen()
      await start(s)
      await folders(s, expected)
    })
  }
})

test.describe("the storage location is changed in the settings window", () => {
  const here = "TaskChute/Log"
  const there = "Other/TaskChute/Log"
  test.use({ seedVault: {
    [data]: JSON.stringify({ dayCommentsEnabled: true, folderNames: { log: "Log" }, locationMode: "vaultRoot", specifiedFolder: "Other" }),
    ...notes,
    [here + "/" + month]: monthOf("Here"),
    [there + "/" + month]: monthOf("There"),
  } })

  async function move(s: ObsidianSession) {
    const p = s.page
    step("open settings")
    const opening = p.context().waitForEvent("page", { timeout: 10000 })
    await p.evaluate(id => {
      window.app.setting.open()
      window.app.setting.openTabById(id)
    }, PLUGIN_ID)
    const prefs = await opening
    await prefs.waitForLoadState()
    const select = prefs.locator(".setting-item").filter({ has: prefs.getByText("Default storage location", { exact: true }) })
      .locator('select:not(.is-measuring):not([aria-hidden="true"]):visible')
    await expect(select).toHaveValue("vaultRoot")
    step("change the location")
    await select.selectOption("specifiedFolder")
    await expect.poll(() => saveKey(s, "locationMode")).toBe("specifiedFolder")
    return prefs
  }

  test("M7 while a comment is saved and another one waits", async ({ obsidian: s }) => {
    expect(await start(s)).toBe(date)
    const p = s.page
    const panel = await day(p)
    await expect(posts(panel)).toHaveText([today("Here")])
    const first = "During the save"
    await install(p, "comment")
    await input(panel).fill(first)
    await add(panel).click()
    await held(p)
    await input(panel).fill(draft)
    await add(panel).click()
    await expect(input(panel)).toHaveValue("")
    const prefs = await move(s)
    await release(p)
    // The one being written stays where it was going. The one that waited is in neither folder.
    await expect(input(panel)).toHaveValue(draft)
    const moved = { [here]: kept("Here", [today("Here"), first]), [there]: kept("There") }
    await folders(s, moved)
    await closeSettings(p, prefs)
    await waitForTaskListSettled(p)
    await expect(input(panel)).toHaveValue(draft)
    await folders(s, moved)
    step("add again")
    await add(panel).click()
    await expect(input(panel)).toHaveValue("")
    const expected = { ...moved, [there]: kept("There", [today("There"), draft]) }
    await folders(s, expected)
    step("reopen")
    await s.reopen()
    await start(s)
    await expect(posts(await day(s.page))).toHaveText([today("There"), draft])
    await folders(s, expected)
  })

  test("M8 while a comment is rewritten in the completion dialog", async ({ obsidian: s }) => {
    expect(await start(s)).toBe(date)
    const p = s.page
    const editor = await editInCompletionDialog(p)
    const expected = { [here]: kept("Here", [today("Here"), draft]), [there]: kept("There") }
    await folders(s, expected)
    const prefs = await move(s)
    await closeSettings(p, prefs)
    await waitForTaskListSettled(p)
    await stillOnScreen(p, editor, rewritten)
    step("save the rewrite")
    await editor.press("Enter")
    await stillOnScreen(p, editor, rewritten)
    await folders(s, expected)
    step("reopen")
    await s.reopen()
    await start(s)
    await expect(posts(await day(s.page))).toHaveText([today("There")])
    await folders(s, expected)
  })

  test.describe("for a task of a project", () => {
    const project = "Notes/Launch.md"
    const first = "Sent the invitations"
    const before = "# Launch\n"
    test.use({ seedVault: {
      [data]: JSON.stringify({ dayCommentsEnabled: true, folderNames: { log: "Log" }, locationMode: "vaultRoot", specifiedFolder: "Other" }),
      [report]: notes[report].replace("\n---\n", "\nproject_path: \"" + project + "\"\n---\n"),
      [project]: before,
      [here + "/" + month]: monthOf("Here"),
      [there + "/" + month]: monthOf("There"),
    } })
    const note = (s: ObsidianSession) => fs.readFileSync(path.join(s.vaultDir, project), "utf8")

    /** A running task with one comment, which is in the note of its project. */
    async function comment(p: Page, s: ObsidianSession) {
      const row = taskRow(p, report)
      await row.locator(".play-stop-button").click()
      await expect.poll(() => rowState(row)).toBe("running")
      await waitForTaskListSettled(p)
      await row.locator(".comment-button").click()
      const popover = p.locator(".taskchute-task-comments-popover")
      await expect(input(popover)).toBeFocused()
      await input(popover).fill(first)
      await add(popover).click()
      await expect(posts(popover)).toHaveText([first])
      await expect.poll(() => note(s)).toContain(first)
      return popover
    }

    for (const what of ["add", "delete"] as const) {
      test((what === "add" ? "M9" : "M10") + " a comment to " + what + " after that is not saved, and the project note stays", async ({ obsidian: s }) => {
        expect(await start(s)).toBe(date)
        const p = s.page
        const popover = await comment(p, s)
        const project = note(s)
        const expected = { [here]: kept("Here", [today("Here"), first]), [there]: kept("There") }
        await folders(s, expected)
        const prefs = await move(s)
        await closeSettings(p, prefs)
        step(what)
        if (what === "add") {
          await input(popover).fill(draft)
          await add(popover).click()
        } else {
          await posts(popover).hover()
          await popover.locator(".taskchute-comment-delete").click()
          await p.locator(".modal-container .taskchute-confirm-modal .mod-warning").click()
        }
        await expect(notice(p, "log folder has changed")).toBeVisible()
        if (what === "add") await stillOnScreen(p, input(popover), draft)
        await waitForTaskListSettled(p)
        await folders(s, expected)
        expect(note(s)).toBe(project)
        step("reopen")
        await s.reopen()
        await start(s)
        await folders(s, expected)
        expect(note(s)).toBe(project)
        record("project note unchanged", { lines: project.split("\n").length })
      })
    }
  })
})

/** Renames a note as the file list does; the second name comes while the first rename is still being taken in. */
async function rename(p: Page, from: string, names: string[], gap = 0) {
  await p.evaluate(async ({ from, names, gap }) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { renameFile(file: unknown, path: string): Promise<void> }
    }
    const file = app.vault.getAbstractFileByPath(from)
    for (const [i, name] of names.entries()) {
      if (i) await new Promise(resolve => window.setTimeout(resolve, gap))
      await app.fileManager.renameFile(file, name)
    }
  }, { from, names, gap })
}

test.describe("a note renamed twice at once", () => {
  const months = Array.from({ length: 12 }, (_, k) => {
    const first = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 - k, 1))
    return first.toISOString().slice(0, 7)
  })
  const run = (key: string, n: number) => ({
    taskTitle: "Write report", taskPath: report, taskId: "tc-report", instanceId: key + "-" + n, slotKey: "none",
    startTime: "10:00:00", stopTime: "10:10:00", durationSec: 600, isCompleted: true,
  })
  const PER_MONTH = 40
  test.use({ seedVault: {
    [data]: JSON.stringify({ dayCommentsEnabled: true, folderNames: { log: "Log" } }),
    [report]: notes[report].replace("\n---\n", "\ntaskId: tc-report\n---\n"),
    ...Object.fromEntries(months.map(month => ["TaskChute/Log/" + month + "-tasks.json", JSON.stringify({
      taskExecutions: { [month + "-01"]: Array.from({ length: PER_MONTH }, (_, n) => run(month + "-01", n)) }, dailySummary: {},
    })])),
  } })
  const last = TASK_FOLDER + "/Report as sent.md"
  async function paths(s: ObsidianSession) {
    const count: Record<string, number> = {}
    for (const month of months) {
      const file = path.join(s.vaultDir, "TaskChute/Log", month + "-tasks.json")
      const { taskExecutions } = await readJsonFile<{ taskExecutions: Record<string, { instanceId: string; taskPath: string }[]> }>(file)
      for (const { instanceId, taskPath } of Object.values(taskExecutions).flat()) {
        if (instanceId.startsWith(month)) count[taskPath] = (count[taskPath] ?? 0) + 1
      }
    }
    return count
  }

  /** This month's log is written anew after the start, and is not there for a moment. */
  async function settledLog(s: ObsidianSession) {
    const file = path.join(s.vaultDir, "TaskChute/Log", months[0] + "-tasks.json")
    let last = 0
    await expect.poll(() => {
      const now = fs.existsSync(file) && fs.readFileSync(file, "utf8").includes('"meta"') ? fs.statSync(file).mtimeMs : 0
      const same = now > 0 && now === last
      last = now
      return same
    }, { intervals: [1000], timeout: 20000 }).toBe(true)
  }

  for (const gap of [5, 30]) {
    test("M11 keeps its past runs, " + gap + " ms apart", async ({ obsidian: s }) => {
      expect(await start(s)).toBe(date)
      const p = s.page
      await expect(copies(p)).toHaveCount(1)
      await settledLog(s)
      expect(await paths(s)).toEqual({ [report]: months.length * PER_MONTH })
      step("rename twice")
      await rename(p, report, [TASK_FOLDER + "/Report draft.md", last], gap)
      await expect(taskRow(p, last)).toBeVisible()
      await expect.poll(() => paths(s), { timeout: 20000 }).toEqual({ [last]: months.length * PER_MONTH })
      await waitForTaskListSettled(p)
      expect(await paths(s)).toEqual({ [last]: months.length * PER_MONTH })
      step("reopen")
      await s.reopen()
      await start(s)
      await expect(taskRow(s.page, last)).toBeVisible()
      expect(await paths(s)).toEqual({ [last]: months.length * PER_MONTH })
      record("past runs", { runs: months.length * PER_MONTH })
    })
  }
})

test.describe("notes renamed before the log folder is chosen", () => {
  const today = {
    duplicatedInstances: [{ instanceId: "copy-1", originalPath: report, slotKey: "none", timestamp: at, createdMillis: at }],
    hiddenRoutines: [{ path: stretch, instanceId: null, hiddenAt: at }],
  }
  test.use({ seedVault: {
    [data]: JSON.stringify({ dayCommentsEnabled: true }),
    ...notes,
    "TaskChute/Log/first.md": "First\n",
    ["TaskChute/Logs/" + month]: JSON.stringify({ days: { [date]: today } }),
  } })

  test("M12 keep their copy and their removal from today", async ({ obsidian: s }) => {
    expect(await start(s)).toBe(date)
    const p = s.page
    const names = { report: TASK_FOLDER + "/Report as sent.md", stretch: TASK_FOLDER + "/Stretch at noon.md" }
    await expect(copies(p)).toHaveCount(1)
    step("rename")
    await rename(p, report, [names.report])
    await rename(p, stretch, [names.stretch])
    await expect(taskRow(p, names.report).first()).toBeVisible()
    await waitForTaskListSettled(p)
    step("choose")
    const panel = await day(p)
    await input(panel).fill(draft)
    await add(panel).click()
    await choice(p, "Logs").click()
    await expect(chooser(p)).toHaveCount(0)
    const shown = async (page: Page) => {
      await expect(page.locator('.taskchute-view-root .task-item[data-task-path="' + names.report + '"]')).toHaveCount(2)
      await expect(copies(page)).toHaveCount(0)
      await expect(taskRow(page, names.stretch)).toHaveCount(0)
      await expect(taskRow(page, stretch)).toHaveCount(0)
    }
    const saved = async () => {
      const file = path.join(s.vaultDir, "TaskChute/Logs", month)
      const { days } = await readJsonFile<{ days: Record<string, { duplicatedInstances?: { originalPath: string }[]; hiddenRoutines?: { path: string }[] }> }>(file)
      return { copies: days[date].duplicatedInstances?.map(c => c.originalPath), hidden: days[date].hiddenRoutines?.map(h => h.path) }
    }
    await shown(p)
    await expect.poll(saved).toEqual({ copies: [names.report], hidden: [names.stretch] })
    await waitForTaskListSettled(p)
    await shown(p)
    step("reopen")
    await s.reopen()
    await start(s)
    await shown(s.page)
    expect(await saved()).toEqual({ copies: [names.report], hidden: [names.stretch] })
    record("the day of the renamed notes", { copies: 1, hidden: 1 })
  })
})

test.describe("a new note takes the name of one whose past runs are still being renamed", () => {
  const earlier = [1, 2].map(k => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 - k, 1)).toISOString().slice(0, 7))
  const renamed = TASK_FOLDER + "/Report as sent.md"
  test.use({ seedVault: {
    [data]: JSON.stringify({ dayCommentsEnabled: true, folderNames: { log: "Log" } }),
    [report]: notes[report].replace("\n---\n", "\ntaskId: tc-report\n---\n"),
    ...Object.fromEntries(earlier.map(key => ["TaskChute/Log/" + key + "-tasks.json", JSON.stringify({
      taskExecutions: { [key + "-01"]: [{
        taskTitle: "Write report", taskPath: report, taskId: "tc-report", instanceId: key + "-0", slotKey: "none",
        startTime: "10:00:00", stopTime: "10:10:00", durationSec: 600, isCompleted: true,
      }] }, dailySummary: {},
    })])),
  } })
  const runs = async (s: ObsidianSession) => {
    const found = await Promise.all(earlier.map(async key => {
      const { taskExecutions } = await readJsonFile<{ taskExecutions: Record<string, { taskPath: string }[]> }>(path.join(s.vaultDir, "TaskChute/Log", key + "-tasks.json"))
      return Object.values(taskExecutions).flat().map(run => run.taskPath)
    }))
    return found.flat()
  }
  type Entry = { path?: string; originalPath?: string }
  const saved = async (s: ObsidianSession) => {
    const { days } = await readJsonFile<{ days: Record<string, Record<string, Entry[] | undefined>> }>(path.join(s.vaultDir, "TaskChute/Log", month))
    const names = (key: string) => [...new Set((days[date]?.[key] ?? []).map(entry => entry.originalPath ?? entry.path))]
    return { copies: names("duplicatedInstances"), hidden: names("hiddenRoutines"), removed: names("deletedInstances") }
  }

  test("M13 the copy, the removal and the hiding of the new note stay with it", async ({ obsidian: s }) => {
    expect(await start(s)).toBe(date)
    const p = s.page
    await expect(copies(p)).toHaveCount(1)
    await p.waitForTimeout(3000)
    await waitForTaskListSettled(p)
    await install(p, "runs")
    step("rename")
    await rename(p, report, [renamed])
    await held(p)
    await expect(p.locator('.taskchute-view-root .task-item[data-task-path="' + renamed + '"]')).toHaveCount(1)
    await expect(copies(p)).toHaveCount(0)
    step("new note")
    await p.evaluate(async ([file, text]) => {
      await (window.app.vault as unknown as { create: (file: string, text: string) => Promise<unknown> }).create(file, text)
    }, [report, notes[stretch].replace("\n---\n", "\ntaskId: tc-new\n---\n")] as const)
    await expect(copies(p)).toHaveCount(1)
    await waitForTaskListSettled(p)
    const original = await copies(p).getAttribute("data-instance-id")
    const row = (mine: boolean) => p.locator('.taskchute-view-root .task-item[data-task-path="' + report + '"]' +
      (mine ? '[data-instance-id="' + original + '"]' : ':not([data-instance-id="' + original + '"])'))
    const item = async (of: Locator, label: string) => {
      await of.locator(".settings-task-button").click()
      await p.locator(".task-settings-tooltip .tooltip-item", { hasText: label }).click()
    }
    const remove = async (of: Locator) => {
      await item(of, "Delete task")
      await p.locator(".modal-container .mod-warning").click()
      await expect(of).toHaveCount(0)
    }
    await item(row(true), "Duplicate task")
    await expect(copies(p)).toHaveCount(2)
    await remove(row(false))
    await item(row(true), "Duplicate task")
    await expect(copies(p)).toHaveCount(2)
    await remove(row(true))
    expect(await runs(s)).toEqual([report, report])
    const before = await saved(s)
    record("saved while the past runs wait", { copies: before.copies.length, hidden: before.hidden.length, removed: before.removed.length })
    expect(before).toEqual({ copies: [report], hidden: [report], removed: [report] })
    step("past runs renamed")
    await release(p)
    await expect.poll(() => runs(s), { timeout: 20000 }).toEqual([renamed, renamed])
    await p.waitForTimeout(3000)
    await waitForTaskListSettled(p)
    const both = async (page: Page) => ({
      renamed: await page.locator('.taskchute-view-root .task-item[data-task-path="' + renamed + '"]').count(), next: await copies(page).count(),
    })
    const after = await saved(s)
    record("saved after", { moved: [...after.copies, ...after.hidden, ...after.removed].filter(name => name === renamed).length, ...await both(p) })
    expect(after).toEqual(before)
    expect(await both(p)).toEqual({ renamed: 1, next: 1 })
    step("reopen")
    await s.reopen()
    await start(s)
    await waitForTaskListSettled(s.page)
    expect(await saved(s)).toEqual(before)
    expect(await both(s.page)).toEqual({ renamed: 1, next: 1 })
    record("the day of the new note", { copies: 1, hidden: 1, removed: 1 })
  })
})
