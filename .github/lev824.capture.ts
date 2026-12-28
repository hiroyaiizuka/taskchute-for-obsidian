import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, activateProLicense, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"
import { useFinger } from "../../helpers/taskRows"

const base = "evidence/" + process.env.EDITION + "-"
const project = "Course site design and preparation for next semester"
const prompt = "Review the entire course outline and prepare the new exercises"
const mouse = (...args: string[]) => execFileSync("xdotool", args, {encoding:"utf8"}).trim()
const wait = (page: Page) => page.waitForTimeout(450)
async function frame(page: Page, width: number) {
  const win = mouse("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
  expect(win).toMatch(/^\d+$/)
  mouse("windowmove", win, "0","0","windowsize",win,String(width),"900","windowfocus",win)
  await page.setViewportSize({ width, height: 900 })
  mouse("mousemove","0","0")
  await wait(page)
}

async function sample(root: Locator, name: string, selectors: Record<string,string>) {
  await wait(root.page())
  const data = await root.evaluate((el, selectors) => {
    const values: Record<string,unknown> = {}
    for(const [key, selector] of Object.entries(selectors)) {
      const node = [...el.querySelectorAll<HTMLElement>(selector)].find(x=>x.getClientRects().length)
      if (!node) continue
      const r=node.getBoundingClientRect()
      const style=getComputedStyle(node)
      values[key]={x:r.x,y:r.y,w:r.width,h:r.height,font:parseFloat(style.fontSize),overflow:style.textOverflow,sw:node.scrollWidth,sh:node.scrollHeight,cw:node.clientWidth,ch:node.clientHeight}
    }
    const r = el.querySelector(".bot-view__rows")?.getBoundingClientRect()
    const visible=r ? [...el.querySelectorAll(".bot-view__row")].filter(row=>row.getBoundingClientRect().bottom<=r.bottom).length : undefined
    return {width:el.getBoundingClientRect().width,visible,values}
  },selectors)
  writeFileSync(base+name+".json", JSON.stringify(data))
  console.log(base+name, JSON.stringify(data))
  await root.page().screenshot({path:base+name+".png"})
}
const botSelectors={row:".bot-view__row[data-project]",open:"[data-project] .bot-view__open",bot:".bot-view__row[data-bot]",botOpen:"[data-bot] .bot-view__open",more:".bot-view__more",plus:".bot-view__heading button",tabs:".ai-chat__tabs",tab:".ai-chat__tab-name",newChat:".ai-chat__tab-row [data-focus=new]",body:".ai-chat__messages",job:".bot-row__name",when:".bot-row__when",heading:".bot-section__title",side:".bot-view__side"}
const paneSelectors={group:".ai-chat__group-head",project:".ai-chat__group-name",row:".ai-chat__row-self",title:".nav-file-title-content",actions:".ai-chat__row-actions",plus:".ai-chat__group-head button",tabs:".ai-chat__pane-tabs",tab:".ai-chat__open-tab-name",close:".ai-chat__open-tab-close",add:".ai-chat__new",body:".ai-chat__messages"}
async function font(root: Locator, px: number) {
  await root.evaluate((el,n)=>el.style.setProperty("--font-text-size",n+"px"),px)
}
async function record(page: Page, name: string, action: (click: (el:Locator)=>Promise<void>)=>Promise<void>) {
  const origin=await page.evaluate(()=>({x:window.screenX,y:window.screenY+window.outerHeight-window.innerHeight}))
  const video=spawn("ffmpeg",["-loglevel","error","-f","x11grab","-draw_mouse","1","-framerate","18","-video_size","1440x900","-i",process.env.DISPLAY+"+0,0","-c:v","libx264","-preset","ultrafast","-pix_fmt","yuv420p","-movflags","+faststart",base+name+".mp4"],{stdio:["pipe","ignore","inherit"]})
  const closed=once(video,"close")
  const click=async (el:Locator)=>{
    await expect(el).toBeVisible()
    const r=(await el.boundingBox())!
    mouse("mousemove",String(Math.round(origin.x+r.x+r.width/2)),String(Math.round(origin.y+r.y+r.height/2)))
    await page.waitForTimeout(240)
    mouse("click","1")
    await wait(page)
  }
  try {await page.waitForTimeout(1000); await action(click); await wait(page)}
  finally {video.stdin.end("q"); expect((await closed)[0]).toBe(0)}
}

test("standard edition", async ({obsidian:{page}})=>{
  await openTaskChute(page)
  await expect(page.locator(".taskchute-view-root")).toBeVisible()
  await expect(page.locator('[data-screen="bots"]')).toHaveCount(0)
  await page.evaluate(id=>window.app.commands.executeCommandById(id),PLUGIN_ID+":open-session-history")
  await wait(page)
  await expect(page.locator(".ai-chat")).toHaveCount(0)
  await sample(page.locator(".taskchute-view-root"),"standard",{})
})

test("bot layout", async ({obsidian:{page},home})=>{
  await frame(page,1440)
  await enableAiTasks(page,writeFakeAgent(home!,{turns:[[reply("The course outline is ready.")]]}).cli)
  await createNotes(page,Object.fromEntries(Array.from({length:30},(_,i)=>["Projects/"+String(i+1).padStart(2,"0")+" "+project+".md","---\nstatus: in-progress\n---\n"])))
  await makeBot(page)
  await page.evaluate(()=>{
    const ws=window.app.workspace as unknown as {leftSplit:{collapse():void},rightSplit:{collapse():void}}
    ws.leftSplit.collapse(); ws.rightSplit.collapse()
  })
  const view=botView(page)
  await view.getByRole("button",{name:"Talk to the bot"}).click()
  await view.locator("textarea").fill(prompt)
  await view.locator("textarea").press("Enter")
  await expect(view.locator(".ai-chat__reply")).toContainText("outline is ready")
  const row=view.locator(".bot-view__row[data-bot]")
  for (const n of [16,24,12]) {
    await font(view,n)
    await row.hover()
    await sample(view,"bot-wide-"+n,botSelectors)
  }
  await font(view,16)
  await record(page,"bot-smoke",async click=>{
    await row.hover()
    await click(row.locator(".bot-view__more"))
    await expect(page.locator(".menu-item",{hasText:"Rename"})).toBeVisible()
    await page.keyboard.press("Escape")
    await click(view.getByRole("button",{name:"New chat",exact:true}))
    await expect(view.getByRole("tab")).toHaveCount(2)
  })
  await view.getByRole("tab").first().click()
  await view.locator(".bot-view__search input").fill("01 ")
  await frame(page,670)
  for(const n of [16,24]){
    await font(view,n)
    await sample(view,"bot-narrow-"+n,botSelectors)
    await view.getByRole("button",{name:"Open the right column"}).click()
    await sample(view,"bot-drawer-"+n,botSelectors)
    await view.locator(".bot-view__close-side").click()
  }
})

test("right pane",async ({obsidian:{page},home})=>{
  await frame(page,1440)
  await enableAiTasks(page,writeFakeAgent(home!,{turns:[[reply("The outline is ready.")]]}).cli)
  await page.evaluate(id=>{(window.app.plugins.plugins[id] as {settings:Record<string,unknown>}).settings.projectsFolder="Projects"},PLUGIN_ID)
  const task=TASK_FOLDER+"/"+prompt+".md"
  await createNotes(page,{
    ["Projects/"+project+".md"]:"---\nstatus: in-progress\n---\n",
    [task]:'---\ntags: [task]\nai_task: true\nproject: "[['+project+']]"\ntarget_date: "'+await todayKey(page)+'"\n---\n## Prompt\n\nReview it.\n'
  })
  await openTaskChute(page)
  await taskRow(page,task).locator(".play-stop-button").click()
  const pane=page.locator(".mod-right-split .ai-chat")
  await expect(pane.locator(".ai-chat__reply")).toContainText("outline is ready")
  const resize=(size:number)=>page.evaluate(n=>(window.app.workspace as unknown as {rightSplit:{setSize(n:number):void}}).rightSplit.setSize(n),size)
  await resize(720)
  await pane.locator(".ai-chat__list-tab",{hasText:"All"}).click()
  const group=pane.locator(".ai-chat__group-head",{hasText:project})
  await expect(group).toBeVisible()
  for(const n of [16,24]){
    await font(pane,n)
    await sample(pane,"pane-wide-"+n,paneSelectors)
  }
  await resize(320)
  await pane.locator(".ai-chat__back").click()
  for(const n of [16,24]){
    await font(pane,n)
    await sample(pane,"pane-narrow-"+n,paneSelectors)
  }
  await record(page,"pane-smoke",async click=>{
    await click(group.getByRole("button",{name:"New chat"}))
    await expect(pane.locator(".ai-chat__name")).toContainText(project)
    await click(pane.locator(".ai-chat__back"))
    await expect(group).toBeVisible()
  })
})

test("mobile controls",async ({obsidian:{page}})=>{
  const cdp=await useFinger(page,{width:390,height:844})
  await page.evaluate(id=>{
    const plugin=window.app.plugins.plugins[id] as {settings:Record<string,unknown>}
    Object.assign(plugin.settings,{aiTaskEnabled:true,projectsFolder:"Projects"})
  },PLUGIN_ID)
  await activateProLicense(page)
  await createNotes(page,{["Projects/"+project+".md"]:"---\nstatus: in-progress\n---\n"})
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await page.evaluate(async id=>{
    const plugin=window.app.plugins.plugins[id] as {bots:{store:{create(name:string,projects:string[]):Promise<void>}}}
    await plugin.bots.store.create("Course site",[])
  },PLUGIN_ID)
  const view=botView(page)
  const more=view.locator(".bot-view__more")
  await expect(more).toBeVisible()
  await sample(view,"mobile",botSelectors)
  const r=(await more.boundingBox())!
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:r.x+r.width/2,y:r.y+r.height/2}]})
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]})
  await expect(page.locator(".menu-item",{hasText:"Rename"})).toBeVisible()
  await page.screenshot({path:base+"mobile-menu.png"})
})
