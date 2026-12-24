import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey, writeNodeCli } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import {
  NEW_PLUGIN,
  OLD_PLUGIN,
  type Place,
  type Rig,
  answers,
  attempt,
  count,
  cutBroker,
  fact,
  killNow,
  makePlace,
  newTerminal,
  openAgain,
  openFirst,
  openPane,
  pidOf,
  send,
  shells,
  shot,
  sleep,
  speak,
  startShell,
  tidy,
  turnOn,
  wrote,
} from "../../helpers/terminalRig"
import { createNotes } from "../../helpers/vault"

// PR 479, CI only: the fifth set. The version under test and 3.1.11 measured
// in the same way: lines that are there twice after a broken connection, and
// how long it takes until a crash can no longer lose a terminal.

const TASK = `${TASK_FOLDER}/Tidy the shelf.md`
const SHELL = "/bin/bash"
const IS_OLD = OLD_PLUGIN !== ""
const PLUGIN = OLD_PLUGIN || NEW_PLUGIN
const VERSION = IS_OLD ? "3.1.11" : "subject"

test.beforeEach(() => speak(SHELL))

/** A terminal on the screen that the version has for it. */
async function terminalOnScreen({ page, place }: Rig): Promise<string> {
  if (!IS_OLD) {
    await turnOn(page, writeFakeAgent(place.home).cli)
    await openPane(page)
    return newTerminal(page)
  }
  const cli = writeNodeCli(
    path.join(place.home, "old-ai"),
    "claude",
    [
      'if (process.argv.includes("--version")) { console.log("2.9.0 (Claude Code)"); process.exit(0) }',
      'if (process.argv[2] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0) }',
      'console.log("The stand-in for the AI is at work.")',
      "setInterval(() => {}, 1000)",
    ].join("\n"),
  )
  await turnOn(page, cli, "terminal")
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Tidy the shelf.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await page.locator(".ai-run-pane__add").first().click({ timeout: 40_000 })
  let run = ""
  await expect
    .poll(async () => {
      run = (await shells(page))[0]?.id ?? ""
      return run
    })
    .not.toBe("")
  return run
}

/** Everything the terminal on the screen holds, also what is scrolled away. */
const whole = (page: Page, run: string): Promise<string> =>
  page.evaluate((of) => {
    interface Shown {
      adapter: { snapshotText(): string }
    }
    interface View {
      terminals?: Map<string, Shown>
      aiRunPaneController?: { runViews: Map<string, { terminal: Shown | null }> } | null
    }
    const found: string[] = []
    const workspace = window.app.workspace as unknown as { iterateAllLeaves(each: (leaf: { view: View }) => void): void }
    workspace.iterateAllLeaves(({ view }) => {
      const shown = view.terminals?.get(of) ?? view.aiRunPaneController?.runViews.get(of)?.terminal
      if (shown) found.push(shown.adapter.snapshotText())
    })
    return (found[0] ?? "").replace(/\u00a0/g, " ")
  }, run)

test("D1 lines after a broken connection, with one measure", async () => {
  test.setTimeout(300_000)
  const rig = await openFirst(makePlace(PLUGIN, SHELL))
  const { page, place } = rig
  try {
    const run = await terminalOnScreen(rig)
    await answers(page, run)
    const script = path.join(place.home, "lines.js")
    fs.writeFileSync(script, "const name = process.argv[2]; let i = 0; const next = () => { if (i === 80) return console.log(name + '_over'); console.log(name + '_' + String(1000 + i++) + ';'); setTimeout(next, 50) }; next()")
    for (const [name, before, cuts] of [
      ["NONE", "", 0],
      ["CUT", "", 1],
      ["CLEARED", "clear; ", 1],
    ] as [string, string, number][]) {
      await attempt(`D1 ${VERSION} ${name}`, async () => {
        await send(page, run, `${before}'${process.execPath}' '${script}' ${name}\r`)
        if (cuts > 0) {
          await sleep(1_500)
          expect(await cutBroker(page)).toBe(true)
        }
        await expect.poll(() => whole(page, run), { timeout: 25_000 }).toContain(`${name}_over`)
        await sleep(1_000)
        const times = (text: string) => {
          const each = Array.from({ length: 80 }, (_, i) => count(text.replace(/\n/g, ""), `${name}_${1000 + i};`))
          return { missing: each.filter((n) => n === 0).length, once: each.filter((n) => n === 1).length, twice: each.filter((n) => n > 1).length }
        }
        fact(`D1 ${VERSION} ${name}: 80 lines, connection cut ${cuts} times, clear first: ${before !== ""}`, { heldByTheTerminal: times(await whole(page, run)), arrived: times(await wrote(page, run)) })
        await shot(page, `d1-${name}`)
      })
    }
  } finally {
    await tidy(rig, [])
  }
})

