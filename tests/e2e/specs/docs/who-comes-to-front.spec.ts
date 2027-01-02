import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"

// LEV-757: who brings a tab to the front while today's list opens. A
// measurement, not a test to keep: it writes down every call and every change
// of the tab in front, and fails only when it could not measure.
//   npm run test:e2e -- specs/docs/who-comes-to-front.spec.ts
// The record is in the run's log, each line starting with [front].

interface Way {
  name: string
  /**
   * command: the plugin's own command.
   * obsidian: setViewState with active: true alone, no call of ours after it.
   * quiet: setViewState with active: false, and the tab shown by us at once.
   */
  open: "command" | "obsidian" | "quiet"
  /** loop: as in the spec that failed. opening: 50 ms after the list began to open. never: the user stays. */
  leave: "loop" | "opening" | "never"
  /** How much longer than its rows the list takes to open, in ms. */
  hold: number
}

const WAYS: Way[] = [
  { name: "1 the spec that failed", open: "command", leave: "loop", hold: 0 },
  { name: "2 the command, slow rows", open: "command", leave: "opening", hold: 800 },
  { name: "3 Obsidian alone, slow rows", open: "obsidian", leave: "opening", hold: 800 },
  { name: "4 active false and shown by us, slow rows", open: "quiet", leave: "opening", hold: 800 },
  { name: "5 the command, the user stays", open: "command", leave: "never", hold: 800 },
  { name: "6 active false and shown by us, the user stays", open: "quiet", leave: "never", hold: 800 },
]

