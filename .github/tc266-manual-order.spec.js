const { test } = require("@playwright/test")
const { spawn } = require("node:child_process")
const { once } = require("node:events")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createInterface } = require("node:readline")
const { launchObsidian } = require("../tests/e2e/obsidian/launch")
const { PLUGIN_ID, OBSIDIAN_VERSION } = require("../tests/e2e/obsidian/paths")

const folders = { task: "Tasks", log: "Logs", project: "Projects", review: "Reviews", goal: "Goals" }
const seed = { dayCommentsEnabled: true, defaultReminderMinutes: 37, folderNames: folders, aiTaskEnabled: false }
const pluginDir = ".obsidian/plugins/" + PLUGIN_ID
const clock = () => process.hrtime.bigint()

function observe({ id, origin, names }) {
  const app = window.app
  const plugin = app.plugins.plugins[id]
  const tab = app.setting.activeTab
  const doc = tab.containerEl.ownerDocument
  const timer = window.require("process").hrtime
  const start = BigInt(origin)
  const now = () => Number((timer.bigint() - start) / 1000n)
  const events = []
  const key = "dayCommentsEnabled"
  const value = data => data?.defaultReminderMinutes === 37 && typeof data[key] === "boolean" ? data[key] : null
  const same = () => app.plugins.plugins[id] === plugin && app.setting.activeTab === tab &&
    tab.containerEl.ownerDocument === doc && tab.plugin === plugin
  const target = () => Array.from(doc.querySelectorAll(".setting-item-name"))
    .find(el => el.textContent.trim() === "Comments for the day" && el.getClientRects().length)
    ?.closest(".setting-item")?.querySelector(".checkbox-container")
  const on = () => target()?.classList.contains("is-enabled") ?? null
  let input = 0
  doc.addEventListener("click", event => {
    const at = now()
    const control = event.target.closest(".checkbox-container")
    if (control?.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent.trim() !== "Comments for the day") return
    events.push([at, "click", ++input, event.isTrusted, control.classList.contains("is-enabled"), same()])
  }, true)

  let pending = 0
  for (const [obj, method] of [[tab, "setControlValue"], [plugin, "saveSettings"], [plugin, "saveData"]]) {
    let count = 0
    const original = obj[method]
    obj[method] = function (...args) {
      if (method === "setControlValue" && args[0] !== key) return original.apply(this, args)
      const n = ++count
      const setting = method === "setControlValue" ? args[1] : value(method === "saveData" ? args[0] : plugin.settings)
      events.push([now(), method, n, input, typeof setting === "boolean" ? setting : null, same() && this === obj])
      pending++
      const result = original.apply(this, args)
      const finish = ok => {
        events.push([now(), method + "Done", n, ok])
        pending--
      }
      result.then(() => finish(true), () => finish(false))
      return result
    }
  }
  window.tc266 = {
    events,
    done: () => input >= 2 && !pending && events.filter(e => e[1] === "setControlValueDone").length >= 2,
    read: async () => {
      const loaded = await plugin.loadData()
      return [now(), same(), on(), value(plugin.settings), value(loaded),
        Object.entries(names).every(([k, v]) => loaded?.folderNames?.[k] === v)]
    },
    valid: () => same() && on() === true && value(plugin.settings) === true && !plugin.settings.aiTaskEnabled,
  }
}