/** Is the terminal, with what is needed to attach to it, in the files of localStorage? */
function isOnDisk(place: Place, run: string): boolean {
  const dir = path.join(place.configDir, "Local Storage", "leveldb")
  const wanted = `"terminalSessionId":"${run}"`
  const forms = [Buffer.from(wanted, "latin1"), Buffer.from(wanted, "utf16le")]
  return fs.readdirSync(dir).some((name) => {
    if (!/\.(log|ldb)$/.test(name)) return false
    try {
      const bytes = fs.readFileSync(path.join(dir, name))
      return forms.some((form) => bytes.includes(form))
    } catch {
      return false
    }
  })
}

async function untilOnDisk(place: Place, run: string, from: number, limit: number): Promise<number | null> {
  while (Date.now() - from < limit) {
    if (isOnDisk(place, run)) return Math.round((Date.now() - from) / 100) / 10
    await sleep(200)
  }
  return null
}

const SCENES: Record<string, (page: Page) => Promise<void>> = {
  "at once": async () => undefined,
  "TaskChute opened 8 s before": async (page) => {
    await openTaskChute(page)
    await sleep(8_000)
  },
  "its own screen opened 8 s before": async (page) => {
    await (IS_OLD ? openTaskChute(page) : openPane(page))
    await sleep(8_000)
  },
  "open for 4 min, nothing done": async () => {
    await sleep(240_000)
  },
  "open for 4 min, another terminal writes every second": async (page) => {
    const other = await startShell(page, "Another")
    await answers(page, other)
    await send(page, other, "while sleep 1; do echo tick; done\r")
    await sleep(240_000)
  },
}

async function inScene(scene: string, index: number, then: (rig: Rig, run: string, from: number) => Promise<void>): Promise<void> {
  await attempt(`${VERSION} ${scene}`, async () => {
    const rig = await openFirst(makePlace(PLUGIN, SHELL, `s${index}`))
    try {
      await turnOn(rig.page, writeFakeAgent(rig.place.home).cli)
      await SCENES[scene](rig.page)
      const from = Date.now()
      const run = await startShell(rig.page, "From plus")
      await then(rig, run, from)
    } finally {
      await rig.kill()
    }
  })
}

test("D2 how long until a terminal is on the disk", async () => {
  test.setTimeout(900_000)
  const names = Object.keys(SCENES)
  // Five of them at a time: they mostly wait.
  for (let round = 0; round < 2; round += 1) {
    await Promise.all(
      names.map((scene, index) =>
        inScene(scene, round * 10 + index, async ({ place }, run, from) => {
          fact(`D2 ${VERSION} ${scene}: s until the new terminal is on the disk (null: not in 120 s)`, await untilOnDisk(place, run, from, 120_000))
        }),
      ),
    )
  }
})

test("D3 a crash 30 s after, with its own screen opened before", async () => {
  test.setTimeout(600_000)
  for (const [index, scene] of ["its own screen opened 8 s before", "its own screen opened 8 s before", "at once"].entries()) {
    await inScene(scene, 40 + index, async (rig, run, from) => {
      await answers(rig.page, run)
      const shell = await pidOf(rig.page, run)
      await sleep(Math.max(0, 30_000 - (Date.now() - from)))
      const wasOnDisk = isOnDisk(rig.place, run)
      await rig.kill()
      const again = await openAgain(rig.place)
      try {
        await turnOn(again.page, writeFakeAgent(rig.place.home).cli)
        await sleep(5_000)
        const status = (await shells(again.page)).find(({ id }) => id === run)?.status ?? "not known"
        fact(`D3 ${VERSION} ${scene}, crash 30 s after the terminal`, { wasOnDisk, afterOpeningAgain: status })
      } finally {
        await again.kill()
        killNow(shell)
      }
    })
  }
})
