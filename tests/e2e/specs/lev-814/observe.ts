import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"
import type { App, WorkspaceLeaf } from "obsidian"
import type { Page } from "@playwright/test"
import type { FakeAgent } from "../../helpers/fakeAgent"

export const out = process.env.MENU_OUT!
export const version = process.env.MENU_VERSION!
export const save = (name: string, data: unknown) => fs.writeFileSync(path.join(out, name + ".json"), JSON.stringify(data, null, 2))
export const x11 = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8", timeout: 3000 }).trim()
export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
export const chat = (page: Page) => page.locator('.workspace-leaf-content[data-type="taskchute-ai-chat"]')
export const group = (page: Page, name = "Zeta") => chat(page).locator(`.ai-chat__group[data-note="Projects/${name}.md"]:visible`)
export const more = (page: Page) => group(page).locator('.ai-chat__group-head button[aria-haspopup="menu"]')
export const row = (page: Page, name = "Zeta") => page.locator(`.bot-view__row[data-project="Projects/${name}.md"]`)

type Plugin = {
  saveSettings(): Promise<void>
  saveData(data: unknown): Promise<void>
  loadData(): Promise<{ pinnedProjects?: string[] }>
  bots?: { store: { loaded: boolean } }
  licenseManager: { isActive(): boolean }
}

function install() {
  const { workspace, vault, metadataCache } = window.app as unknown as App
  const plugin = window.app.plugins.plugins["taskchute-plus"] as Plugin
  const writes = { settings: 0, data: 0 }
  const settings = plugin.saveSettings.bind(plugin)
  const data = plugin.saveData.bind(plugin)
  plugin.saveSettings = () => { writes.settings++; return settings() }
  plugin.saveData = value => { writes.data++; return data(value) }
  const ids = new WeakMap<object, number>()
  let nextId = 0
  const id = (obj: object) => {
    if (!ids.has(obj)) ids.set(obj, ++nextId)
    return ids.get(obj)
  }
  const owner = (doc?: Document) => !doc ? null : doc === document ? "main" : "pop"
  const focus = () => ({
    activeWindow: owner(window.activeWindow?.document),
    activeLeaf: owner(workspace.activeLeaf?.getContainer().doc),
    activeType: workspace.activeLeaf?.view.getViewType(),
    activeLeafId: workspace.activeLeaf ? id(workspace.activeLeaf) : null,
    recent: owner(workspace.getMostRecentLeaf()?.getContainer().doc),
    loaded: plugin.bots?.store.loaded,
  })
  const events: (ReturnType<typeof focus> & { project?: string; title?: string | null; trusted: boolean; window: string | null; time: number })[] = []
  const notices: { time: number; window: string | null; text: string | null }[] = []
  const observed = new WeakSet<Document>()
  function observe(doc: Document) {
    if (observed.has(doc)) return
    observed.add(doc)
    doc.addEventListener("click", event => {
      const el = (event.target as Element)?.closest?.(".menu-item, .ai-chat__icon-button, .bot-view__more")
      if (!el) return
      events.push({ time: Date.now(), window: owner(doc), trusted: event.isTrusted, ...focus(),
        project: el.closest<HTMLElement>(".ai-chat__group")?.dataset.note,
        title: el.querySelector(".menu-item-title")?.textContent ?? el.getAttribute("aria-label") })
    }, true)
    new MutationObserver(records => {
      for (const record of records) for (const node of Array.from(record.addedNodes)) {
        if (node.nodeType !== 1) continue
        const el = node as Element
        const notice = el.matches(".notice") ? el : el.querySelector(".notice")
        if (notice) notices.push({ time: Date.now(), window: owner(doc), text: notice.textContent })
      }
    }).observe(doc.body, { childList: true, subtree: true })
  }
  observe(document)
  const snapshot = async () => {
    const leaves: WorkspaceLeaf[] = []
    workspace.iterateAllLeaves(leaf => { leaves.push(leaf) })
    const docs = new Set([document, ...leaves.map(l => l.getContainer().doc)])
    const windows = Array.from(docs, doc => {
      observe(doc)
      const tabs = leaves.filter(l => l.getContainer().doc === doc).map(l => {
        const view = l.view.containerEl
        const screen = view.querySelector(".project-screen")
        return { id: id(l), type: l.view.getViewType(), visible: !!view.getClientRects().length, screenVisible: !!screen?.getClientRects().length,
          project: view.querySelector<HTMLElement>(".bot-view__row.is-shown[data-project]")?.dataset.project,
          title: screen?.querySelector(".project-screen__title")?.textContent,
          tab: screen?.querySelector<HTMLElement>(".project-screen__tabs .is-active")?.dataset.tab,
          section: screen?.querySelector<HTMLElement>("[data-section].is-targeted")?.dataset.section }
      })
      const groups = Array.from(doc.querySelectorAll<HTMLElement>(".ai-chat__group[data-note]"))
        .filter(el => el.getClientRects().length).map(el => ({
          path: el.dataset.note, head: id(el.querySelector(".ai-chat__group-head")!),
          buttons: Array.from(el.querySelectorAll(".ai-chat__group-head button"), b => b.getAttribute("aria-label")),
        }))
      return { window: owner(doc), doc: id(doc), width: doc.defaultView?.innerWidth,
        x: doc.defaultView?.screenX, tabHeaders: doc.querySelectorAll(".workspace-tab-header").length,
        count: tabs.length, empty: tabs.filter(t => t.type === "empty").length, tabs, groups,
        menu: Array.from(doc.querySelectorAll(".menu .menu-item-title"), item => item.textContent),
        notices: Array.from(doc.querySelectorAll(".notice"), n => n.textContent) }
    })
    const file = vault.getFileByPath("Projects/Zeta.md")
    return { time: Date.now(), ...focus(), events, notices, windows, writes,
      pro: plugin.licenseManager.isActive(), pins: (await plugin.loadData())?.pinnedProjects ?? [],
      zeta: file ? { id: id(file), generation: Number(metadataCache.getFileCache(file)?.frontmatter?.generation) } : null }
  }
  const probe = { snapshot }
  Object.assign(window, { menuProbe: probe })
  return probe
}

