import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey, writeNodeCli } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import {
  NEW_PLUGIN,
  OLD_PLUGIN,
  type Place,
  type Rig,
  addMenu,
  allTabs,
  answers,
  askOnly,
  attempt,
  close,
  count,
  endsWithin,
  fact,
  installPlugin,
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
  pluginLoaded,
  probe,
  programs,
  rule,
  runs,
  screen,
  send,
  shells,
  shot,
  showTab,
  sleep,
  sum,
  tabNames,
  tabOf,
  terminalTabs,
  tidy,
  turnOn,
  wrote,
} from "../../helpers/terminalRig"
import { createNotes } from "../../helpers/vault"

// PR 479, CI only: the terminals beside the chats, on the real Obsidian, the
// real broker and real shells. Each test writes down what happened (FACT) and,
// apart from it, whether what must hold did (RULE). The AI is a stand-in.

const TASK = `${TASK_FOLDER}/Tidy the shelf.md`
const SHELL = isWindows ? undefined : (process.env.TF_SHELL ?? (isMac ? "/bin/zsh" : "/bin/bash"))

// --- programs to run in a terminal ---

/** A program that writes the time down ten times a second, so that a stop, or a pause, can be seen from outside. */
function writeWorker(place: Place, name: string, isStubborn = false): { command: string; ticks: () => number[] } {
  const log = path.join(place.home, `${name}.ticks`)
  const script = path.join(place.home, `${name}.js`)
  fs.writeFileSync(
    script,
    [
      isStubborn ? 'for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"]) process.on(signal, () => {})' : "",
      `console.log("WORK_" + process.pid + "_")`,
      `setInterval(() => require("node:fs").appendFileSync(${JSON.stringify(log)}, Date.now() + "\\n"), 100)`,
    ].join("\n"),
  )
  const line = `'${process.execPath}' '${script}'`
  return {
    command: isWindows ? `& ${line}` : line,
    ticks: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(Number) : []),
  }
}

