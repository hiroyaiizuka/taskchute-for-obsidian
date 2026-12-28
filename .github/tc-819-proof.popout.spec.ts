import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { expect, test } from "../../fixtures"
import { enableAiTasks, PLUGIN_ID } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

const fixed = process.env.EDITION === "after"
const routes = ["natural", "middle", "right", "middle-confirm", "right-confirm"].flatMap(end =>
  ["middle", "right"].flatMap(typing => ["early", "settled"].map(moment => ({ end, typing, moment }))))

// The two interactive shells only read single keys. B can have a foreground job for the confirmation path.
const profile = String.raw`
case $- in *i*) ;; *) return ;; esac
test -t 0 || return
if ! test -s ~/starts; then
  echo $$ >> ~/starts
  python3 ~/probe.py "$$" A
else
  echo $$ >> ~/starts
  if test -f ~/busy; then
    python3 ~/probe.py "$$" B
  else
    stty raw -echo
    keys=""
    other=0
    report_b() {
      printf '{"shellPid":%d,"keys":"%s","other":%d,"atSeconds":%.6f}\n' "$$" "$keys" "$other" "$EPOCHREALTIME" >> ~/B.jsonl
    }
    report_b
    printf '\r\nORIGIN-B\r\n'
    while ! test -e ~/finish; do
      if IFS= read -r -s -n 1 -t 0.05 letter; then
        case "$letter" in
          p|n|z) keys="$keys$letter"; printf '\r\nKEY-B-%s\r\n' "$letter" ;;
          *) other=$((other+1)) ;;
        esac
        report_b
      fi
    done
  fi
fi
exit 0
`

