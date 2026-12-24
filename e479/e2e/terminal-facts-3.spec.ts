import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey, writeNodeCli } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import {
  NEW_PLUGIN,
  OLD_PLUGIN,
  type Rig,
  answers,
  askOnly,
  attempt,
  buffer,
  close,
  closePane,
  count,
  cutBroker,
  endsWithin,
  fact,
  isAlive,
  isMac,
  isWindows,
  killNow,
  listen,
  makePlace,
  newTerminal,
  openAgain,
  openFirst,
  openPane,
  pidOf,
  probe,
  rule,
  send,
  sentTo,
  shells,
  shot,
  showTab,
  sleep,
  speak,
  startShell,
  startWorker,
  sum,
  tidy,
  turnOn,
  writeWorker,
  wrote,
} from "../../helpers/terminalRig"
import { createNotes } from "../../helpers/vault"

// PR 479, CI only: the third set. Which of the findings were there before the
// pull request, what pull request 405 changes, and a real crash on Windows.

const TASK = `${TASK_FOLDER}/Tidy the shelf.md`
const PANE = ".workspace-leaf-content[data-type='taskchute-ai-chat']"
const pathOf = (name: string) => [`/bin/${name}`, `/usr/bin/${name}`, `/usr/local/bin/${name}`].find((each) => fs.existsSync(each))
const NAMED = process.env.TF_SHELL_NAME ?? (isWindows ? "powershell" : isMac ? "zsh" : "bash")
const SHELL = isWindows ? undefined : pathOf(NAMED)
const VERSION = process.env.VERSION || "subject"
/** The release people have now, when the workflow put it there: the last one with a screen of terminals. */
const PLUGIN = OLD_PLUGIN || NEW_PLUGIN

test.beforeEach(() => {
  test.skip(!isWindows && SHELL === undefined, `needs ${NAMED}`)
  speak(SHELL)
})

const taskNote = async (page: Page) =>
  createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Tidy the shelf.", ""].join("\n"),
  })

// --- R2: a crash, seen without any pane, the same way in every version ---

interface Crashed {
  name: string
  id: string
  worker: number
  shell: number
  at: number
}

/** A shell is started, runs a program, and Obsidian is killed so long after. */
async function crash(rig: Rig, name: string, delay: number): Promise<Crashed> {
  const { page, place } = rig
  const { command } = writeWorker(place, "worker")
  const id = await startShell(page, "From plus")
  const from = Date.now()
  await answers(page, id)
  const shell = await pidOf(page, id)
  const worker = await startWorker(page, id, command)
  await sleep(Math.max(0, delay - (Date.now() - from)))
  fact(`${name}: ms from the start of the shell to the crash`, Date.now() - from)
  await rig.kill()
  return { name, id, worker, shell, at: Date.now() }
}

/** Opens it again: is the shell there, and does it take input? When it is not, how long does the program go on? */
async function lookAfterCrash(rig: Rig, crashed: Crashed): Promise<void> {
  const { name, id, worker, at } = crashed
  fact(`${name}: the program right after the crash`, isAlive(worker))
  const again = await openAgain(rig.place)
  try {
    await turnOn(again.page, writeFakeAgent(rig.place.home).cli)
    await sleep(5_000)
    const run = (await shells(again.page)).find((each) => each.id === id)
    const isThere = run?.status === "running"
    let takesInput = false
    let hasOutput = false
    if (isThere) {
      await listen(again.page, id)
      await sleep(1_000)
      hasOutput = (await wrote(again.page, id)).includes("WORK_")
      await send(again.page, id, "\x03")
      await sleep(1_000)
      takesInput = await answers(again.page, id).then(
        () => true,
        () => false,
      )
    }
    fact(`${name}: after opening again`, { shell: run?.status ?? "not known", hasOutput, takesInput, program: isThere ? "stopped by the test" : isAlive(worker) })
    rule(1, `${name}: a shell that runs on is there again`, isThere || !isAlive(worker), isThere)
    if (!isThere) {
      const ended = await endsWithin(worker, Math.max(0, 100_000 - (Date.now() - at)), 200)
      fact(`${name}: the lost program, with no other terminal opened, ended s after the crash (null: not in 100 s)`, ended === null ? null : Math.round((Date.now() - at) / 1000))
    }
  } finally {
    await again.kill()
  }
}