async function startWorker(page: Page, run: string, command: string): Promise<number> {
  await listen(page, run)
  const before = count(await wrote(page, run), "WORK_")
  await send(page, run, `${command}\r`)
  let pid = 0
  await expect
    .poll(
      async () => {
        const found = [...(await wrote(page, run)).matchAll(/WORK_(\d+)_/g)]
        pid = found.length > before ? Number(found.at(-1)![1]) : 0
        return pid
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0)
  return pid
}

const longestPause = (ticks: number[]): number => Math.max(0, ...ticks.slice(1).map((at, index) => at - ticks[index]))

// --- M1: the update ---

interface Before {
  aiPid: number
  idle: { run: string; pid: number }
  busy: { run: string; pid: number; worker: number }
  ticks: () => number[]
}

/** 3.1.11 as someone has it: an AI at work in its terminal, a shell at its prompt, and one that runs something. */
async function startOld(rig: Rig): Promise<Before> {
  const { page, place } = rig
  const log = path.join(place.home, "old-ai.pids")
  const cli = writeNodeCli(
    path.join(place.home, "old-ai"),
    "claude",
    [
      'if (process.argv.includes("--version")) { console.log("2.9.0 (Claude Code)"); process.exit(0) }',
      'if (process.argv[2] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0) }',
      `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.pid + "\\n")`,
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
  const pids = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(Number).filter(isAlive) : [])
  await expect.poll(() => pids().length, { timeout: 40_000 }).toBeGreaterThan(0)

  const add = async (): Promise<string> => {
    const known = new Set((await shells(page)).map(({ id }) => id))
    await page.locator(".ai-run-pane__add").first().click({ timeout: 30_000 })
    let run = ""
    await expect
      .poll(async () => {
        run = (await shells(page)).find(({ id }) => !known.has(id))?.id ?? ""
        return run
      })
      .not.toBe("")
    await answers(page, run)
    return run
  }
  const idle = await add()
  const idlePid = await pidOf(page, idle)
  await send(page, idle, isWindows ? '$env:KEPT="yes"\r' : "KEPT=yes\r")
  await send(page, idle, `${sum("BEFORE", 40, 2)}\r`)
  await expect.poll(() => wrote(page, idle)).toContain("BEFORE_42")
  const busy = await add()
  const busyPid = await pidOf(page, busy)
  const { command, ticks } = writeWorker(place, "worker")
  const worker = await startWorker(page, busy, command)
  // The names of the sessions are saved a moment after they change.
  await sleep(2_000)
  await shot(page, "m1-1-before-the-update")
  return { aiPid: pids()[0], idle: { run: idle, pid: idlePid }, busy: { run: busy, pid: busyPid, worker }, ticks }
}

/** What an update leaves, whichever way it went. `leftAt` is when the old version was left. */
async function lookAfterUpdate(rig: Rig, before: Before, leftAt: number, how: string): Promise<void> {
  const { page } = rig
  const { idle, busy, aiPid } = before
  const name = (what: string) => `M1 ${how}: ${what}`
  fact(name("ms from leaving the old version to the new one being on"), Date.now() - leftAt)
  const aiEnded = await endsWithin(aiPid, 40_000)
  fact(name("ms until the AI of the old version ended, once the new one was on (null: still there after 40 s)"), aiEnded)
  rule(1, name("the AI of the old version, which has no tab, is stopped"), aiEnded !== null)
  rule(1, name("the shells go on"), isAlive(idle.pid) && isAlive(busy.pid) && isAlive(busy.worker), {
    idle: isAlive(idle.pid),
    busy: isAlive(busy.pid),
    program: isAlive(busy.worker),
  })

  await openPane(page)
  await expect.poll(() => terminalTabs(page), { timeout: 20_000 }).toHaveLength(2).catch(() => undefined)
  const tabs = await terminalTabs(page)
  fact(name("tabs"), await tabNames(page))
  rule(1, name("each running shell has a tab"), tabs.includes(idle.run) && tabs.includes(busy.run) && tabs.length === 2, tabs.length)
  await shot(page, `m1-2-after-the-update-${how}`)

  await attempt(name("typing into the shell from before"), async () => {
    await showTab(page, idle.run)
    await expect.poll(() => screen(page), { timeout: 15_000 }).toContain("BEFORE_42")
    await listen(page, idle.run)
    await page.keyboard.type(isWindows ? 'echo "AFTER_$(50+8)_$($env:KEPT)"' : "echo AFTER_$((50+8))_$KEPT")
    await page.keyboard.press("Enter")
    await expect.poll(() => wrote(page, idle.run), { timeout: 15_000 }).toContain("AFTER_58_yes")
    await sleep(500)
    const times = count(await wrote(page, idle.run), "AFTER_58_yes")
    rule(7, name("what is typed reaches the shell from before once, and comes back once"), times === 1, times)
    await shot(page, `m1-3-the-shell-from-before-${how}`)
  })

  const fresh = await attempt(name("a new terminal from +"), async () => {
    const run = await newTerminal(page)
    await answers(page, run)
    return run
  })
  rule(1, name("a new terminal can be opened from + and works"), fresh !== undefined)

  // Leaving gave the broker a minute; it must have been called off.
  await sleep(Math.max(0, leftAt + 68_000 - Date.now()))
  rule(1, name("the shells are still there 68 s after the old version was left"), isAlive(idle.pid) && isAlive(busy.worker) && (await terminalTabs(page)).length === 3, {
    idle: isAlive(idle.pid),
    program: isAlive(busy.worker),
    tabs: await tabNames(page),
  })
  fact(name("longest pause of the program in ms, over the whole update"), longestPause(before.ticks()))

  await attempt(name("closing the shell at its prompt"), async () => {
    const closing = await close(page, idle.run)
    fact(name("closing the shell at its prompt"), closing)
    rule(1, name("× stops the shell from before"), (await endsWithin(idle.pid, 5_000)) !== null && closing.tabGoneMs !== null)
  })
  await attempt(name("closing the shell that runs something"), async () => {
    const closing = await close(page, busy.run, { onAsked: () => shot(page, `m1-4-the-question-${how}`) })
    fact(name("closing the shell that runs something"), closing)
    rule(3, name("it asks before it stops a program from before"), closing.asked)
    rule(1, name("the program is stopped with its tab"), (await endsWithin(busy.worker, 5_000)) !== null && closing.tabGoneMs !== null)
  })
  fact(name("tabs left at the end"), await tabNames(page))
  await attempt(name("the row of the task"), async () => {
    await openTaskChute(page)
    fact(name("the row of the task whose AI was stopped"), await rowState(taskRow(page, TASK)))
  })
}

test("M1 closed: 3.1.11 is quit with an AI and shells at work, updated, and opened again", async () => {
  test.setTimeout(420_000)
  test.skip(OLD_PLUGIN === "", "needs the release")
  const place = makePlace(OLD_PLUGIN, SHELL)
  let rig: Rig | undefined = await openFirst(place)
  let before: Before | undefined
  try {
    before = await startOld(rig)
    const leftAt = Date.now()
    fact("M1 closed: ms Obsidian took to quit", await rig.quit())
    rig = undefined
    fact("M1 closed: right after Obsidian was gone", { ai: isAlive(before.aiPid), idle: isAlive(before.idle.pid), program: isAlive(before.busy.worker) })
    installPlugin(place, NEW_PLUGIN)
    rig = await openAgain(place)
    await turnOn(rig.page, writeFakeAgent(place.home).cli)
    await lookAfterUpdate(rig, before, leftAt, "closed")
  } finally {
    await tidy(rig, before ? [before.aiPid, before.idle.pid, before.busy.pid, before.busy.worker] : [])
  }
})

test("M1 in place: 3.1.11 is updated while it runs, as the updater does", async () => {
  test.setTimeout(420_000)
  test.skip(OLD_PLUGIN === "", "needs the release")
  const place = makePlace(OLD_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  let before: Before | undefined
  const mark = () => page.evaluate(() => void ((window as unknown as { __tfSame?: boolean }).__tfSame = true)).catch(() => undefined)
  const isSame = () => page.evaluate(() => (window as unknown as { __tfSame?: boolean }).__tfSame === true).catch(() => false)
  try {
    before = await startOld(rig)
    const { cli } = writeFakeAgent(place.home)
    installPlugin(place, NEW_PLUGIN)
    await mark()
    const leftAt = Date.now()
    await page
      .evaluate(async (id) => {
        const plugins = window.app.plugins as unknown as { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> }
        await plugins.disablePlugin(id)
        await plugins.enablePlugin(id)
      }, PLUGIN_ID)
      .catch(() => undefined)
    // The new version may load the window again: as it starts, or once the AI tasks are on.
    const reloads: string[] = []
    await sleep(6_000)
    if (!(await isSame())) reloads.push("as it started")
    for (let tries = 0; tries < 3; tries += 1) {
      await pluginLoaded(page)
      await mark()
      await turnOn(page, cli).catch(() => undefined)
      await sleep(4_000)
      if (await isSame()) break
      reloads.push("once the AI tasks were on")
    }
    fact("M1 in place: the window was loaded again", reloads)
    await turnOn(page, cli)
    await lookAfterUpdate(rig, before, leftAt, "in place")
  } finally {
    await tidy(rig, before ? [before.aiPid, before.idle.pid, before.busy.pid, before.busy.worker] : [])
  }
})

// --- M9: a terminal from + ---

test("M9 a new terminal from +: it is offered, works, and ends with its tab", async () => {
  test.setTimeout(300_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  const pids: number[] = []
  try {
    await turnOn(page, writeFakeAgent(place.home).cli)
    const from = Date.now()
    await openPane(page)
    let items = await addMenu(page)
    fact("M9 what + offers, the first time", items)
    // Windows looks first whether its terminals work.
    while (!items.includes("New terminal") && Date.now() - from < 40_000) {
      await page.keyboard.press("Escape")
      await sleep(500)
      items = await addMenu(page)
    }
    fact("M9 ms until + offered a new terminal", items.includes("New terminal") ? Date.now() - from : null)
    rule(1, "M9 + offers a new terminal", items.includes("New terminal"))
    await shot(page, "m9-1-what-plus-offers")
    await page.keyboard.press("Escape")
    await expect(page.locator(".menu")).toHaveCount(0)

    const started = Date.now()
    const run = await newTerminal(page)
    await answers(page, run)
    fact("M9 ms until the shell answered", Date.now() - started)
    fact("M9 the shell", isWindows ? await (async () => {
      await send(page, run, 'echo "PS_$($PSVersionTable.PSVersion)_"\r')
      await sleep(1_500)
      return (await wrote(page, run)).match(/PS_([\d.]+)_/)?.[1]
    })() : SHELL)
    const pid = await pidOf(page, run)
    pids.push(pid)
    await page.locator(".ai-chat__terminal:not(.is-hidden) .xterm").click()
    await page.keyboard.type(sum("TYPED", 50, 8))
    await sleep(600)
    rule(4, "M9 nothing runs before Enter", !(await wrote(page, run)).includes("TYPED_58"))
    await page.keyboard.press("Enter")
    await expect.poll(() => wrote(page, run), { timeout: 15_000 }).toContain("TYPED_58")
    await sleep(500)
    const times = count(await wrote(page, run), "TYPED_58")
    rule(7, "M9 what is typed arrives once", times === 1, times)
    await shot(page, "m9-2-a-terminal-at-work")

    const { command, ticks } = writeWorker(place, "worker")
    const worker = await startWorker(page, run, command)
    pids.push(worker)
    const early = await probe(page, run)
    await sleep(3_000)
    fact("M9 what it can tell of a program: at once, and 3 s on", [early, await probe(page, run)])
    fact("M9 the tab while the program runs", await tabNames(page))
    const first = await askOnly(page, run, "m9-3-the-question")
    fact("M9 the question", first)
    rule(3, "M9 × asks while a program runs, and no leaves it", first.asked && isAlive(worker) && (await tabOf(page, run).count()) === 1)
    const closing = await close(page, run)
    fact("M9 closing it with the program", closing)
    const programEnded = await endsWithin(worker, 10_000)
    const shellEnded = await endsWithin(pid, 10_000)
    rule(1, "M9 the program and the shell end with the tab", closing.tabGoneMs !== null && programEnded !== null && shellEnded !== null, {
      programGoneMsAfterTheTab: programEnded,
      shellGoneMsAfterTheTab: shellEnded,
      lastTickAfterNowMs: (ticks().at(-1) ?? 0) - Date.now(),
    })

    const idle = await newTerminal(page)
    await answers(page, idle)
    const idlePid = await pidOf(page, idle)
    pids.push(idlePid)
    await sleep(2_500)
    fact("M9 what it can tell of a shell at its prompt", await probe(page, idle))
    const plain = await close(page, idle)
    fact("M9 closing a shell at its prompt", plain)
    rule(1, "M9 a shell at its prompt ends with its tab", plain.tabGoneMs !== null && (await endsWithin(idlePid, 10_000)) !== null)
    fact("M9 tabs left", await allTabs(page).count())
  } finally {
    await tidy(rig, pids)
  }
})

// --- D2: does × ask although nothing runs? ---

/** Homes with a prompt theme each (d2/prepare.sh). */
const THEMES = process.env.TF_THEMES ?? ""
const shellPath = (name: string) => [`/bin/${name}`, `/usr/bin/${name}`, `/usr/local/bin/${name}`, `/opt/homebrew/bin/${name}`].find((each) => fs.existsSync(each))

for (const shell of ["zsh", "bash", "fish"]) {
  test(`D2 ${shell}: × on a terminal nobody has used, with well-known prompts`, async () => {
    test.setTimeout(420_000)
    test.skip(isWindows || THEMES === "" || shellPath(shell) === undefined, `needs ${shell} and the themes`)
    const homes = path.join(THEMES, "homes")
    const place = makePlace(NEW_PLUGIN, shellPath(shell))
    const rig = await openFirst(place)
    const { page } = rig
    const pids: number[] = []
    try {
      await turnOn(page, writeFakeAgent(place.home).cli)
      await openPane(page)
      for (const theme of fs.readdirSync(homes).filter((each) => each.startsWith(`${shell}-`))) {
        for (const file of [".zshenv", ".zshrc", ".bash_profile", ".p10k.zsh", ".cache", ".config"]) {
          const from = path.join(homes, theme, file)
          if (fs.existsSync(from)) fs.cpSync(from, path.join(place.home, file), { recursive: true })
        }
        await attempt(`D2 ${theme}`, async () => {
          const run = await newTerminal(page)
          await sleep(6_000)
          const told: string[] = []
          for (let i = 0; i < 6; i += 1) {
            told.push(await probe(page, run))
            await sleep(250)
          }
          fact(`D2 ${theme}: what it can tell, untouched, 6 s on`, [...new Set(told)])
          await shot(page, `d2-${theme}-1`)
          const asked: boolean[] = []
          let title: string | undefined
          for (let i = 0; i < 3 && (await tabOf(page, run).count()) === 1; i += 1) {
            const answer = await askOnly(page, run, i === 0 ? `d2-${theme}-2-question` : undefined)
            asked.push(answer.asked)
            title ??= answer.title
          }
          fact(`D2 ${theme}: × asked`, { asked, title })
          if ((await tabOf(page, run).count()) === 1) fact(`D2 ${theme}: then stopped`, await close(page, run))
        })
      }
    } finally {
      await tidy(rig, pids)
    }
  })
}

// --- M7: how long a tab stays once it was told to stop ---

test("M7 from the press to when the tab is gone, and its name meanwhile", async () => {
  test.setTimeout(420_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  const pids: number[] = []
  const plain = writeWorker(place, "worker")
  const stubborn = writeWorker(place, "stubborn", true)
  const kinds: { kind: string; times: number; start?: (run: string) => Promise<number> }[] = [
    { kind: "nothing runs", times: 5 },
    { kind: "a program", times: 5, start: (run) => startWorker(page, run, plain.command) },
    { kind: "a program that ignores SIGHUP, SIGTERM and SIGINT", times: 3, start: (run) => startWorker(page, run, stubborn.command) },
  ]
  if (!isWindows) {
    kinds.push(
      { kind: "sleep", times: 5, start: async (run) => (await send(page, run, "sleep 300\r"), 0) },
      { kind: "sleep that ignores SIGHUP", times: 3, start: async (run) => (await send(page, run, "nohup sleep 300\r"), 0) },
      { kind: "sleep in the background", times: 3, start: async (run) => (await send(page, run, "sleep 300 &\r"), 0) },
    )
  }
  try {
    await turnOn(page, writeFakeAgent(place.home).cli)
    await openPane(page)
    const stay = await newTerminal(page)
    await answers(page, stay)
    pids.push(await pidOf(page, stay))
    for (const { kind, times, start } of kinds) {
      const seen: unknown[] = []
      for (let i = 0; i < times; i += 1) {
        await attempt(`M7 ${kind} ${i + 1}`, async () => {
          const run = await newTerminal(page)
          await answers(page, run)
          const shell = await pidOf(page, run)
          pids.push(shell)
          const program = (await start?.(run)) ?? 0
          if (program > 0) pids.push(program)
          // Long enough for the name of the program to be on the tab, also on Windows.
          await sleep(3_000)
          const name = (await tabNames(page)).at(-1)
          let programGone: Promise<number | null> = Promise.resolve(null)
          let shellGone: Promise<number | null> = Promise.resolve(null)
          const closing = await close(page, run, {
            onStopping: async () => {
              if (program > 0) programGone = endsWithin(program, 30_000)
              shellGone = endsWithin(shell, 30_000)
              if (i === 0) await shot(page, `m7-stopping-${kind.replace(/[^a-z]+/gi, "-").toLowerCase()}`)
            },
          })
          const meanwhile = closing.names.slice(0, -1).map((names) => names.at(-1))
          seen.push({ name, asked: closing.asked, title: closing.title, tabGoneMs: closing.tabGoneMs, namesMeanwhile: meanwhile, programGoneMs: program > 0 ? await programGone : undefined, shellGoneMs: await shellGone })
          const left = programs("sleep 300")
          rule(1, `M7 ${kind}: nothing runs on without a tab`, closing.tabGoneMs !== null && !isAlive(shell) && (program === 0 || !isAlive(program)) && left.length === 0, left.length)
          left.forEach(killNow)
          if (kind !== "nothing runs") rule(3, `M7 ${kind}: it asked first`, closing.asked)
        })
      }
      fact(`M7 ${kind}`, seen)
    }
    fact("M7 the runs that are left", (await runs(page)).map(({ host, status }) => `${host} ${status}`))
  } finally {
    await tidy(rig, pids)
  }
})