for (const { end, typing, moment } of routes) {
  const route = [end, typing, moment].join("-")
  test("Bot terminal focus " + route, async ({ obsidian: { page }, home }) => {
    test.setTimeout(30000)
    page.setDefaultTimeout(6500)
    if (!home) throw Error("Missing isolated home")
    const prefix = process.env.PROOF + "/" + process.env.EDITION + "-" + route
    const log = (step: string, data: object) =>
      appendFileSync(prefix + ".jsonl", JSON.stringify({ step, at: Date.now(), ...data }) + "\n")
    const shot = (step: string) => page.screenshot({ path: prefix + "-" + step + ".png" })
    const confirm = end.endsWith("-confirm")
    if (confirm) writeFileSync(home + "/busy", "yes")
    writeFileSync(home + "/.bash_profile", profile)
    copyFileSync(process.env.PROOF + "/../.github/tc-819-proof.popout.py", home + "/probe.py")
    const sample = (side: string) => {
      const file = home + "/" + side + ".jsonl"
      const last = existsSync(file) && readFileSync(file, "utf8").split("\n").at(-2)
      return last ? JSON.parse(last) : null
    }
    const agent = writeFakeAgent(home)
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    await page.setViewportSize({ width: 2380, height: 900 })
    const right = page.locator(".mod-right-split .ai-chat")
    await page.keyboard.press("Control+p")
    await page.locator(".prompt-input:visible").first().fill("Open AI chats")
    await page.locator(".suggestion-item:visible", { hasText: /Open AI chats/i }).first().click()
    await expect(right).toBeVisible()
    const resize = async (width: number) => {
      await page.evaluate(size => {
        const ws = window.app.workspace as unknown as { rightSplit: { setSize(px: number): void } }
        ws.rightSplit.setSize(size)
      }, width)
      await expect(right).toHaveCSS("width", width + "px")
    }
    await resize(460)
    const bot = botView(page).locator(".ai-chat")
    const botId = await botView(page).locator("[data-bot].is-shown").first().getAttribute("data-bot")
    expect(botId).toBeTruthy()
    const middle = bot.locator(".ai-chat__input")
    const tab = (id: string) => right.locator('.ai-chat__open-tab[data-tab="' + id + '"]')
    const newTab = async (title: string) => {
      await bot.getByRole("button", { name: "New chat or terminal" }).click()
      await page.locator(".menu .menu-item", { hasText: title }).first().click()
    }
    await newTab("Claude")
    await expect(middle).toBeVisible()
    const create = async (side: string) => {
      log("create", { side })
      await newTab("New terminal")
      const visible = ".ai-chat__terminal:not(.is-hidden)"
      await expect(bot.locator(visible + " .xterm-rows")).toContainText("ORIGIN-" + side, { timeout: 10000 })
      const id = (await bot.locator(".ai-chat__tab.is-active").getAttribute("data-chat"))!
      expect(id).toMatch(/^ai-run-/)
      await tab(id).getByRole("tab").click()
      await expect(tab(id)).toHaveClass(/is-active/)
      await expect(right.locator(visible + " .xterm-rows")).toContainText("ORIGIN-" + side)
      await expect.poll(() => sample(side)?.keys).toBe("")
      log("right " + side, { id, botId, receiver: sample(side) })
      return { id, screen: await right.locator(visible + " .xterm").elementHandle() }
    }
    const a = await create("A")
    await page.waitForTimeout(400)
    const initial = sample("A")
    const b = await create("B")
    expect(a.id).not.toBe(b.id)
    await resize(560)
    await expect(middle).toBeVisible()
    await page.waitForTimeout(450)

    const trace = await page.evaluateHandle(({ pluginId, a, b }) => {
      type Run = { id: string; status: string; host: string; cols?: number; terminalBotId?: string; terminalSessionId?: string }
      type Manager = {
        runs: Map<string, { terminalListeners: Set<unknown>; terminalData: { chunks: string[] } }>
        getRuns(): Run[]
        onChange(cb: (r: Run, kind: string) => void): () => void
        sendTerminalInput(id: string, key: string): void
      }
      type Workspace = { getLeavesOfType(name: string): { view: {
        conversation?: unknown; terminals: Map<string, { adapter: { snapshotText(): string } }>
      } }[] }
      const manager = (window.app.plugins.plugins[pluginId] as { aiTaskManager: Manager }).aiTaskManager
      const view = (window.app.workspace as unknown as Workspace).getLeavesOfType("taskchute-ai-chat")[0].view
      const side = document.querySelector(".mod-right-split .ai-chat")!
      const original = [...manager.runs.get(a.id)!.terminalListeners][0]
      const label = (id: string) => id === a.id ? "A" : id === b.id ? "B" : "other"
      const selected = () => side.querySelector(".ai-chat__open-tab.is-active")?.getAttribute("data-tab")
      const focus = (el = document.activeElement) => {
        if (a.screen.contains(el)) return "A"
        if (b.screen.contains(el)) return "B"
        if (el?.matches(".bot-view .ai-chat__input")) return "middle"
        if (el?.closest(".taskchute-confirm-modal")) return "confirmation"
        if (el?.closest(".ai-chat__tab-close")) return "middle-close"
        if (el?.closest(".ai-chat__open-tab-close")) return "right-close"
        return el?.tagName ?? "none"
      }
      const middleValue = () => document.querySelector<HTMLTextAreaElement>(".bot-view .ai-chat__input")?.value
      const events: object[] = []
      const mark = (event: string, extra = {}) => {
        const row = { event, at: Date.now(), focus: focus(), middle: middleValue(), selected: selected(), ...extra }
        events.push(row)
        return row
      }
      const keys: { at: number; key: string; target: string; focus: string; selected?: string | null; trusted: boolean }[] = []
      const requests: { at: number; target: string; key: string }[] = []
      const keyName = (key: string) => /^[pnz]$/.test(key) ? key : "other"
      const rawSend = manager.sendTerminalInput
      manager.sendTerminalInput = function(id, key) {
        requests.push({ at: Date.now(), target: label(id), key: keyName(key) })
        return rawSend.call(this, id, key)
      }
      const clock = { exit: 0, update: 0 }
      const unwatch = manager.onChange((run, kind) => {
        if (run.id !== b.id) return
        const note = mark("B change", { kind, status: run.status })
        if (!["running", "stopping", "starting"].includes(run.status)) clock.exit ||= note.at
      })
      const observer = new MutationObserver(() => {
        if (clock.update || selected() !== a.id || b.screen.isConnected) return
        clock.update = mark("A shown and B removed").at
      })
      observer.observe(side, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] })
      const record = (event: Event) => {
        const target = focus(event.target as Element)
        if (event instanceof KeyboardEvent) {
          const key = keyName(event.key)
          const detail = { key, target, trusted: event.isTrusted }
          keys.push({ ...mark("keydown", detail), ...detail })
        } else mark(event.type, { target })
      }
      const kinds = ["pointerdown", "focusin", "click", "keydown", "input"]
      kinds.forEach(kind => document.addEventListener(kind, record, true))
      const marks = (text?: string | null) => text?.match(/ORIGIN-[AB]|KEY-[AB]-[pnz]/g) ?? []
      const snapshot = () => {
        const run = manager.runs.get(a.id)
        return {
          ...mark("snapshot"), clock, requests, keys,
          tabs: Array.from(side.querySelectorAll(".ai-chat__open-tab"), el => el.getAttribute("data-tab")),
          chat: !!view.conversation, subscriptions: run?.terminalListeners.size,
          sameListener: run?.terminalListeners.has(original),
          sameScreen: side.querySelector(".ai-chat__terminal:not(.is-hidden) .xterm") === a.screen,
          visible: !!a.screen.getClientRects().length, width: a.screen.querySelector(".xterm-screen")?.clientWidth,
          manager: marks(run?.terminalData?.chunks.join("")),
          buffer: marks(view.terminals.get(a.id)?.adapter.snapshotText()),
          drawn: marks(a.screen.querySelector(".xterm-rows")?.textContent),
          runs: manager.getRuns().filter(r => r.host === "shell").map(r => ({
            id: r.id, session: r.terminalSessionId, bot: r.terminalBotId, status: r.status, cols: r.cols,
          })),
        }
      }
      return { clock, snapshot, finish() {
        observer.disconnect()
        unwatch()
        manager.sendTerminalInput = rawSend
        kinds.forEach(kind => document.removeEventListener(kind, record, true))
        return { events, requests, clock }
      } }
    }, { pluginId: PLUGIN_ID, a, b })

    const snapshot = async (step: string) => {
      const state = await trace.evaluate(w => w.snapshot())
      const data = { ...state, A: sample("A"), B: sample("B"),
        starts: readFileSync(home + "/starts", "utf8").trim().split("\n").map(Number),
        agents: agent.starts().length, prompts: agent.received().filter(m => m.method === "session/prompt").length }
      log(step, data)
      return data
    }
    const central = typing === "middle"
    const early = moment === "early"
    try {
      if (central) await middle.click()
      else await right.locator(".ai-chat__terminal:not(.is-hidden) .xterm-screen").click()
      await page.keyboard.press("p")
      if (central) {
        await expect(middle).toHaveValue("p")
        await expect.poll(() => agent.received().some(m => m.method === "session/new")).toBe(true)
      } else await expect.poll(() => sample("B")?.keys).toBe("p")
      await page.waitForTimeout(650)
      const prior = await snapshot("before")
      await shot("before")
      expect(prior).toMatchObject({ selected: b.id, tabs: [a.id, b.id], chat: false, focus: central ? "middle" : "B",
        A: { keys: "" }, B: { keys: central ? "" : "p" }, middle: central ? "p" : "", subscriptions: 1, sameListener: true })
      expect(prior.starts).toEqual([initial.shellPid, prior.B.shellPid])
      expect(prior.runs.filter(r => r.status === "running" && r.bot === botId && r.session === r.id)).toHaveLength(2)
      let asked = false
      if (end === "natural") {
        writeFileSync(home + "/finish", "done")
      } else {
        const closing = end.startsWith("middle") ? bot.locator('.ai-chat__tab[data-chat="' + b.id + '"]') : tab(b.id)
        await closing.hover()
        await closing.locator(".ai-chat__tab-close, .ai-chat__open-tab-close").click()
        const choice = await page.waitForFunction(w => {
          if (w.clock.exit) return "exited"
          if (document.querySelector(".taskchute-confirm-modal")) return "asked"
          return false
        }, trace, { polling: 5, timeout: 10000 })
        asked = await choice.jsonValue() === "asked"
        if (asked) {
          await shot("confirmation")
          await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
        }
      }
      // The trusted key goes to whatever Chromium has focused when it arrives.
      await page.waitForFunction(w => !!w.clock.exit, trace, { polling: 5, timeout: 12000 })
      if (!early) {
        await page.waitForFunction(w => !!w.clock.update, trace, { polling: 5, timeout: 5000 })
        await page.waitForTimeout(60)
      }
      await page.keyboard.press("n")
      const typed = await snapshot("just typed")
      await page.waitForFunction(w => !!w.clock.update, trace, { polling: 5, timeout: 5000 })
      await page.waitForTimeout(650)
      const settled = await snapshot("after update")
      await shot("after")
      const press = typed.keys.find(k => k.key === "n")
      const { exit, update } = settled.clock
      const inTime = !!press && exit > 0 && update >= exit && press.at >= exit && (early ? press.at < update && press.selected === b.id :
        press.at >= update && press.selected === a.id)
      const requests = (key: string) => settled.requests.filter(r => r.key === key).map(r => r.target)
      log("timing", { exit, update, asked, inTime, press, nRequests: requests("n"), delay: press && press.at - exit })
      expect.soft(inTime).toBe(true)
      expect.soft(asked).toBe(confirm)
      expect.soft(settled.keys.map(k => k.key)).toEqual(["p", "n"])
      expect.soft(settled.keys.every(k => k.trusted)).toBe(true)
      expect.soft(requests("p")).toEqual(central ? [] : ["B"])
      expect.soft(settled).toMatchObject({ selected: a.id, tabs: [a.id], chat: false,
        sameListener: true, subscriptions: 1, sameScreen: true, visible: true, starts: prior.starts,
        A: { shellPid: initial.shellPid, receiver: initial.receiver, sameShell: true, other: 0 },
        B: { shellPid: prior.B.shellPid, keys: central ? "" : "p", other: 0 }, prompts: 0 })
      const live = settled.runs.filter(r => r.status === "running")
      expect.soft(live).toEqual([{ id: a.id, session: a.id, bot: botId, status: "running", cols: settled.A.cols }])
      expect.soft(settled.A.cols).toBeGreaterThan(initial.cols)
      if (inTime) {
        const misplaced = !fixed && !early
        const inMiddle = central && end === "natural" && !misplaced
        if (misplaced) expect.soft(press?.target).toBe("A")
        else expect.soft(press?.target).not.toBe("A")
        if (inMiddle) expect.soft(press?.target).toBe("middle")
        const retained = central && press?.target === "middle"
        expect.soft(settled.middle).toBe(retained ? "pn" : central ? "p" : "")
        if (early && press?.target === "B") {
          expect.soft([[], ["B"]]).toContainEqual(requests("n"))
        } else expect.soft(requests("n")).toEqual(misplaced ? ["A"] : [])
        expect.soft(settled.A.keys).toBe(misplaced ? "n" : "")
        if (fixed) expect.soft(settled.focus).not.toBe("A")
      }
      expect.soft(settled.agents).toBe(central ? 1 : 0)
      expect.soft(settled.requests.filter(r => r.key === "other")).toHaveLength(0)
      const history = ["ORIGIN-A", ...(settled.A.keys === "n" ? ["KEY-A-n"] : [])]
      for (const marks of [settled.manager, settled.buffer, settled.drawn]) expect.soft(marks).toEqual(history)
      await tab(a.id).getByRole("tab").click()
      await page.keyboard.press("z")
      await page.waitForTimeout(600)
      const explicit = await snapshot("explicit")
      await shot("explicit")
      expect.soft(explicit).toMatchObject({ focus: "A", selected: a.id, sameScreen: true, sameListener: true, subscriptions: 1,
        starts: prior.starts, prompts: 0, middle: settled.middle, B: settled.B,
        A: { keys: settled.A.keys + "z", shellPid: initial.shellPid, receiver: initial.receiver, sameShell: true, other: 0 } })
      expect.soft(explicit.requests.filter(r => r.key === "z").map(r => r.target)).toEqual(["A"])
      expect.soft(explicit.keys.map(k => k.key)).toEqual(["p", "n", "z"])
      for (const marks of [explicit.manager, explicit.buffer, explicit.drawn]) expect.soft(marks).toEqual([...history, "KEY-A-z"])
    } catch (error) {
      await snapshot("interrupted")
      await shot("interrupted")
      throw error
    } finally {
      log("events", await trace.evaluate(w => w.finish()))
    }
  })
}
