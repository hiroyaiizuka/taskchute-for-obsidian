import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"
import { launchObsidian } from "../../obsidian/launch"
import { PLUGIN_ID } from "../../obsidian/paths"

const data = ".obsidian/plugins/taskchute-plus/data.json"
const review = "TaskChute/Review/One.md"
const key = "tc266.input"
for (const mode of ["direct-heldKey", "timer-heldKey", "direct-reclick", "timer-reclick"]) {
  test("exit " + mode, async ({home}, info) => {
    const root = process.env.TC266_CANDIDATES
    const obsidianExecutable = process.env.TASKCHUTE_E2E_OBSIDIAN
    if (!home || !root || !obsidianExecutable) throw Error("isolated runner required")
    process.env.TASKCHUTE_E2E_PLUGIN_DIR = path.join(root,mode)
    const seed = {defaultReminderMinutes:37, dayCommentsEnabled:true}
    const session = await launchObsidian({
      home, workDir:info.outputPath("run"),language:"en",obsidianExecutable,
      ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH??"",
      appAsar:process.env.TASKCHUTE_E2E_APP_ASAR??"",
      seedVault:{[review]:"Sample review\n",[data]:JSON.stringify(seed)},
    })
    const {page,vaultDir}=session
    const result:Record<string,unknown>={mode}
    const disk=()=>JSON.parse(fs.readFileSync(path.join(vaultDir,data),"utf8"))
    try {
      await page.setViewportSize({width:390,height:844})
      await page.waitForFunction(k=>(localStorage.getItem(k)||"").split("\n").filter(Boolean).some(line=>{
        const e=JSON.parse(line)
        return e.doc===performance.timeOrigin && e.event==="held"
      }),key)
      const doc=await page.evaluate(()=>performance.timeOrigin)
      result.doc=doc
      const heldKey=mode.endsWith("heldKey")
      if(heldKey) await page.keyboard.down("Shift")
      else await page.mouse.click(220,275)
      const switching=page.evaluate(()=>{
        localStorage.setItem("tc266.switched","1")
        ;(window.app as any).emulateMobile(true)
      })
      const burst=async()=>{
        if(heldKey){
          for(let i=0;i<12;i++)await page.keyboard.down("Shift")
          await page.keyboard.up("Shift")
        }else for(let i=0;i<3;i++)await page.mouse.click(220,275)
      }
      result.actions=(await Promise.allSettled([switching,burst()])).map(x=>x.status)
      await expect(page.locator("body")).toHaveClass(/is-phone/)
      await page.waitForFunction(id=>window.app?.workspace?.layoutReady && !!(window.app.plugins.plugins[id] as any)?.settings,PLUGIN_ID)
      const next=await page.evaluate(()=>performance.timeOrigin)
      result.next=next
      expect(next).not.toBe(doc)
      await expect.poll(()=>{try{return disk().folderNames?.review}catch{return null}}).toBe("Review")
      const expected={...seed,folderNames:{review:"Review"}}
      expect(disk()).toMatchObject(expected)
      expect(await page.evaluate(id=>(window.app.plugins.plugins[id] as any).loadData(),PLUGIN_ID)).toMatchObject(expected)
      expect(fs.readFileSync(path.join(vaultDir,review),"utf8")).toBe("Sample review\n")
      result.preserved=true
    }finally{
      const trace=await page.evaluate(k=>localStorage.getItem(k)??"",key).catch(()=>"")
      fs.writeFileSync("evidence/"+mode+".jsonl",trace)
      const rows=trace.split("\n").filter(Boolean).map(line=>JSON.parse(line)).filter(e=>e.doc===result.doc)
      const exit=rows.findIndex(e=>e.event==="beforeunload")
      const hide=rows.findIndex(e=>e.event==="pagehide")
      const between=rows.slice(exit+1,hide)
      const trigger=between.findIndex(e=>e.event==="released")
      const attempt=between.findIndex(e=>e.event==="flush")
      result.bounds=[exit,hide]
      result.trigger=trigger
      result.attempt=attempt
      result.saves=between.filter(e=>e.event==="saveSettings"||e.event==="saveData").length
      result.input=between.filter(e=>e.trusted && (mode.endsWith("heldKey")?e.event==="keydown"&&e.repeat:e.event==="pointerdown")).length
      await session.close()
      result.errors=session.errors.length
      fs.writeFileSync("evidence/"+mode+".json",JSON.stringify(result))
      expect.soft(exit).toBeGreaterThan(-1)
      expect.soft(hide).toBeGreaterThan(exit)
      expect.soft(result.input).toBeGreaterThan(0)
      expect.soft(trigger).toBeGreaterThan(-1)
      expect.soft(attempt).toBeGreaterThan(trigger)
      expect.soft(rows.find(e=>e.event==="held")).toMatchObject({dirty:true,timer:mode.startsWith("timer")})
      expect.soft(result.saves).toBe(0)
      expect.soft(session.errors).toEqual([])
    }
  })
}
