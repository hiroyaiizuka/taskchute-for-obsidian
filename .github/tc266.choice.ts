import fs from "node:fs"
import path from "node:path"
import { execFileSync,spawn } from "node:child_process"
import { once } from "node:events"
import { setTimeout as pause } from "node:timers/promises"
import { test, expect } from "../../fixtures"
import { launchObsidian } from "../../obsidian/launch"
import { PLUGIN_ID } from "../../obsidian/paths"
import { openTaskChute } from "../../helpers/aiTask"

const data=".obsidian/plugins/taskchute-plus/data.json"
const singular="TaskChute/Review", plural="TaskChute/Reviews"
const sample={ [singular+"/記録A.md"]:"# 振り返り A\n", [plural+"/記録B.md"]:"# 振り返り B\n" }
const settings={defaultReminderMinutes:37, dayCommentsEnabled:true}
const seed={...settings,folderNames:{task:"Tasks",log:"Logs",project:"Projects",goal:"Goals"}}
const xdo=(...args:string[])=>execFileSync("xdotool",args,{encoding:"utf8"}).trim()
async function film(){
  const raw=path.join(process.env.RUNNER_TEMP!,"capture.mkv")
  const proc=spawn("ffmpeg",["-loglevel","error","-progress","pipe:1","-f","x11grab","-draw_mouse","1",
    "-framerate","15","-video_size","1100x740","-i",process.env.DISPLAY+"+0,0","-c:v","libx264",
    "-preset","ultrafast","-crf","12","-pix_fmt","yuv420p",raw],{stdio:["pipe","pipe","inherit"]})
  const closed=once(proc,"close")
  await Promise.race([once(proc.stdout,"data"),closed.then(()=>{throw Error("recording failed")})])
  return async()=>{
    proc.stdin.end("q")
    expect((await closed)[0]).toBe(0)
    execFileSync("ffmpeg",["-loglevel","error","-i",raw,"-filter_complex",
      "fps=10,split[a][b];[a]palettegen=max_colors=180[p];[b][p]paletteuse=dither=bayer:bayer_scale=4",
      "-loop","0","evidence/choice.gif"])
  }
}

test("folder choice",async ({home},info)=>{
  const root=process.env.TC266_CANDIDATES
  const obsidianExecutable=process.env.TASKCHUTE_E2E_OBSIDIAN
  if(!home||!root||!obsidianExecutable) throw Error("isolated runner required")
  process.env.TASKCHUTE_E2E_PLUGIN_DIR=path.join(root,"choice")
  const session=await launchObsidian({
    home,workDir:info.outputPath("run"),language:"ja",obsidianExecutable,
    ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH??"",
    appAsar:process.env.TASKCHUTE_E2E_APP_ASAR??"",
    seedVault:{...sample,[data]:JSON.stringify(seed)},
  })
  const {vaultDir}=session
  const file=(name:string)=>path.join(vaultDir,name)
  const read=(name:string)=>fs.readFileSync(file(name),"utf8")
  const disk=()=>JSON.parse(read(data))
  const files=(name:string)=>fs.readdirSync(file(name)).sort()
  const memory=()=>session.page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.folderNames?.review,PLUGIN_ID)
  const report:Record<string,unknown>={}
  function originals(){
    for(const [name,content] of Object.entries(sample))expect(read(name)).toBe(content)
    expect(files(plural)).toEqual(["記録B.md"])
    expect(disk()).toMatchObject(settings)
  }
  async function pending(){
    originals()
    expect(files(singular)).toEqual(["記録A.md"])
    expect(disk().folderNames?.review).toBeUndefined()
    expect(await memory()).toBeUndefined()
  }
  let finish:(()=>Promise<void>)|undefined
  try{
    const page=session.page
    const id=xdo("search","--onlyvisible","--class","obsidian").split("\n").at(-1)!
    if(!/^\d+$/.test(id))throw Error("window missing")
    xdo("windowmove",id,"0","0","windowsize",id,"1100","740","windowfocus",id,"mousemove","950","620")
    await page.setViewportSize({width:1100,height:740})
    const choose=page.locator('button[data-folder-choice="Review"]')
    const other=page.locator('button[data-folder-choice="Reviews"]')
    const updates:string[]=[]
    const watchers=[singular,plural].map(folder=>fs.watch(file(folder),()=>updates.push(folder)))
    await page.waitForFunction(id=>window.app.workspace.layoutReady && !!(window.app.plugins.plugins[id] as any)?.pathManager,PLUGIN_ID)
    await pending()
    await openTaskChute(page)
    const view=page.locator(".taskchute-view-root:visible")
    const request=async()=>{
      await view.locator(".drawer-toggle").click()
      await view.locator('.navigation-nav-item[data-section="review"]').click()
      await expect(choose).toHaveText(singular)
      await expect(other).toHaveText(plural)
    }
    await request()
    await pending()
    await page.locator(".modal-container button.mod-cancel").click()
    await expect(choose).toBeHidden()
    await expect(view.locator(".navigation-panel")).toHaveClass(/navigation-panel-hidden/)
    await pending()
    report.dismissed=true
    await request()
    expect(updates).toEqual([])
    for(const watcher of watchers)watcher.close()
    await pending()
    report.blocked=true
    await choose.click({trial:true})
    await page.screenshot({path:"evidence/before.png"})
    finish=await film()
    // Only pad the visual recording; all checks use state predicates.
    await pause(750)
    const box=await choose.boundingBox()
    if(!box)throw Error("not a visible choice")
    xdo("mousemove",String(Math.round(box.x+box.width/2)),String(Math.round(box.y+box.height/2)))
    await pause(420)
    await choose.click()
    await expect(choose).toBeHidden()
    await expect.poll(()=>{try{return disk().folderNames?.review}catch{return null}}).toBe("Review")
    expect(await memory()).toBe("Review")
    report.selected=true
    await expect.poll(()=>files(singular).length).toBe(2)
    const created=files(singular).find(f=>f!=="記録A.md")!
    expect(created).toMatch(/\.md$/)
    await page.waitForFunction(p=>window.app.workspace.getLeavesOfType("markdown").some(l=>(l.view as any).file?.path===p),singular+"/"+created)
    originals()
    report.createdOnlyInReview=true
    await page.evaluate(()=>window.app.commands.executeCommandById("file-explorer:reveal-active-file"))
    xdo("mousemove","1000","700")
    await pause(1050)
    await page.screenshot({path:"evidence/after.png"})
    const stop=finish;finish=undefined;await stop()
    await session.reopen()
    await session.page.waitForFunction(id=>window.app.workspace.layoutReady && (window.app.plugins.plugins[id] as any)?.settings?.folderNames?.review==="Review",PLUGIN_ID)
    expect(await session.page.evaluate(id=>(window.app.plugins.plugins[id] as any).pathManager.getReviewDataPath(),PLUGIN_ID)).toBe(singular)
    expect(disk().folderNames.review).toBe("Review")
    expect(files(singular)).toContain(created)
    originals()
    report.reopened=true
  }finally{
    if(finish)await finish()
    await session.close()
    report.errors=session.errors.length
    fs.writeFileSync("evidence/choice.json",JSON.stringify(report))
    expect.soft(session.errors).toEqual([])
  }
})