test("R2 fresh: a crash soon after Obsidian was opened", async () => {
  test.setTimeout(900_000)
  const pids: number[] = []
  try {
    for (const delay of [4_000, 10_000, 30_000]) {
      await attempt(`R2 ${VERSION} fresh ${delay / 1000} s`, async () => {
        const place = makePlace(PLUGIN, SHELL, `fresh${delay}`)
        const rig = await openFirst(place)
        await turnOn(rig.page, writeFakeAgent(place.home).cli)
        const crashed = await crash(rig, `R2 ${VERSION} opened just now, crash ${delay / 1000} s after the shell`, delay)
        pids.push(crashed.worker, crashed.shell)
        await lookAfterCrash(rig, crashed)
      })
    }
  } finally {
    pids.forEach(killNow)
  }
})

test("R2 aged: a crash when Obsidian has been open for a while", async () => {
  test.setTimeout(900_000)
  const delays = [4_000, 10_000, 30_000]
  const rigs: Rig[] = []
  const pids: number[] = []
  try {
    for (const delay of delays) {
      const place = makePlace(NEW_PLUGIN, SHELL, `aged${delay}`)
      const rig = await openFirst(place)
      rigs.push(rig)
      await turnOn(rig.page, writeFakeAgent(place.home).cli)
    }
    await sleep(300_000)
    for (const [index, delay] of delays.entries()) {
      await attempt(`R2 ${VERSION} aged ${delay / 1000} s`, async () => {
        const crashed = await crash(rigs[index], `R2 ${VERSION} open for 5 min, crash ${delay / 1000} s after the shell`, delay)
        pids.push(crashed.worker, crashed.shell)
        await lookAfterCrash(rigs[index], crashed)
      })
    }
  } finally {
    for (const rig of rigs) await rig.kill()
    pids.forEach(killNow)
  }
})

// --- B1: the screen of terminals before the pull request ---