async function measure(page: Page, way: Way): Promise<string[]> {
  return await page.evaluate(
    async ({ id, way }) => {
      type Fn = (this: unknown, ...args: unknown[]) => unknown
      interface View {
        getViewType(): string
        onOpen(): Promise<void>
      }
      interface Leaf {
        view?: View
        parent?: object
        setViewState(state: { type: string; active?: boolean }): Promise<void>
      }
      const { commands, viewRegistry, workspace } = window.app as unknown as {
        commands: { executeCommandById(id: string): boolean }
        viewRegistry: { viewByType: Record<string, (leaf: Leaf) => View> }
        workspace: {
          activeLeaf: Leaf | null
          getLeaf(newLeaf: boolean): Leaf
          getLeavesOfType(type: string): Leaf[]
          revealLeaf(leaf: Leaf): Promise<void>
          setActiveLeaf(leaf: Leaf, params: { focus: boolean }): void
          on(name: string, callback: (leaf: Leaf | null) => void): void
        }
      }
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      Object.assign(plugin.settings, { issueFeatureEnabled: true, issuesFolder: "Issues" })

      const TODAY = "taskchute-view"
      const sleep = (ms: number) => new Promise((next) => window.setTimeout(next, ms))
      const began = performance.now()
      const lines: string[] = []
      const note = (text: string) => lines.push(`+${(performance.now() - began).toFixed(1)}ms ${text}`)

      const numbers = new Map<object, number>()
      const leafName = (leaf: Leaf | null | undefined) => {
        if (!leaf) return "no tab"
        if (!numbers.has(leaf)) numbers.set(leaf, numbers.size + 1)
        return `tab${numbers.get(leaf)}:${leaf.view?.getViewType?.() ?? "no view"}`
      }
      const tell = (value: unknown): string => {
        if (!value || typeof value !== "object") return String(value)
        if ("setViewState" in value) return leafName(value as Leaf)
        const { type, active, focus } = value as Record<string, unknown>
        return JSON.stringify({ type, active, focus })
      }
      // Only whose code it is: a frame of Obsidian's is counted, not described.
      Error.stackTraceLimit = 40
      const who = () => {
        const frames = (new Error().stack ?? "").split("\n").slice(3).map((line) => {
          if (line.includes("taskchute-plus")) return `plugin(${line.trim().replace(/^at /, "").slice(0, 90)})`
          if (line.includes("app.js") || line.includes("app://")) return "Obsidian"
          return "spec"
        })
        return frames.filter((frame, i) => frame !== frames[i - 1]).join(" < ") || "nothing above it"
      }
      const watch = (owner: object, key: string, onLeaf: boolean) => {
        const methods = owner as Record<string, Fn | undefined>
        const original = methods[key]
        if (typeof original !== "function") {
          note(`(${key} is not there to be watched)`)
          return
        }
        methods[key] = function (...args) {
          const call = `${onLeaf ? `${leafName(this as Leaf)}.` : ""}${key}(${args.map(tell).join(", ")})`
          note(`CALL ${call} by ${who()}`)
          const result = original.apply(this, args)
          if (result instanceof Promise) {
            const ended = () => note(`END  ${call}`)
            result.then(ended, ended)
          }
          return result
        }
      }

      const first = workspace.getLeaf(false)
      note(`at the start: ${leafName(first)}`)
      watch(Object.getPrototypeOf(first) as object, "setViewState", true)
      if (first.parent) {
        watch(Object.getPrototypeOf(first.parent) as object, "selectTab", false)
        watch(Object.getPrototypeOf(first.parent) as object, "selectTabIndex", false)
      }
      watch(workspace, "revealLeaf", false)
      watch(workspace, "setActiveLeaf", false)
      workspace.on("active-leaf-change", (leaf) => note(`EVENT active-leaf-change ${leafName(leaf)}`))

      let opening = (): void => undefined
      const openingBegan = new Promise<void>((resolve) => (opening = resolve))
      for (const type of [TODAY, "taskchute-issues"]) {
        const create = viewRegistry.viewByType[type]
        viewRegistry.viewByType[type] = (leaf) => {
          const view = create(leaf)
          const onOpen = view.onOpen.bind(view)
          view.onOpen = async () => {
            note(`OPEN ${type} begins`)
            if (type === TODAY) opening()
            await onOpen()
            note(`OPEN ${type} has read its rows`)
            if (type === TODAY) await sleep(way.hold)
            note(`OPEN ${type} ends`)
          }
          return view
        }
      }

      const isSeen = (selector: string) =>
        Array.from(document.querySelectorAll<HTMLElement>(selector)).some((el) => el.offsetParent !== null)
      let before = ""
      const look = () => {
        const seen = [".taskchute-view-root", ".issues-view"].filter(isSeen).join(" and ") || "neither"
        const now = `SEEN ${seen}; current ${leafName(workspace.activeLeaf)}`
        if (now !== before) note(now)
        before = now
      }
      look()
      const timer = window.setInterval(look, 5)

      if (way.open === "command") {
        commands.executeCommandById(`${id}:open-taskchute-view`)
      } else {
        const leaf = workspace.getLeaf(false)
        void leaf.setViewState({ type: TODAY, active: way.open === "obsidian" })
        if (way.open === "quiet") {
          void workspace.revealLeaf(leaf)
          workspace.setActiveLeaf(leaf, { focus: true })
        }
      }
      if (way.leave === "loop") {
        while (!workspace.getLeavesOfType(TODAY).length) await sleep(0)
      } else {
        await openingBegan
        await sleep(50)
      }
      if (way.leave !== "never") {
        note("THE USER opens the issue screen")
        commands.executeCommandById(`${id}:open-issues`)
      }
      await sleep(way.hold + 3_000)
      window.clearInterval(timer)
      look()
      const focused = document.activeElement
      note(`at the end: ${before}; the keyboard is in ${focused?.tagName}.${focused?.className}`)
      return lines
    },
    { id: PLUGIN_ID, way },
  )
}

for (const way of WAYS) {
  test(`who comes to the front: ${way.name}`, async ({ obsidian }, testInfo) => {
    const lines = await measure(obsidian.page, way)
    for (const line of lines) console.log(`[front] ${way.name} | ${line}`)
    await testInfo.attach("front", { body: lines.join("\n"), contentType: "text/plain" })
    await obsidian.page.screenshot({ path: testInfo.outputPath("end.png") })
    expect(lines.some((line) => line.includes("OPEN taskchute-view ends"))).toBe(true)
  })
}
