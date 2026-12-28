import {test,expect} from "../../fixtures"
import {PLUGIN_ID} from "../../helpers/aiTask"
import fs from "node:fs"
import path from "node:path"
const data = ".obsidian/plugins/taskchute-plus/data.json"
const note="TaskChute/Projects/One.md"
test.describe.configure({timeout:22000})
test.use({seedVault:{[data]:JSON.stringify({defaultReminderMinutes:37,dayCommentsEnabled:true}),[note]:"---\nstatus: todo\n---\n"}})
test.afterEach(async ({obsidian},info)=>{
  const rows=obsidian.consoleLines.filter(x=>x.includes("TRACE822")||x.includes("[pageerror]")||x.includes("failed to read JSON"))
  const msg=info.title+" "+info.repeatEachIndex+"\n"+rows.join("\n")+"\n"
  fs.appendFileSync("evidence/probe.txt",msg)
  console.log(msg)
  const state=JSON.parse(fs.readFileSync(path.join(obsidian.vaultDir,data),"utf8"))
  const intact=fs.readFileSync(path.join(obsidian.vaultDir,note),"utf8")==="---\nstatus: todo\n---\n"
  fs.appendFileSync("evidence/probe.txt",JSON.stringify({diskReminder:state.defaultReminderMinutes,day:state.dayCommentsEnabled,noteIntact:intact})+"\n")
  expect(state.defaultReminderMinutes).toBe(37)
  expect(state.dayCommentsEnabled).toBe(true)
  expect(fs.readFileSync(path.join(obsidian.vaultDir,note),"utf8")).toBe("---\nstatus: todo\n---\n")
})
test("phone at startup",async({obsidian})=>{
  const {page}=obsidian
  if(process.env.LEV822_AT_SAVE!=="yes"){
    await page.setViewportSize({width:390,height:844})
    await page.evaluate(()=>{console.log("TRACE822 emulate normal",Date.now()); (window.app as any).emulateMobile(true)})
  }
  await expect(page.locator("body")).toHaveClass(/is-phone/)
  await page.waitForFunction(id=>window.app?.workspace?.layoutReady && !!(window.app.plugins.plugins[id] as any)?.settings,PLUGIN_ID)
  await expect.poll(()=>page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.defaultReminderMinutes,PLUGIN_ID)).toBe(37)
})
