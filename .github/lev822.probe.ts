import {test,expect} from "../../fixtures"
import {PLUGIN_ID} from "../../helpers/aiTask"
import fs from "node:fs"
import path from "node:path"
const data = ".obsidian/plugins/taskchute-plus/data.json"
const note="TaskChute/Projects/One.md"
test.describe.configure({timeout:22000})
for(const explicit of [false,true]) test.describe(explicit ? "explicit off" : "unset",()=>{
const seed = {defaultReminderMinutes:37,dayCommentsEnabled:true,...(explicit?{projectCommentsEnabled:false}:{})}
test.use({seedVault:{[data]:JSON.stringify(seed),[note]:"---\nstatus: todo\n---\n"}})
test.afterEach(async ({obsidian},info)=>{
  const rows=obsidian.consoleLines.filter(x=>x.includes("TRACE822")||x.includes("[pageerror]")||x.includes("failed to read JSON"))
  const current=await obsidian.page.evaluate(id=>{
    const s=(window.app.plugins.plugins[id] as any)?.settings
    return {phone:document.body.classList.contains("is-phone"),pc:s?.projectCommentsEnabled,reminder:s?.defaultReminderMinutes,day:s?.dayCommentsEnabled}
  },PLUGIN_ID)
  const msg=(explicit?"off ":"unset ")+info.title+" "+info.repeatEachIndex+"\n"+rows.join("\n")+"\n"
  fs.appendFileSync("evidence/probe.txt",msg)
  console.log(msg)
  const raw=fs.readFileSync(path.join(obsidian.vaultDir,data),"utf8")
  fs.appendFileSync("evidence/probe.txt",JSON.stringify({current,length:raw.length})+"\n")
  const state=JSON.parse(raw)
  const intact=fs.readFileSync(path.join(obsidian.vaultDir,note),"utf8")==="---\nstatus: todo\n---\n"
  fs.appendFileSync("evidence/probe.txt",JSON.stringify({diskReminder:state.defaultReminderMinutes,day:state.dayCommentsEnabled,pc:state.projectCommentsEnabled,noteIntact:intact})+"\n")
  expect(state.defaultReminderMinutes).toBe(37)
  expect(state.dayCommentsEnabled).toBe(true)
  expect(current.phone).toBe(true)
  expect(current.day).toBe(true)
  if(explicit) {
    expect(current.pc).toBe(false)
    expect(state.projectCommentsEnabled).toBe(false)
  }
  expect(fs.readFileSync(path.join(obsidian.vaultDir,note),"utf8")).toBe("---\nstatus: todo\n---\n")
})
test("phone at startup",async({obsidian})=>{
  const {page}=obsidian
  {
    await page.setViewportSize({width:390,height:844})
    await page.evaluate(()=>{console.log("TRACE822 emulate normal",Date.now()); (window.app as any).emulateMobile(true)})
  }
  await expect(page.locator("body")).toHaveClass(/is-phone/)
  await page.waitForFunction(id=>window.app?.workspace?.layoutReady && !!(window.app.plugins.plugins[id] as any)?.settings,PLUGIN_ID)
  await expect.poll(()=>page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.defaultReminderMinutes,PLUGIN_ID)).toBe(37)
})
})
