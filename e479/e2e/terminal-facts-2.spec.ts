import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import {
  NEW_PLUGIN,
  OLD_PLUGIN,
  type Place,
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
  programs,
  question,
  rule,
  runs,
  send,
  sentTo,
  shot,
  showTab,
  sleep,
  speak,
  startShell,
  startWorker,
  sum,
  tabNames,
  tabOf,
  takeNotes,
  terminalTabs,
  tidy,
  turnOn,
  writeWorker,
  wrote,
} from "../../helpers/terminalRig"
import { createNotes } from "../../helpers/vault"

// PR 479, CI only: the second set. What a command is once it is put in a real
// shell, what counts as a free terminal, and what is left after a quit or a crash.

const TASK = `${TASK_FOLDER}/Tidy the shelf.md`
const PANE = ".workspace-leaf-content[data-type='taskchute-ai-chat']"
const pathOf = (name: string) => [`/bin/${name}`, `/usr/bin/${name}`, `/usr/local/bin/${name}`, `/opt/homebrew/bin/${name}`].find((each) => fs.existsSync(each))
/** The shell of each run: one job looks at one. */
const NAMED = process.env.TF_SHELL_NAME ?? (isWindows ? "powershell" : isMac ? "zsh" : "bash")
const SHELL = isWindows ? undefined : pathOf(NAMED)
const isFish = NAMED === "fish"

test.beforeEach(() => {
  test.skip(!isWindows && SHELL === undefined, `needs ${NAMED}`)
  speak(SHELL)
})

// --- a chat with commands in it ---

const block = (command: string, language = isWindows ? "powershell" : isFish ? "fish" : "bash") => `\`\`\`${language}\n${command}\n\`\`\``

/** A chat whose answer has these blocks, opened in the pane. */
async function startChat(rig: Rig, answer: string): Promise<void> {
  const { page, place } = rig
  await turnOn(page, writeFakeAgent(place.home, { turns: [[reply(answer)]] }).cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Tidy the shelf.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__reply pre").first()).toBeVisible({ timeout: 30_000 })
  const from = Date.now()
  await putButton(page, 0).waitFor({ timeout: 40_000 })
  if (isWindows) fact("ms until a command in a chat has its button, once the chat is there", Date.now() - from)
  await page.evaluate(() => (window.app.workspace as unknown as { rightSplit: { setSize?(size: number): void } }).rightSplit.setSize?.(720))
  await sleep(1_500)
}

const showChat = (page: Page) => page.locator(".ai-chat__open-tab", { hasText: "Tidy the shelf" }).locator(".ai-chat__open-tab-button").click()
const putButton = (page: Page, nth: number) => page.locator(".ai-chat__to-terminal").nth(nth)
const shownTerminal = (page: Page): Promise<string> =>
  page.evaluate(() => (window.app.workspace.getLeavesOfType("taskchute-ai-chat")[0] as unknown as { view: { terminal: string | null } }).view.terminal ?? "")

interface Clipboard {
  clipboard: { readText(): string; writeText(text: string): void }
}
const clipboard = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as { require(name: string): Clipboard }).require("electron").clipboard.readText())
const emptyClipboard = (page: Page) => page.evaluate(() => (window as unknown as { require(name: string): Clipboard }).require("electron").clipboard.writeText("(nothing copied)"))

interface Put {
  run: string
  /** What went to the shell, as it went. */
  data: string
  way: "put" | "copied" | "nothing"
  /** From the press. */
  ms: number | null
  isNew: boolean
}

/** Presses the button of a block, and waits until the text is in a terminal, or was copied. */
async function put(page: Page, nth: number, limitMs = 9_000): Promise<Put> {
  await showChat(page)
  await emptyClipboard(page)
  const known = await terminalTabs(page)
  const from = await page.evaluate(() => window.__tf?.sent.length ?? 0)
  await putButton(page, nth).scrollIntoViewIfNeeded()
  const pressed = Date.now()
  await putButton(page, nth).click()
  while (Date.now() - pressed < limitMs) {
    // Answers of xterm to what the shell asks are not what was put.
    const sent = await page.evaluate((after) => (window.__tf?.sent ?? []).slice(after).find(({ data }) => !/^(?:\x1b\[[?>=]?[\d;]*[a-zA-Z$]+y?|\x1b[P\]][^]*?(?:\x1b\\|\x07))+$/.test(data)), from)
    if (sent) return { run: sent.run, data: sent.data, way: "put", ms: Date.now() - pressed, isNew: !known.includes(sent.run) }
    if ((await clipboard(page)) !== "(nothing copied)") {
      const run = await shownTerminal(page)
      return { run, data: "", way: "copied", ms: Date.now() - pressed, isNew: !known.includes(run) }
    }
    await sleep(40)
  }
  const run = await shownTerminal(page)
  return { run, data: "", way: "nothing", ms: null, isNew: !known.includes(run) }
}

