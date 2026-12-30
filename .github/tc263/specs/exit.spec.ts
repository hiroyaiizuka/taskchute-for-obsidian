import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { seed, disk, read, intact, expected } from "./samples"
import { step, record } from "./trace"

const id = "tc263-observer"
test.use({seedVault: {
  ...seed,
  ".obsidian/community-plugins.json": JSON.stringify([id, PLUGIN_ID]),
  [".obsidian/plugins/" + id + "/manifest.json"]: JSON.stringify({
    id, name:"Observer", author:"Test", version:"1.0.0", minAppVersion:"1.0.0", description:"Disposable",
  }),
  [".obsidian/plugins/" + id + "/main.js"]: fs.readFileSync(path.join(__dirname,"observer.cjs"),"utf8"),
}})
interface Entry {doc:string, event:string, review?:boolean, trusted?:boolean, leaving?:boolean}
test("tc263 renderer change", async ({obsidian}) => {
  const {page,vaultDir} = obsidian
  const events = () => page.evaluate((): Entry[] => JSON.parse(localStorage.getItem("tc263.trace") || "[]") as Entry[])
  await page.setViewportSize({width:390,height:844})
  step("hold")
  await expect.poll(async () => (await events()).some(e => e.doc === "old" && e.event === "held" && e.review)).toBe(true)
  expect.soft(disk(vaultDir)).toEqual({...expected(false),review:false})
  step("switch")
  try {
    await page.evaluate(() => {
      localStorage.setItem("tc263.switched","1")
      const app = window.app as E2EObsidianApp & {emulateMobile(on:boolean):void}
      app.emulateMobile(true)
    })
    await expect(page.locator("body")).toHaveClass(/is-phone/)
    await page.waitForFunction(id => window.app?.workspace?.layoutReady && !!window.app.plugins.plugins[id],PLUGIN_ID)
    await expect.poll(async () => (await events()).some(e => e.doc === "new" && e.event === "saveData.end" && e.review)).toBe(true)
    step("new-document")
    const values = { ...await read(page), disk:disk(vaultDir) }
    record("restart",{...values,notes:intact(vaultDir)})
    for (const s of Object.values(values)) expect.soft(s).toEqual({...expected(false),review:true})
    expect(intact(vaultDir)).toBe(true)
  } finally {
    const trace = await events()
    record("exitTrace",{trace})
    const old = trace.filter(e => e.doc === "old")
    const before = old.findIndex(e => e.event === "beforeunload" && e.trusted)
    const hidden = old.findIndex(e => e.event === "pagehide" && e.trusted)
    const released = old.findIndex(e => e.event === "released" && e.leaving)
    expect.soft(trace.filter(e => e.event === "start").map(e => e.doc)).toEqual(["old","new"])
    expect.soft(before).toBeGreaterThan(-1)
    expect.soft(released).toBeGreaterThan(before)
    expect.soft(hidden).toBeGreaterThan(released)
    expect.soft(old.slice(before+1).filter(e => ["saveSettings","saveData"].includes(e.event))).toHaveLength(0)
    expect.soft(trace.filter(e => e.event.endsWith(".error"))).toHaveLength(0)
  }
})