test("two clicks on Comments for the day", async ({}, info) => {
  if (process.platform !== "linux" || os.homedir() === os.userInfo().homedir) throw Error("isolation")
  const report = { phase: "launch", starts: 0, file: [] }
  const home = info.outputPath("isolated")
  fs.mkdirSync(home, { recursive: true })
  let session, watcher, closed
  try {
    session = await launchObsidian({
      home, language: "en", workDir: info.outputPath("sample"),
      get obsidianExecutable() {
        if (++report.starts !== 1) throw Error("restart refused")
        return process.env.TASKCHUTE_E2E_OBSIDIAN
      },
      ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH || "",
      appAsar: "",
      seedVault: {
        ...Object.fromEntries(Object.values(folders).map(name => ["TaskChute/" + name, null])),
        [pluginDir + "/data.json"]: JSON.stringify(seed),
      },
    })
    const { page, vaultDir } = session
    report.phase = "installation"
    const dir = path.join(vaultDir, pluginDir)
    report.identical = ["manifest.json", "main.js", "styles.css"].every(file =>
      fs.readFileSync(file).equals(fs.readFileSync(path.join(dir, file))))
    report.pinned = await page.evaluate(pin => window.require("electron").ipcRenderer.sendSync("version") === pin, OBSIDIAN_VERSION)
    if (!report.identical || !report.pinned) throw Error("wrong build")

    report.phase = "settings"
    const popup = page.context().waitForEvent("page", { timeout: 5000 }).catch(() => null)
    await page.evaluate(id => {
      window.app.setting.open()
      window.app.setting.openTabById(id)
    }, PLUGIN_ID)
    const settings = (await popup) ?? page
    await settings.locator(".setting-item", { hasText: "Advanced settings" }).first().click()
    const toggle = settings.locator(".setting-item", { has: settings.getByText("Comments for the day", { exact: true }) })
      .locator(".checkbox-container:visible")
    await toggle.scrollIntoViewIfNeeded()
    const origin = clock()
    await page.evaluate(observe, { id: PLUGIN_ID, origin: String(origin), names: folders })
    const file = path.join(dir, "data.json")
    const read = async () => {
      const state = await page.evaluate(() => window.tc266.read())
      const data = JSON.parse(fs.readFileSync(file, "utf8"))
      return [...state, Number((clock() - origin) / 1000n),
        data.defaultReminderMinutes === 37 && typeof data.dayCommentsEnabled === "boolean" ? data.dayCommentsEnabled : null]
    }
    report.phase = "baseline"
    await page.waitForTimeout(1500)
    report.before = await read()
    if (!report.before.slice(1).every(Boolean) ||
        !await page.evaluate(() => window.tc266.valid() && !window.tc266.events.length)) throw Error("baseline")
    const box = await toggle.boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await settings.mouse.move(x, y)
    if (!await toggle.evaluate((el, pos) => el.contains(document.elementFromPoint(...pos)), [x, y])) throw Error("covered")

    report.phase = "observer"
    watcher = spawn("python3", [".github/tc266-manual-order.py", file, String(origin)], { stdio: ["pipe", "pipe", "ignore"] })
    closed = once(watcher, "close")
    const lines = createInterface({ input: watcher.stdout })
    lines.on("line", line => { if (line !== "ready") report.file.push(JSON.parse(line)) })
    const [first] = await Promise.race([once(lines, "line"), closed])
    if (first !== "ready") throw Error("watcher")
    report.phase = "clicks"
    await settings.mouse.click(x, y)
    await settings.mouse.click(x, y)
    await page.waitForFunction(() => window.tc266.done(), undefined, { timeout: 5000 })
    report.after = await read()
    await page.waitForTimeout(1500)
    report.quiet = await read()
    report.phase = "observed"
  } finally {
    if (watcher) {
      watcher.stdin.end()
      report.watcher = (await closed)[0]
    }
    if (session) {
      report.app = await session.page.evaluate(() => window.tc266?.events).catch(() => null)
      report.errors = session.errors.length
    }
    fs.writeFileSync(path.join(os.homedir(), "evidence.json"), JSON.stringify(report))
    await session?.close()
  }
  const pair = (name, check) => {
    const rows = report.app.filter(row => row[1] === name)
    return rows.length === 2 && rows.every(check)
  }
  const clicks = pair("click", ([, , n, trusted, on, same]) => trusted && same && on === (n === 1))
  const saves = ["setControlValue", "saveSettings", "saveData"].every(method =>
    pair(method, ([, , n, input, on, same]) => same && n === input && on === (n === 2)) &&
    pair(method + "Done", row => row[3]))
  if (!clicks || !saves || report.errors || report.watcher !== 0 ||
      !report.after.slice(1).every(Boolean) || !report.quiet.slice(1).every(Boolean)) throw Error("check observation")
})