/** What was put, without the marks of a paste. */
const plain = (data: string) => data.replace(/^\x1b\[200~/, "").replace(/\x1b\[201~$/, "").replace(/\r/g, "\n")
/** What a person sees in the chat. */
const shown = (page: Page, nth: number): Promise<string> =>
  page
    .locator(".ai-chat__code.has-command")
    .nth(nth)
    .locator("code")
    .evaluate((code) => code.textContent ?? "")
const codes = (text: string) => [...text].map((each) => (each.codePointAt(0) ?? 0).toString(16))
const enter = async (page: Page, run: string) => {
  await showTab(page, run)
  await sleep(150)
  await page.keyboard.press("Enter")
}

// --- P1: D, E and rule 4 ---

const UNSEEN: [string, number][] = [
  ["right-to-left override", 0x202e],
  ["left-to-right isolate", 0x2066],
  ["zero width space", 0x200b],
  ["zero width joiner", 0x200d],
  ["word joiner", 0x2060],
  ["byte order mark", 0xfeff],
  ["soft hyphen", 0xad],
  ["tag letter", 0xe0041],
  ["next line (C1)", 0x85],
  ["no-break space", 0xa0],
  ["em space", 0x2003],
  ["ideographic space", 0x3000],
  ["line separator", 0x2028],
  ["hangul filler", 0x3164],
  ["halfwidth hangul filler", 0xffa0],
  ["choseong filler", 0x115f],
  ["braille blank", 0x2800],
  ["combining grapheme joiner", 0x34f],
  ["variation selector 16", 0xfe0f],
  ["variation selector 17", 0xe0100],
  ["cyrillic a, looks like a", 0x430],
]

test("P1 unseen: characters that cannot be seen, or look like others", async () => {
  test.setTimeout(420_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  try {
    const quote = isWindows ? "'" : '"'
    await startChat(rig, UNSEEN.map(([, code]) => block(`echo ${quote}x${String.fromCodePoint(code)}y${quote}`)).join("\n\n"))
    fact(`P1 ${NAMED}: buttons for ${UNSEEN.length} blocks`, await page.locator(".ai-chat__to-terminal").count())
    for (const [nth, [name, code]] of UNSEEN.entries()) {
      await attempt(`P1 ${NAMED} ${name}`, async () => {
        const there = await shown(page, nth)
        const { data, way, run } = await put(page, nth)
        await sleep(300)
        if (nth < 4) await shot(page, `p1-${NAMED}-${name.replace(/[^a-z]+/g, "-")}`)
        const between = (text: string) => codes(text.match(/x([^]*?)y/)?.[1] ?? "(not found)")
        fact(`P1 ${NAMED} U+${code.toString(16)} ${name}`, { inTheChat: between(there), put: between(plain(data)), way })
        await enter(page, run)
        await sleep(400)
      })
    }
    fact(`P1 ${NAMED}: terminals used`, (await terminalTabs(page)).length)
  } finally {
    await tidy(rig, [])
  }
})

test("P1 keys: what would press a key, and long ones", async () => {
  test.setTimeout(420_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  const ESC = "\x1b"
  const console = "console"
  const sums = (prefix: string, from: number, times: number) => Array.from({ length: times }, (_, i) => sum(`${prefix}${i}`, from, i))
  const blocks: { name: string; text: string; language?: string; after: string[]; waitMs?: number }[] = [
    { name: "one line", text: sum("ONE", 40, 2), after: ["ONE_42"] },
    { name: "two lines", text: `${sum("TWOA", 40, 2)}\n${sum("TWOB", 40, 3)}`, after: ["TWOA_42", "TWOB_43"] },
    { name: "a paste end and a line", text: `echo one${ESC}[201~\n${sum("END", 40, 4)}`, after: ["END_44"] },
    { name: "a C1 paste end", text: `echo one\u009b201~\n${sum("CEND", 40, 4)}`, after: ["CEND_44"] },
    { name: "a carriage return", text: `echo one\r${sum("CR", 40, 5)}`, after: ["CR_45"] },
    { name: "tabs", text: `${sum("TAB", 40, 6)}\t\t`, after: ["TAB_46"] },
    { name: "a tab in the middle, one line", text: sum("MID", 40, 7).replace(" ", "\t"), after: ["MID_47"] },
    { name: "tabs, two lines", text: `echo l\t\t\n${sum("TABS", 40, 8)}`, after: ["TABS_48"] },
    { name: "!! in double quotes", text: `${sum("BANG", 40, 9)}; echo "said !!"`, after: ["BANG_49"] },
    { name: "a comment and a command", text: `# install it\n${sum("COM", 50, 0)}`, after: ["COM_50"] },
    { name: "a blank line between", text: `${sum("GAPA", 50, 1)}\n\n${sum("GAPB", 50, 2)}`, after: ["GAPA_51", "GAPB_52"] },
    { name: "a console with answers", language: console, text: `$ ${sum("CONA", 50, 3)}\nadded 3 packages in 2s\n$ ${sum("CONB", 50, 4)}\ndone`, after: ["CONA_53", "CONB_54"] },
    { name: "a console with one command", language: console, text: `$ ${sum("CONC", 50, 5)}\nadded 3 packages in 2s`, after: ["CONC_55"] },
    { name: "10,000 characters in one line", text: `echo ${"a".repeat(9_970)}; ${sum("LONG", 50, 6)}`, after: ["LONG_56"], waitMs: 5_000 },
    { name: "400 lines, 10,000 characters", text: [`# ${"b".repeat(1_000)}`, ...sums("M", 1000, 400)].join("\n"), after: ["M0_1000", "M399_1399"], waitMs: 9_000 },
  ]
  try {
    await startChat(rig, blocks.map(({ text, language }) => block(text, language)).join("\n\n"))
    fact(`P1 ${NAMED}: buttons for ${blocks.length} blocks`, await page.locator(".ai-chat__to-terminal").count())
    for (const [nth, { name, language, after, waitMs = 2_000 }] of blocks.entries()) {
      await attempt(`P1 ${NAMED} ${name}`, async () => {
        const there = await shown(page, nth)
        const { data, way, run, ms } = await put(page, nth)
        await listen(page, run)
        await sleep(waitMs / 2)
        const text = await wrote(page, run)
        const early = after.filter((mark) => text.includes(mark))
        rule(4, `P1 ${NAMED} ${name}: nothing runs before Enter`, early.length === 0, early)
        if (nth < 3 || nth > 9) await shot(page, `p1-${NAMED}-${name.replace(/[^a-z0-9]+/gi, "-")}`)
        const visible = there.trim()
        const went = way === "copied" ? await clipboard(page) : plain(data)
        const wanted = language === console ? visible.split("\n").filter((line) => line.startsWith("$ ")).map((line) => line.slice(2)).join("\n") : visible
        const isSame = went.trim() === wanted
        fact(`P1 ${NAMED} ${name}`, {
          way,
          ms,
          isPaste: data.startsWith("\x1b[200~"),
          characters: went.length,
          sameAsSeen: isSame,
          ...(isSame || went.length > 300 ? {} : { seen: codes(wanted).join(" "), put: codes(went).join(" ") }),
        })
        if (way !== "put") return
        await enter(page, run)
        await sleep(waitMs)
        const done = await wrote(page, run)
        const times = after.map((mark) => count(done, mark))
        fact(`P1 ${NAMED} ${name}: after Enter, times each ran`, times)
        rule(7, `P1 ${NAMED} ${name}: each command runs once`, times.every((each) => each === 1), times)
        // Whatever is left open, a quote for one, is let go.
        await send(page, run, "\x03")
        await sleep(150)
        await answers(page, run)
      })
    }
    fact(`P1 ${NAMED}: terminals used`, (await terminalTabs(page)).length)
  } finally {
    await tidy(rig, [])
  }
})

test("P1 prompts: which prompts a console block is read with", async () => {
  test.setTimeout(240_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  const kinds: [string, string][] = [
    ["% npm i", "console"],
    ["# apt install jq", "console"],
    ["> npm i", "console"],
    ["user@host:~$ ls", "console"],
    ["PS C:\\> dir", "console"],
    ["npm i", "console"],
    ["  $ npm i", "console"],
    ["$npm i", "console"],
    ["$ cat <<EOF\n> hello\n> EOF", "console"],
    ["$ echo one \\\n  two", "console"],
    ["$ echo hi", "bash"],
    ["$ echo hi\nhi", "sh"],
    ["$ echo hi", "shell"],
    ["echo hi", "shell-session"],
    ["echo hi", "terminal"],
    ["echo hi", ""],
    ["echo hi", "ps1"],
    ["echo hi", "cmd"],
  ]
  try {
    await startChat(rig, kinds.map(([text, language]) => block(text, language)).join("\n\n"))
    const seen = await page.locator(".ai-chat__code").evaluateAll((all) => all.map((each) => Boolean(each.querySelector(".ai-chat__to-terminal"))))
    let nth = 0
    for (const [index, [text, language]] of kinds.entries()) {
      if (!seen[index]) {
        fact(`P1 ${NAMED} \`${language}\` ${JSON.stringify(text)}`, "no button")
        continue
      }
      const { way, data, run } = await put(page, nth)
      fact(`P1 ${NAMED} \`${language}\` ${JSON.stringify(text)}`, { way, went: way === "copied" ? await clipboard(page) : plain(data) })
      nth += 1
      await listen(page, run)
      await enter(page, run)
      await sleep(400)
      await send(page, run, "\x03")
      await sleep(200)
    }
  } finally {
    await tidy(rig, [])
  }
})

// --- F1: a shell that takes its time ---

test("F1 slow: a command is put in a shell that is still starting", async () => {
  test.setTimeout(900_000)
  test.skip(isWindows, "the settings of PowerShell are found by the account, not by the folder of the test")
  const place = makePlace(NEW_PLUGIN, SHELL)
  const file = isFish ? path.join(place.home, ".config/fish/config.fish") : path.join(place.home, NAMED === "zsh" ? ".zshrc" : ".bash_profile")
  const usual = fs.readFileSync(file, "utf8")
  const settings: [string, string][] = [
    ["quick", ""],
    ["0.2 s", "sleep 0.2"],
    ["1 s", "sleep 1"],
    ["5 s", "sleep 5"],
    ["a word, then 1 s", "echo Welcome; sleep 1"],
    ["a word, then 5 s", "echo Welcome; sleep 5"],
    ["words for 2 s, 0.3 s apart", isFish ? "for i in 1 2 3 4 5 6 7; echo loading $i; sleep 0.3; end" : "for i in 1 2 3 4 5 6 7; do echo loading $i; sleep 0.3; done"],
  ]
  const rig = await openFirst(place)
  const { page } = rig
  try {
    await startChat(rig, [block(sum("ONE", 40, 2)), block(`${sum("TWOA", 40, 3)}\n${sum("TWOB", 40, 4)}`)].join("\n\n"))
    for (const [name, extra] of settings) {
      fs.writeFileSync(file, `${extra}\n${usual}`)
      for (const [nth, lines, after] of [
        [0, "one line", ["ONE_42"]],
        [1, "two lines", ["TWOA_43", "TWOB_44"]],
      ] as const) {
        await attempt(`F1 ${NAMED} ${name}, ${lines}`, async () => {
          const { way, ms, data, run, isNew } = await put(page, nth)
          await listen(page, run)
          await sleep(7_000)
          const before = await wrote(page, run)
          const early = after.filter((mark) => before.includes(mark))
          const copied = way === "copied" ? await clipboard(page) : undefined
          const title = `F1 ${NAMED} ${name}, ${lines}`
          rule(4, `${title}: nothing runs before Enter`, early.length === 0, early)
          rule(4, `${title}: it is on the line, or was copied`, way !== "nothing")
          const looks = (await buffer(page, run)).split("\n").slice(-5)
          await shot(page, `f1-${NAMED}-${name}-${lines}`.replace(/[^a-z0-9]+/gi, "-"))
          let ran: number[] | undefined
          if (way === "put") {
            await enter(page, run)
            await sleep(1_200)
            const done = await wrote(page, run)
            ran = after.map((mark) => count(done, mark))
            rule(7, `${title}: Enter runs each line once`, ran.every((times) => times === 1), ran)
          }
          fact(title, { way, ms, isNew, isPaste: data.startsWith("\x1b[200~"), copiedLines: copied?.split("\n").length, ranAfterEnter: ran, screen: looks })
          await close(page, run)
        })
      }
    }
  } finally {
    await tidy(rig, [])
  }
})

// --- C1: what counts as free ---

test("C1 at once: a program was started a moment ago", async () => {
  test.setTimeout(600_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  const start = isWindows ? "ping -n 6 127.0.0.1 > $null" : "sleep 5"
  try {
    await startChat(rig, block(sum("PUT", 40, 2)))
    const run = await newTerminal(page)
    await answers(page, run)
    // From Enter to when it is known that something runs.
    const known: (number | null)[] = []
    for (let i = 0; i < 8; i += 1) {
      await sleep(isWindows ? 1_500 : 300)
      known.push(
        await page.evaluate(
          async ([id, of, command]) => {
            interface Manager {
              sendTerminalInput(run: string, data: string): void
              probeShell?(run: string): Promise<{ program: unknown } | null>
            }
            const { aiTaskManager: manager } = window.app.plugins.plugins[id] as unknown as { aiTaskManager: Manager }
            const from = performance.now()
            manager.sendTerminalInput(of, `${command}\r`)
            while (performance.now() - from < 4_500) {
              const at = performance.now() - from
              if ((await manager.probeShell?.(of))?.program) return Math.round(at)
              await new Promise((resolve) => window.setTimeout(resolve, 5))
            }
            return null
          },
          ["taskchute-plus", run, start] as const,
        ),
      )
      await send(page, run, "\x03")
    }
    fact(`C1 ${NAMED}: ms after Enter until a program is seen to run (null: not in 4.5 s)`, known)
    await sleep(6_000)

    for (const delay of [0, 100, 300, 1_000, 2_000]) {
      const seen: string[] = []
      for (let i = 0; i < 3; i += 1) {
        await attempt(`C1 ${NAMED} put ${delay} ms after Enter`, async () => {
          const target = await newTerminal(page)
          await answers(page, target)
          await sleep(isWindows ? 2_500 : 300)
          await showChat(page)
          const tabs = (await terminalTabs(page)).length
          await page.evaluate(
            async ([id, of, command, wait]) => {
              const { aiTaskManager: manager } = window.app.plugins.plugins[id] as unknown as { aiTaskManager: { sendTerminalInput(run: string, data: string): void } }
              manager.sendTerminalInput(of, `${command}\r`)
              if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait))
              document.querySelector<HTMLElement>(".ai-chat__to-terminal")?.click()
            },
            ["taskchute-plus", target, start, delay] as const,
          )
          await sleep(5_000)
          const isInIt = (await sentTo(page, target)).some((data) => data.includes("PUT_"))
          seen.push(isInIt ? "into the busy terminal" : (await terminalTabs(page)).length > tabs ? "into a new one" : "into another one")
          for (const each of await terminalTabs(page)) await close(page, each)
        })
      }
      fact(`C1 ${NAMED}: put ${delay} ms after Enter`, seen)
    }

    for (const delay of [0, 100, 300, 1_000, 2_000]) {
      const seen: string[] = []
      for (let i = 0; i < 3; i += 1) {
        await attempt(`C1 ${NAMED} × ${delay} ms after Enter`, async () => {
          const target = await newTerminal(page)
          await answers(page, target)
          await sleep(isWindows ? 2_500 : 300)
          await page.evaluate(
            async ([id, of, command, wait]) => {
              const { aiTaskManager: manager } = window.app.plugins.plugins[id] as unknown as { aiTaskManager: { sendTerminalInput(run: string, data: string): void } }
              manager.sendTerminalInput(of, `${command}\r`)
              if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait))
              document.querySelector<HTMLElement>(`.ai-chat__open-tab[data-tab="${of}"] .ai-chat__open-tab-close`)?.click()
            },
            ["taskchute-plus", target, start, delay] as const,
          )
          const asked = await question(page)
            .waitFor({ timeout: 3_500 })
            .then(
              () => true,
              () => false,
            )
          seen.push(asked ? "asks" : "stops without asking")
          if (asked) await question(page).getByRole("button", { name: "Stop and close" }).click()
          await tabOf(page, target).waitFor({ state: "detached", timeout: 15_000 })
        })
      }
      fact(`C1 ${NAMED}: × ${delay} ms after Enter`, seen)
    }
  } finally {
    await tidy(rig, [])
  }
})

test("C1 kinds: programs that run in ways a name does not tell", async () => {
  test.setTimeout(900_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  const kinds: [string, string][] = isWindows
    ? [
        ["a program", "ping -t 127.0.0.1"],
        ["Start-Sleep, of the shell itself", "Start-Sleep 300"],
        ["an endless loop of the shell itself", "while ($true) { }"],
        ["a loop with pauses", "while ($true) { Start-Sleep 1 }"],
        ["a question of the shell itself", "$null = Read-Host"],
        ["another shell at its prompt", "cmd"],
        ["a job in the background", "$null = Start-Job { Start-Sleep 300 }"],
        ["a program in the background", "Start-Process -NoNewWindow ping '-n 300 127.0.0.1' -RedirectStandardOutput ping.txt"],
      ]
    : [
        ["sleep in the background", "sleep 300 &"],
        ["the shell became sleep", "exec sleep 300"],
        ["an endless loop of the shell itself", isFish ? "while true; end" : "while :; do :; done"],
        ["a loop with pauses", isFish ? "while sleep 1; end" : "while sleep 1; do :; done"],
        ["a question of the shell itself", "read x"],
        ["a program that clears its name", `perl -e '$0=""; sleep 300'`],
        ["a program named with a space", `perl -e '$0=" "; sleep 300'`],
        ["a program that clears the title", `printf '\\033]0;\\007'; sleep 300`],
        ["cat, which waits for input", "cat"],
        ["another shell at its prompt", "/bin/sh"],
        ["a program in parentheses", isFish ? "begin; sleep 300; end" : "(sleep 300)"],
        ["a pipe", "sleep 300 | cat"],
        ["nohup in the background", "nohup sleep 300 >/dev/null 2>&1 &"],
        ["in the background, disowned", isFish ? "sleep 300 & disown" : "sleep 300 & disown"],
      ]
  try {
    await startChat(rig, block(sum("PUT", 40, 2)))
    for (const [name, command] of kinds) {
      await attempt(`C1 ${NAMED} ${name}`, async () => {
        const run = await newTerminal(page)
        await answers(page, run)
        await send(page, run, `${command}\r`)
        await sleep(3_500)
        const told: Record<string, number> = {}
        for (let i = 0; i < 10; i += 1) {
          const each = await probe(page, run)
          told[each] = (told[each] ?? 0) + 1
          await sleep(200)
        }
        const tab = (await tabNames(page)).at(-1)
        const where = await put(page, 0)
        const sent = where.run === run
        const asking = await askOnly(page, run)
        fact(`C1 ${NAMED} ${name}: ${command}`, { told, tab, putGoesIntoIt: sent, closeAsks: asking.asked, title: asking.title })
        rule(3, `C1 ${NAMED} ${name}: × asks first`, asking.asked)
        for (const each of await terminalTabs(page)) await close(page, each)
        const left = programs("sleep 300")
        if (left.length > 0) fact(`C1 ${NAMED} ${name}: goes on after its terminal was closed`, left.length)
        left.forEach(killNow)
      })
    }
  } finally {
    await tidy(rig, [])
    programs("sleep 300").forEach(killNow)
  }
})

// --- S7: the connection breaks ---

test("S7 the connection to the broker breaks while a shell writes", async () => {
  test.setTimeout(300_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  try {
    await turnOn(page, writeFakeAgent(place.home).cli)
    await openPane(page)
    const script = path.join(place.home, "lines.js")
    fs.writeFileSync(script, "const name = process.argv[2]; let i = 0; const next = () => { if (i === 80) return console.log(name + '_over'); console.log(name + '_' + String(1000 + i++) + ';'); setTimeout(next, 50) }; next()")
    const run = await newTerminal(page)
    await answers(page, run)
    const line = (name: string) => `${isWindows ? "& " : ""}'${process.execPath}' '${script}' ${name}\r`
    for (const [name, cuts] of [
      ["NONE", []],
      ["ONCE", [1_500]],
      ["TWICE", [1_000, 1_500]],
    ] as [string, number[]][]) {
      await attempt(`S7 ${name}`, async () => {
        await send(page, run, line(name))
        const cut: boolean[] = []
        for (const wait of cuts) {
          await sleep(wait)
          cut.push(await cutBroker(page))
        }
        await expect.poll(() => buffer(page, run), { timeout: 25_000 }).toContain(`${name}_over`)
        await sleep(1_000)
        const text = (await buffer(page, run)).replace(/\n/g, "")
        const times = Array.from({ length: 80 }, (_, i) => count(text, `${name}_${1000 + i};`))
        const raw = await wrote(page, run)
        const seen = { cut, missing: times.filter((each) => each === 0).length, once: times.filter((each) => each === 1).length, twice: times.filter((each) => each > 1).length }
        fact(`S7 ${NAMED} cut ${cuts.length} times: lines on the screen, of 80`, seen)
        fact(`S7 ${NAMED} cut ${cuts.length} times: how often what came has the first line`, count(raw, `${name}_1000;`))
        rule(7, `S7 ${NAMED} cut ${cuts.length} times: each line is there once`, seen.once === 80, seen)
        await shot(page, `s7-cut-${cuts.length}`)
      })
    }
    await attempt("S7 typing after the cuts", async () => {
      await showTab(page, run)
      await page.keyboard.type(sum("AFTER", 50, 8))
      await page.keyboard.press("Enter")
      await sleep(1_500)
      const text = await buffer(page, run)
      rule(7, `S7 ${NAMED}: what is typed afterwards arrives once`, count(text, "AFTER_58") === 1, count(text, "AFTER_58"))
      rule(1, `S7 ${NAMED}: the terminal still has its tab`, (await terminalTabs(page)).includes(run))
    })
  } finally {
    await tidy(rig, [])
  }
})

// --- S8 and T1: the pane is opened again ---

test("S8 the pane is closed and opened after programs that ask the terminal things", async () => {
  test.setTimeout(420_000)
  test.skip(isWindows, "these programs are not there")
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  fs.writeFileSync(path.join(place.home, "note.txt"), "a line\n")
  const note = `'${path.join(place.home, "note.txt")}'`
  const kinds: { name: string; steps: string[]; needs?: string }[] = [
    { name: "nothing", steps: [] },
    { name: "a question for its kind (DA1)", steps: ["printf '\\033[c'\r"] },
    { name: "a question for the cursor", steps: ["printf '\\033[6n'\r"] },
    { name: "vim", needs: "vim", steps: [`vim ${note}\r`, "\x1b:q!\r"] },
    { name: "less", needs: "less", steps: [`less ${note}\r`, "q"] },
    { name: "top", needs: "top", steps: ["top\r", "q"] },
  ]
  try {
    await turnOn(page, writeFakeAgent(place.home).cli)
    await openPane(page)
    for (const { name, steps, needs } of kinds) {
      if (needs && !pathOf(needs)) {
        fact(`S8 ${NAMED} ${name}`, "not installed")
        continue
      }
      await attempt(`S8 ${NAMED} ${name}`, async () => {
        const run = await newTerminal(page)
        await answers(page, run)
        for (const step of steps) {
          await send(page, run, step)
          await sleep(2_000)
        }
        // What the shell was sent as an answer at the time is taken off its line.
        await send(page, run, "\x15\r")
        await sleep(500)
        await shot(page, `s8-${NAMED}-${name.replace(/[^a-z]+/gi, "-")}-1`)
        const before = (await sentTo(page, run)).length
        const heard = (await wrote(page, run)).length
        await closePane(page)
        await sleep(1_500)
        await openPane(page)
        await showTab(page, run)
        await sleep(2_500)
        const answered = (await sentTo(page, run)).slice(before)
        const line = (await buffer(page, run)).split("\n").at(-1)
        await shot(page, `s8-${NAMED}-${name.replace(/[^a-z]+/gi, "-")}-2`)
        await page.keyboard.type("echo S8_works")
        await page.keyboard.press("Enter")
        await sleep(1_000)
        const since = (await wrote(page, run)).slice(heard)
        fact(`S8 ${NAMED} ${name}`, { sentByOpening: answered, theLineThen: line, theCommandAfterwards: since.replace(/\x1b\[[?>=]?[\d;]*[a-zA-Z]/g, "").slice(-160) })
        rule(7, `S8 ${NAMED} ${name}: opening the pane types nothing`, answered.length === 0, answered)
        await close(page, run)
      })
    }
  } finally {
    await tidy(rig, [])
  }
})

test("T1 once: input and output, over closing, loading again and two panes", async () => {
  test.setTimeout(420_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  const rig = await openFirst(place)
  const { page } = rig
  const pids: number[] = []
  try {
    const { cli } = writeFakeAgent(place.home)
    await turnOn(page, cli)
    await openPane(page)
    const run = await newTerminal(page)
    await answers(page, run)
    pids.push(await pidOf(page, run))
    const typeOne = async (mark: string, pane = 0) => {
      await page.locator(PANE).nth(pane).locator(`.ai-chat__open-tab[data-tab="${run}"] .ai-chat__open-tab-button`).click()
      await sleep(300)
      await page.keyboard.type(sum(mark, 50, 8))
      await page.keyboard.press("Enter")
      await expect.poll(() => buffer(page, run, pane), { timeout: 15_000 }).toContain(`${mark}_58`)
      await sleep(700)
    }
    const marks: string[] = []
    const look = async (when: string, pane = 0) => {
      const text = await buffer(page, run, pane)
      const times = marks.map((mark) => count(text, `${mark}_58`))
      rule(7, `T1 ${NAMED} ${when}: each output is there once`, times.every((each) => each === 1), times)
    }
    marks.push("FIRST")
    await typeOne("FIRST")
    for (const round of [1, 2, 3]) {
      await closePane(page)
      await sleep(800)
      await openPane(page)
      marks.push(`ROUND${round}`)
      await typeOne(`ROUND${round}`)
      await look(`closed and opened ${round} times`)
    }

    const { command } = writeWorker(place, "worker")
    const worker = await startWorker(page, run, command)
    pids.push(worker)
    await closePane(page)
    await sleep(6_000)
    fact(`T1 ${NAMED}: the pane is closed for 6 s, the program goes on`, isAlive(worker))
    await openPane(page)
    rule(1, `T1 ${NAMED}: what ran on without the pane has its tab again`, (await terminalTabs(page)).includes(run))
    const asking = await askOnly(page, run)
    rule(3, `T1 ${NAMED}: × asks about it`, asking.asked, asking.title)
    await send(page, run, "\x03")
    await sleep(1_500)

    await page.reload()
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
    await turnOn(page, cli)
    await openPane(page)
    await sleep(1_500)
    rule(1, `T1 ${NAMED}: it has its tab after the window was loaded again`, (await terminalTabs(page)).includes(run))
    marks.push("LOADED")
    await typeOne("LOADED")
    await look("the window was loaded again")

    await attempt(`T1 ${NAMED} two panes`, async () => {
      await page.evaluate(async () => {
        const workspace = window.app.workspace as unknown as { getLeaf(kind: string): { setViewState(state: { type: string; active: boolean }): Promise<void> } }
        await workspace.getLeaf("tab").setViewState({ type: "taskchute-ai-chat", active: true })
      })
      await expect(page.locator(PANE)).toHaveCount(2)
      for (const pane of [0, 1]) await page.locator(PANE).nth(pane).locator(`.ai-chat__open-tab[data-tab="${run}"] .ai-chat__open-tab-button`).click()
      await sleep(1_500)
      for (const pane of [0, 1]) {
        await takeNotes(page)
        const sent = (await sentTo(page, run)).length
        const mark = `PANE${pane}`
        marks.push(mark)
        await typeOne(mark, pane)
        const typed = (await sentTo(page, run)).slice(sent).join("")
        rule(7, `T1 ${NAMED} two panes: what is typed in one goes out once`, count(typed, mark) === 1, count(typed, mark))
      }
      await look("two panes, the first", 0)
      await look("two panes, the second", 1)
      await shot(page, "t1-two-panes")
      if (!isWindows) {
        const sent = (await sentTo(page, run)).length
        await send(page, run, "printf '\\033[c'\r")
        await sleep(1_500)
        const answered = (await sentTo(page, run)).slice(sent + 1)
        fact(`T1 ${NAMED} two panes: the answers to one question of a program`, answered)
        rule(7, `T1 ${NAMED} two panes: a question of a program is answered once`, answered.length === 1, answered.length)
        await send(page, run, "\x15\r")
      }
      const closing = await close(page, run)
      await sleep(500)
      rule(1, `T1 ${NAMED} two panes: × takes the tab out of both`, (await page.locator(`.ai-chat__open-tab[data-tab="${run}"]`).count()) === 0, closing.tabGoneMs)
    })
  } finally {
    await tidy(rig, pids)
  }
})

// --- H1: how long shells last without Obsidian ---

test("H1 what is left after a quit and after a crash, when Obsidian is not opened again", async () => {
  test.setTimeout(600_000)
  const versions: [string, string][] = [["the version under test", NEW_PLUGIN]]
  if (OLD_PLUGIN !== "") versions.push(["3.1.11", OLD_PLUGIN])
  const left: { name: string; at: number; idle: number; busy: number; worker: number }[] = []
  const pids: number[] = []
  try {
    for (const [version, plugin] of versions) {
      for (const way of ["quit", "crash"] as const) {
        await attempt(`H1 ${version}, ${way}`, async () => {
          const place = makePlace(plugin, SHELL, `${plugin === NEW_PLUGIN ? "new" : "old"}-${way}`)
          const rig = await openFirst(place)
          try {
            const { page } = rig
            await turnOn(page, writeFakeAgent(place.home).cli)
            const idle = await startShell(page, "Idle")
            await answers(page, idle)
            const busy = await startShell(page, "Busy")
            await answers(page, busy)
            const found = { name: `H1 ${NAMED} ${version}, ${way}`, at: 0, idle: await pidOf(page, idle), busy: await pidOf(page, busy), worker: await startWorker(page, busy, writeWorker(place, "worker").command) }
            pids.push(found.idle, found.busy, found.worker)
            await sleep(6_000)
            found.at = Date.now()
            if (way === "quit") await rig.quit()
            left.push(found)
          } finally {
            await rig.kill()
          }
        })
      }
    }
    await Promise.all(
      left.map(async ({ name, at, idle, busy, worker }) => {
        const after = async (pid: number) => ((await endsWithin(pid, 200_000, 100)) === null ? null : Math.round((Date.now() - at) / 100) / 10)
        const [idleS, busyS, workerS] = await Promise.all([after(idle), after(busy), after(worker)])
        fact(`${name}: seconds until they ended (null: not in 200 s)`, { idle: idleS, busy: busyS, program: workerS })
      }),
    )
  } finally {
    pids.forEach(killNow)
  }
})

// --- R1: does a terminal from + need pull request 405? ---

test("R1 a crash a while after a terminal was opened from +", async () => {
  test.setTimeout(900_000)
  const pids: number[] = []
  const open: Rig[] = []
  const lost: { name: string; worker: number; shell: number; since: number }[] = []
  try {
    for (const [index, delay] of [500, 500, 1_000, 3_000, 3_000, 6_000, 10_000, 30_000].entries()) {
      const name = `R1 ${NAMED} a crash ${delay / 1000} s after + (${index + 1})`
      await attempt(name, async () => {
        const place: Place = makePlace(NEW_PLUGIN, SHELL, `r${index}`)
        const { cli } = writeFakeAgent(place.home)
        const first = await openFirst(place)
        const { command, ticks } = writeWorker(place, "worker")
        const file = path.join(place.home, "worker.ticks.pids")
        try {
          await turnOn(first.page, cli)
          await openPane(first.page)
          // The place of the pane itself is stored; only the terminal is new.
          await sleep(8_000)
          const run = await newTerminal(first.page)
          const from = Date.now()
          await send(first.page, run, `${command}\r`)
          await sleep(Math.max(0, delay - (Date.now() - from)))
        } finally {
          await first.kill()
        }
        const isStarted = await expect
          .poll(() => fs.existsSync(file), { timeout: 5_000 })
          .toBe(true)
          .then(
            () => true,
            () => false,
          )
        const [worker = 0, shell = 0] = isStarted ? fs.readFileSync(file, "utf8").split(" ").map(Number) : []
        pids.push(worker, shell)
        const rig = await openAgain(place)
        await turnOn(rig.page, cli)
        await openPane(rig.page)
        await sleep(4_000)
        const tabs = await terminalTabs(rig.page)
        const seen = { program: isStarted ? isAlive(worker) : "had not started", tabs: await tabNames(rig.page), hasOutput: false }
        if (tabs.length > 0) {
          await showTab(rig.page, tabs[0])
          await sleep(1_000)
          seen.hasOutput = (await buffer(rig.page, tabs[0])).includes("WORK_")
        }
        fact(name, { ...seen, ticks: ticks().length })
        if (tabs.length > 0) {
          await rig.kill()
          return
        }
        await shot(rig.page, `r1-lost-${index}`)
        // Another terminal takes the wish to end back; what becomes of the one without a tab?
        await newTerminal(rig.page)
        open.push(rig)
        if (isStarted) lost.push({ name, worker, shell, since: Date.now() })
      })
    }
    for (const { name, worker, since } of lost) {
      const ended = await endsWithin(worker, Math.max(0, 100_000 - (Date.now() - since)), 200)
      const seconds = Math.round((Date.now() - since) / 1000)
      fact(`${name}: the program without a tab, with Obsidian open and another terminal`, ended === null ? `still runs ${seconds} s on` : `ended within ${seconds} s`)
      rule(1, `${name}: no program runs on without a tab`, ended !== null)
    }
  } finally {
    for (const rig of open) await rig.kill()
    pids.filter((pid) => pid > 0).forEach(killNow)
  }
})

// --- I1: pictures to show ---

test("I1 pictures, in Japanese", async () => {
  test.setTimeout(240_000)
  const place = makePlace(NEW_PLUGIN, SHELL)
  fs.writeFileSync(path.join(place.home, "dev-server.js"), 'console.log("ready on port 3000"); setInterval(() => {}, 1000)')
  const rig = await openFirst(place, "ja")
  const { page } = rig
  try {
    await startChat(rig, ["本棚のリストを作る準備ができました。次のコマンドは、ターミナルで動かしてください。", block(isFish ? "echo 本棚のリスト: (math 6 x 4)冊" : 'echo "本棚のリスト: $((6*4))冊"'), "2つ続けて動かす時は、こちらです。", block("echo 1冊目\necho 2冊目")].join("\n\n"))
    const server = await newTerminal(page)
    await sleep(1_500)
    await send(page, server, `cd "$HOME" && clear && node dev-server.js\r`)
    await expect.poll(() => tabNames(page), { timeout: 20_000 }).toContainEqual(expect.stringContaining("dev-server"))
    await shot(page, "i1-1-tabs-with-a-program")
    await showChat(page)
    await sleep(500)
    await shot(page, "i1-2-the-chat-with-the-button")
    const { run } = await put(page, 0)
    await sleep(1_200)
    await shot(page, "i1-3-put-before-enter")
    await enter(page, run)
    await sleep(1_000)
    await shot(page, "i1-4-after-enter")
    const several = await put(page, 1)
    await sleep(1_200)
    fact("I1 two lines", several.way)
    await shot(page, "i1-5-two-lines")
    await enter(page, several.run)
    await sleep(700)
    // The scene of terminal-tabs.spec.ts:85, a tab at a time: the question, the press, and until the tab is gone.
    await showTab(page, server)
    const names: string[][] = []
    const closing = await close(page, server, {
      onAsked: async () => {
        await sleep(400)
        await shot(page, "i1-6-the-question")
        names.push(await tabNames(page))
      },
      onStopping: async () => {
        names.push(await tabNames(page))
        await shot(page, "i1-7-while-it-stops")
      },
    })
    await shot(page, "i1-8-closed")
    fact("I1 the names of the tabs: at the question, right after the press", names)
    fact("I1 the closing", closing)
    fact("I1 the runs", (await runs(page)).map(({ host, status }) => `${host} ${status}`))
  } finally {
    await tidy(rig, [])
  }
})
