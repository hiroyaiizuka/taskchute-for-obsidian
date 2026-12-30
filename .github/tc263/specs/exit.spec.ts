import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { data } from "./common"
import { notes, disk, read, intact } from "./samples"
import { step, record } from "./trace"

const id = "tc263-observer"
const control = process.env.GROUP === "exit-control"
const common = {defaultReminderMinutes:37, dayCommentsEnabled:true}
type Settings = Record<string,unknown>
interface Entry {
  doc:string
  event:string
  review?:boolean
  trusted?:boolean
  reason?:string
  source?:string
  posts?:boolean
  settings?:Settings
}

// The runner compares every persisted field without publishing raw settings.
function stamp(settings: Settings) {
  const {projectCommentsEnabled, ...rest} = settings
  const text = JSON.stringify(rest, (_key, value:unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b)))
      : value)
  return {digest:createHash("sha256").update(text).digest("hex"),
    project:Object.hasOwn(settings,"projectCommentsEnabled") ? projectCommentsEnabled : "unset"}
}

for (const scenario of ["off","on","reading"]) {
  const reading = scenario === "reading"
  const choice = reading ? undefined : scenario === "on"
  const initial = reading ? {...common, folderNames:{task:"Tasks", log:"Logs", project:"Projects", goal:"Goals"}}
    : {...common, projectCommentsEnabled:choice}
  test.describe(scenario, () => {
    test.use({seedVault: {
      ...notes, [data]: JSON.stringify(initial),
      ".obsidian/community-plugins.json": JSON.stringify([id, PLUGIN_ID]),
      [".obsidian/plugins/" + id + "/manifest.json"]: JSON.stringify({
        id, name:"Observer", author:"Test", version:"1.0.0", minAppVersion:"1.0.0", description:scenario,
      }),
      [".obsidian/plugins/" + id + "/main.js"]: fs.readFileSync(path.join(__dirname,"observer.cjs"),"utf8"),
    }})
    test("tc263 renderer change " + scenario, async ({obsidian}) => {
      const {page,vaultDir} = obsidian
      const events = () => page.evaluate((): Entry[] => JSON.parse(localStorage.getItem("tc263.trace") || "[]") as Entry[])
      const held = reading ? "read.held" : "held"
      const expected = {...common,projectCommentsEnabled:choice,review:true}
      await page.setViewportSize({width:390,height:844})
      step("hold")
      try {
        await expect.poll(async () => (await events()).some(e => e.doc === "old" && e.event === held)).toBe(true)
        expect.soft(disk(vaultDir)).toEqual({...expected,review:reading})
        expect.soft(intact(vaultDir)).toBe(true)
        step("switch")
        await page.evaluate(() => {
          localStorage.setItem("tc263.switched","1")
          const app = window.app as E2EObsidianApp & {emulateMobile(on:boolean):void}
          app.emulateMobile(true)
        })
        await expect(page.locator("body")).toHaveClass(/is-phone/)
        await page.waitForFunction(id => window.app?.workspace?.layoutReady && !!window.app.plugins.plugins[id],PLUGIN_ID)
        if (!reading) {
          await expect.poll(async () => (await events()).some(e => e.doc === "new" && e.event === "saveData.end" && e.review)).toBe(true)
        } else if (!control) {
          await expect.poll(async () => (await read(page)).live.projectCommentsEnabled).toBe(true)
        }
        step("new-document")
        const values = { ...await read(page), disk:disk(vaultDir) }
        const persisted = await readJsonFile<Settings>(path.join(vaultDir,data))
        const final = stamp(persisted)
        const loaded = await page.evaluate(id => {
          const plugin = window.app.plugins.plugins[id] as {loadData(): Promise<Settings>}
          return plugin.loadData()
        }, PLUGIN_ID)
        const reread = stamp(loaded)
        record("restart",{scenario,...values,final,loaded:reread,notes:intact(vaultDir)})
        expect.soft(persisted).toMatchObject(initial)
        expect.soft(reread).toEqual(final)
        expect.soft(values.live).toEqual({...expected, projectCommentsEnabled:reading && !control ? true : choice})
        expect.soft(values.reread).toEqual(expected)
        expect.soft(values.disk).toEqual(expected)
        expect.soft(final.project).toBe(choice ?? "unset")
        expect(intact(vaultDir)).toBe(true)
      } finally {
        const trace = (await events()).map(({settings,...e}) => settings ? {...e,...stamp(settings)} : e)
        record("exitTrace",{scenario,trace})
        const old = trace.filter(e => e.doc === "old")
        const before = old.findIndex(e => e.event === "beforeunload" && e.trusted)
        const hidden = old.findIndex(e => e.event === "pagehide" && e.trusted)
        const released = old.findIndex(e => e.event === (reading ? "read.released" : "released"))
        expect.soft(trace.filter(e => e.event === "start").map(e => e.doc)).toEqual(["old","new"])
        expect.soft(before).toBeGreaterThan(old.findIndex(e => e.event === held))
        expect.soft(released).toBeGreaterThan(before)
        expect.soft(hidden).toBeGreaterThan(released)
        const hold = old.find(e => e.event === held)
        if (reading) expect.soft(hold).toMatchObject({posts:true, source:control ? "control" : "discovery"})
        else expect.soft(hold).toMatchObject({review:true})
        expect.soft(trace.filter(e => e.event.endsWith(".error"))).toHaveLength(0)
        const writes = old.filter(e => ["saveSettings","saveData"].includes(e.event))
        expect.soft(writes.map(e => e.event)).toEqual(["saveSettings","saveData"])
        for (const e of writes) {
          expect.soft(e).toMatchObject({reason:"flushRememberedFolderNames", review:true, project:choice ?? "unset"})
          expect.soft(old.indexOf(e) < before).toBe(reading)
        }
      }
    })
  })
}
