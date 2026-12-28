import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"

const xdo = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()
const ids = () => xdo("search","--onlyvisible","--class","obsidian").split("\n").filter(id => /^\d+$/.test(id))
const after = process.env.SIDE === "after"
const base = after ? "evidence/after" : "evidence/before"
const project = "読書会の準備"
test.use({ language: "ja", seedVault: {
  ["TaskChute/Projects/" + project + ".md"]: "---\nstatus: todo\n---\n",
  "TaskChute/Tasks/会場を予約する.md": "---\ntags: [task]\nproject: '[[読書会の準備]]'\ntarget_date: '2099-01-01'\n---\n",
  "TaskChute/Tasks/課題図書を選ぶ.md": "---\ntags: [task]\nproject: '[[読書会の準備]]'\ntarget_date: '2099-01-01'\n---\n"
}})
test("record the project and comments setting", async ({obsidian})=>{
  test.setTimeout(100000)
  const {page}=obsidian
  const main=ids().at(-1)!
  xdo("windowmove",main,"0","0","windowsize",main,"1280","820","windowfocus",main)
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card",{hasText:project}).click()
  await expect(page.locator(".project-screen__title")).toContainText(project)
  const button=page.locator(".project-screen-frame > .taskchute-day-comments-button")
  const panel=page.locator(".project-screen-frame > .taskchute-day-comments-window")
  const input=panel.locator("textarea")
  const pause=(n=650)=>page.waitForTimeout(n)
  const click=async (loc: typeof button)=>{
    await loc.scrollIntoViewIfNeeded()
    const pos=await loc.evaluate(el=>{
      const r=el.getBoundingClientRect()
      return [Math.round(window.screenX+r.x+r.width/2), Math.round(window.screenY+window.outerHeight-window.innerHeight+r.y+r.height/2)]
    })
    xdo("mousemove",String(pos[0]),String(pos[1]))
    await pause(270)
    await loc.click({delay:120})
    await pause(320)
  }
  const settings=async (value:boolean)=>{
    const next=page.context().waitForEvent("page",{timeout:1500}).catch(()=>null)
    await page.evaluate(id=>{window.app.setting.open();window.app.setting.openTabById(id)},PLUGIN_ID)
    const w=(await next)??page
    await w.waitForLoadState()
    await pause(240)
    const pop=ids().find(id=>id!==main)
    if(pop) xdo("windowmove",pop,"148","64","windowsize",pop,"984","694","windowfocus",pop)
    const advanced=w.locator(".setting-item",{hasText:"詳細設定"}).filter({has:w.getByText("詳細設定",{exact:true})}).first()
    if(!(await w.getByText("今日のコメント",{exact:true}).isVisible())) await click(advanced)
    const row=(name:string)=>w.locator(".setting-item").filter({has:w.getByText(name,{exact:true})}).last()
    const existing=row("タスク一覧にコメントを表示する")
    const setting=row("プロジェクト一覧にコメントを表示する")
    await expect(existing).toBeVisible()
    await existing.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}))
    await pause()
    if(after) await expect(setting).toBeVisible()
    else await expect(setting).toHaveCount(0)
    if(value) await w.screenshot({path:base+"-settings.png"})
    if(after){
      await click(setting.locator(".checkbox-container"))
      await expect.poll(()=>page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.projectCommentsEnabled, PLUGIN_ID)).toBe(value)
    }
    await pause()
    await page.evaluate(()=>window.app.setting.close())
    await pause(300)
    xdo("windowfocus",main,"mousemove","550","320")
    await pause()
  }
  await expect(button).toHaveCount(1)
  if(after) await expect(button).toBeHidden()
  else await expect(button).toBeVisible()
  xdo("mousemove","520","410")
  await pause(1200)
  await page.screenshot({path:base+"-project.png"})
  const video=spawn("ffmpeg",["-loglevel","error","-f","x11grab","-draw_mouse","1","-framerate","20","-video_size","1280x780","-i",process.env.DISPLAY+"+0,40","-c:v","libx264","-preset","ultrafast","-pix_fmt","yuv420p","-crf","14","-movflags","+faststart",base+".mp4"],{stdio:["pipe","ignore","inherit"]})
  const closed=once(video,"close")
  try{
    await pause(1300)
    await settings(true)
    await click(button)
    await input.focus()
    await page.keyboard.insertText("会場は図書館の会議室に決まりました。")
    await pause()
    await click(panel.locator(".taskchute-comment-composer__add"))
    await expect(panel.locator("li")).toContainText("会場は図書館")
    await input.focus()
    await page.keyboard.insertText("次は案内文を作る")
    await pause(1050)
    if(after){
      await settings(false)
      await expect(button).toBeHidden()
      await expect(panel).toHaveCount(0)
      await pause(720)
      await settings(true)
      await click(button)
      await expect(input).toHaveValue("次は案内文を作る")
      await expect(panel.locator("li")).toContainText("会場は図書館")
    }
    await pause(1400)
    await page.screenshot({path:base+"-posted.png"})
  }catch(err){
    for(const [i,w] of page.context().pages().entries())await w.screenshot({path:base+"-debug"+i+".png"}).catch(()=>{})
    throw err
  }finally{
    video.stdin.end("q")
    expect((await closed)[0]).toBe(0)
  }
})
