import { expect, type Page } from "@playwright/test"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { step } from "./trace"

interface Gate { release?: () => void; writes: string[] }
declare global { interface Window { tc554Gate: Gate } }

// Hold only the first matching call. All real writes, except the explicitly
// rejected settings save in C3, still pass through the original methods.
export async function install(page: Page, mode: "reject" | "switch" | "comment" | "count" | "runs") {
  await page.evaluate(([id, action]) => {
    const gate: Gate = { writes: [] }
    window.tc554Gate = gate
    let armed = true
    const hold = async () => {
      armed = false
      await new Promise<void>(resolve => { gate.release = resolve })
      delete gate.release
    }
    if (action === "reject" || action === "switch") {
      type Data = { folderNames?: {log?: string} }
      const plugin = window.app.plugins.plugins[id] as { saveData(data: Data): Promise<void> }
      const save = plugin.saveData.bind(plugin)
      plugin.saveData = async data => {
        if (armed && data.folderNames?.log === "Log") {
          await hold()
          if (action === "reject") throw Error("tc554-injected-save-failure")
        }
        return save(data)
      }
      return
    }
    if (action === "runs") {
      // A log of an earlier month is read for the rename of its past runs only.
      type Read = (file: { path: string }) => Promise<string>
      const vault = window.app.vault as unknown as { read: Read }
      const read = vault.read.bind(vault)
      vault.read = async file => {
        const log = /^TaskChute\/Log\/(\d{4}-\d\d)-tasks\.json$/.exec(file.path)
        if (armed && log && log[1] < new Date().toISOString().slice(0, 7)) await hold()
        return read(file)
      }
      return
    }
    type Write = (file: string | {path: string}, payload: string, ...rest: unknown[]) => Promise<unknown>
    const vault = window.app.vault as unknown as Record<"modify" | "create", Write>
    for (const key of ["modify", "create"] as const) {
      const original = vault[key].bind(vault)
      vault[key] = async (file, payload, ...rest) => {
        const name = typeof file === "string" ? file : file.path
        if (/^TaskChute\/Logs?\/\d{4}-\d\d-state\.json$/.test(name) && payload.includes('"comments"')) {
          gate.writes.push(name)
          if (action === "comment" && armed && payload.includes("During the save")) await hold()
        }
        return original(file, payload, ...rest)
      }
    }
  }, [PLUGIN_ID, mode] as const)
}
export async function held(p: Page) {
  await expect.poll(() => p.evaluate(() => !!window.tc554Gate.release)).toBe(true)
  step("write held")
}
export async function release(p: Page) {
  await p.evaluate(() => window.tc554Gate.release!())
}