export async function instrument(page: Page) {
  await page.evaluate(install)
}

async function read(page: Page) {
  return page.evaluate(() => (window as unknown as { menuProbe: ReturnType<typeof install> }).menuProbe.snapshot())
}
export type State = Awaited<ReturnType<typeof read>>
export const centers = (s: State) => s.windows.flatMap(w => w.tabs.filter(t => t.type === "taskchute-bot").map(t => ({ ...t, window: w.window })))
export const heads = (s: State) => s.windows.flatMap(w => w.groups)

export class Evidence {
  pop?: Page
  moved = false
  mainId = ""
  popId = ""
  failures: string[] = []
  unobserved: string[] = []

  unknown(reason: string) {
    this.unobserved.push(this.name + " " + reason)
    this.record({ unobserved: reason })
  }
  private name = ""
  private log: object[] = []
  private baseline: number

  constructor(readonly main: Page, readonly agent: FakeAgent) {
    this.baseline = agent.messages().length
  }

  record(data: object) {
    this.log.push(data)
    save(this.name, { version, sample: true, log: this.log })
  }

  problem(kind: "preparation" | "comparison" | "product" | "capture", reason: string) {
    const category = kind === "product" && version !== "final" ? "comparison" : kind
    this.record({ category, reason })
    this.failures.push(this.name + " " + category + " " + reason)
  }

  check(valid: boolean, reason: string) {
    if (!valid) this.problem("product", reason)
  }

  async step(name: string, fn: () => Promise<void>) {
    this.name = name
    this.log = []
    const start = this.failures.length
    this.record({ started: Date.now() })
    try {
      await fn()
    } catch (error) {
      this.problem("preparation", String(error).split("\n")[0].slice(0, 240))
    }
    if (this.failures.length > start) {
      try {
        await this.snap("issue", true)
        for (const page of [this.main, this.pop]) {
          if (page && !page.isClosed() && await page.locator(".menu:visible, .modal:visible").count()) await page.keyboard.press("Escape")
        }
      } catch (error) {
        this.problem("capture", String(error).split("\n")[0])
      }
    }
    this.record({ finished: Date.now(), issues: this.failures.length - start })
  }

  current() {
    return read(this.main)
  }

  async snap(label: string, png = false) {
    const state = await this.current()
    const sent = this.agent.messages().length - this.baseline
    this.record({ label, sent, state })
    this.check(sent === 0, "unexpected prompt")
    if (png) {
      for (const [win, page] of [["main", this.main], ["pop", this.pop]] as const) {
        if (!page) continue
        try {
          await page.screenshot({ path: path.join(out, this.name + "-" + label + "-" + win + ".png"), timeout: 3000 })
        } catch (error) {
          this.problem("capture", win + " " + String(error).split("\n")[0])
        }
      }
    }
    return state
  }
}