test("B1 before: a broken connection and a reload, in the screen of before", async () => {
  test.setTimeout(300_000)
  const place = makePlace(PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  try {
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
    await taskNote(page)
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
    await answers(page, run)
    const visible = () => page.locator(".ai-run-pane .xterm-rows:visible, .ai-run-pane__terminal-host .xterm-rows:visible").first().innerText()

    await attempt("B1 cut", async () => {
      const script = path.join(place.home, "lines.js")
      fs.writeFileSync(script, "let i = 0; const next = () => { if (i === 12) return console.log('CUT_over'); console.log('CUT_' + (1000 + i++) + ';'); setTimeout(next, 200) }; next()")
      await send(page, run, `clear; '${process.execPath}' '${script}'\r`)
      await sleep(1_300)
      const cut = await cutBroker(page)
      await expect.poll(() => wrote(page, run), { timeout: 20_000 }).toContain("CUT_over")
      await sleep(1_000)
      const raw = await wrote(page, run)
      const rows = (await visible()).replace(/\u00a0/g, " ")
      const times = (text: string) => Array.from({ length: 12 }, (_, i) => count(text, `CUT_${1000 + i};`))
      fact(`B1 ${VERSION} cut once: times each line came, of 12`, { cut, came: times(raw), onTheVisibleScreen: times(rows) })
      await shot(page, "b1-cut")
    })

    await attempt("B1 reload", async () => {
      const file = path.join(place.home, "note.txt")
      fs.writeFileSync(file, "a line\n")
      await send(page, run, `vim '${file}'\r`)
      await sleep(2_500)
      await send(page, run, "\x1b:q!\r")
      await sleep(2_000)
      await send(page, run, "\x15\r")
      await sleep(1_500)
      await page.reload()
      await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
      await turnOn(page, cli, "terminal")
      await openTaskChute(page)
      // The row brings the terminals of its AI on screen.
      await taskRow(page, TASK).click()
      const tab = page.locator(`.ai-run-pane__tab[data-run-id="${run}"]`)
      await tab.waitFor({ timeout: 20_000 })
      await tab.click()
      await sleep(3_000)
      const answered = await sentTo(page, run)
      fact(`B1 ${VERSION} vim, then the window was loaded again: sent to the shell by showing it`, answered)
      await shot(page, "b1-after-vim-and-a-reload")
    })
  } finally {
    await shot(page, "b1-end")
    await tidy(rig, [])
  }
})

// --- small ones ---

test("S9 inside: the pane is closed and opened while vim is open", async () => {
  test.setTimeout(240_000)
  test.skip(isWindows, "vim is not there")
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  try {
    await turnOn(page, writeFakeAgent(place.home).cli)
    await openPane(page)
    for (const mode of ["normal", "insert"]) {
      await attempt(`S9 ${NAMED} vim, ${mode} mode`, async () => {
        const file = path.join(place.home, `${mode}.txt`)
        fs.writeFileSync(file, "first line\nsecond line\n")
        const run = await newTerminal(page)
        await answers(page, run)
        await send(page, run, `vim '${file}'\r`)
        await sleep(2_500)
        if (mode === "insert") await send(page, run, "i")
        await sleep(500)
        const before = (await sentTo(page, run)).length
        await closePane(page)
        await sleep(1_500)
        await openPane(page)
        await showTab(page, run)
        await sleep(3_000)
        await shot(page, `s9-vim-${mode}`)
        const answered = (await sentTo(page, run)).slice(before)
        await send(page, run, "\x1b")
        await sleep(500)
        await send(page, run, ":wq\r")
        await sleep(1_500)
        const text = fs.readFileSync(file, "utf8")
        fact(`S9 ${NAMED} vim, ${mode} mode: the file after opening the pane again and saving`, { answered, text })
        rule(7, `S9 ${NAMED} vim, ${mode} mode: opening the pane changes nothing in the file`, text === "first line\nsecond line\n")
        await close(page, run)
      })
    }
  } finally {
    await tidy(rig, [])
  }
})

test("P2 copied: lines that were copied because the shell was slow are pasted later", async () => {
  test.setTimeout(240_000)
  test.skip(isWindows, "the shells there have no paste of their own")
  const place = makePlace(NEW_PLUGIN, SHELL)
  const file = path.join(place.home, NAMED === "zsh" ? ".zshrc" : ".bash_profile")
  fs.writeFileSync(file, `sleep 5\n${fs.readFileSync(file, "utf8")}`)
  const rig = await openFirst(place)
  const { page } = rig
  const blocks = [`${sum("USUAL", 40, 2)}\n${sum("USUALB", 40, 3)}`, `echo one\x1b[201~\n${sum("HIDDEN", 40, 4)}\n${sum("HIDDENB", 40, 5)}`]
  try {
    await turnOn(page, writeFakeAgent(place.home, { turns: [[reply(blocks.map((text) => `\`\`\`bash\n${text}\n\`\`\``).join("\n\n"))]] }).cli)
    await taskNote(page)
    await openTaskChute(page)
    await taskRow(page, TASK).locator(".play-stop-button").click()
    await page.locator(".ai-chat__to-terminal").first().waitFor({ timeout: 40_000 })
    interface Clipboard {
      clipboard: { readText(): string }
    }
    for (const [nth, marks] of [
      [0, ["USUAL_42", "USUALB_43"]],
      [1, ["HIDDEN_44", "HIDDENB_45"]],
    ] as const) {
      await attempt(`P2 ${NAMED} ${marks[0]}`, async () => {
        await page.locator(".ai-chat__open-tab", { hasText: "Tidy the shelf" }).locator(".ai-chat__open-tab-button").click()
        await page.locator(".ai-chat__to-terminal").nth(nth).click()
        await sleep(9_000)
        const run = (await shells(page)).at(-1)?.id ?? ""
        await listen(page, run)
        const copied = await page.evaluate(() => (window as unknown as { require(name: string): Clipboard }).require("electron").clipboard.readText())
        // As the paste of the system does it.
        await page.locator(".ai-chat__terminal:not(.is-hidden) .xterm-helper-textarea").evaluate((area, text) => {
          const clipboardData = new DataTransfer()
          clipboardData.setData("text/plain", text)
          area.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
        }, copied)
        await sleep(2_000)
        const text = await wrote(page, run)
        const early = marks.filter((mark) => text.includes(mark))
        fact(`P2 ${NAMED} ${marks[0]}: copied, then pasted once the shell is ready`, { hasEscape: copied.includes("\x1b"), endsWithNewline: copied.endsWith("\n"), ranBeforeEnter: early })
        rule(4, `P2 ${NAMED} ${marks[0]}: pasting what was copied runs nothing before Enter`, early.length === 0, early)
        await shot(page, `p2-${marks[0]}`)
        await send(page, run, "\x03")
        await sleep(300)
        await close(page, run)
      })
    }
  } finally {
    await tidy(rig, [])
  }
})

test("T2 two panes: × in one of them", async () => {
  test.setTimeout(180_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  try {
    await turnOn(page, writeFakeAgent(place.home).cli)
    await openPane(page)
    const run = await newTerminal(page)
    await answers(page, run)
    const pid = await pidOf(page, run)
    await page.evaluate(async () => {
      const workspace = window.app.workspace as unknown as { getLeaf(kind: string): { setViewState(state: { type: string; active: boolean }): Promise<void> } }
      await workspace.getLeaf("tab").setViewState({ type: "taskchute-ai-chat", active: true })
    })
    await expect(page.locator(PANE)).toHaveCount(2)
    const tab = `.ai-chat__open-tab[data-tab="${run}"]`
    for (const pane of [0, 1]) await page.locator(PANE).nth(pane).locator(`${tab} .ai-chat__open-tab-button`).click()
    await sleep(1_000)
    for (const [index, mark] of ["A", "B", "C"].entries()) {
      await send(page, run, `${sum(`PANES${mark}`, 60, index)}\r`)
      await sleep(700)
    }
    const seen: number[][] = []
    for (const pane of [0, 1]) {
      const text = await buffer(page, run, pane)
      seen.push(["PANESA_60", "PANESB_61", "PANESC_62"].map((mark) => count(text, mark)))
    }
    fact(`T2 ${NAMED}: times each output is in the first and in the second pane`, seen)
    await shot(page, "t2-two-panes")
    const first = page.locator(PANE).nth(0).locator(tab)
    await first.hover()
    await first.locator(".ai-chat__open-tab-close").click()
    await expect(page.locator(tab)).toHaveCount(0, { timeout: 15_000 })
    rule(1, `T2 ${NAMED}: the tab is gone from both, and so is the shell`, (await endsWithin(pid, 10_000)) !== null)
  } finally {
    await tidy(rig, [])
  }
})

test("C2 windows: a script of PowerShell, which runs in the shell itself", async () => {
  test.setTimeout(180_000)
  test.skip(!isWindows, "Windows only")
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  try {
    await turnOn(page, writeFakeAgent(place.home).cli)
    await openPane(page)
    const script = path.join(place.home, "work.ps1")
    fs.writeFileSync(script, "while ($true) { Get-Date | Out-File -Append work.txt; Start-Sleep -Milliseconds 200 }")
    const run = await newTerminal(page)
    await answers(page, run)
    await send(page, run, `Set-ExecutionPolicy -Scope Process Bypass -Force; & '${script}'\r`)
    await sleep(4_000)
    const told = await probe(page, run)
    const asking = await askOnly(page, run)
    fact("C2 a .ps1 that works in a loop", { told, closeAsks: asking.asked })
    rule(3, "C2 a .ps1 that works in a loop: × asks first", asking.asked)
  } finally {
    await tidy(rig, [])
  }
})
