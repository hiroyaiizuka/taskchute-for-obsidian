import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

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
  await root.screenshot({path:base+name+".png"})
}
const botSelectors={row:".bot-view__row[data-project]",open:"[data-project] .bot-view__open",bot:".bot-view__row[data-bot]",botOpen:"[data-bot] .bot-view__open",more:".bot-view__more",plus:".bot-view__heading button",tabs:".ai-chat__tabs",tab:".ai-chat__tab-name",newChat:".ai-chat__tab-row [data-focus=new]",body:".ai-chat__messages",job:".bot-row__name",when:".bot-row__when",heading:".bot-section__title",side:".bot-view__side"}
const paneSelectors={group:".ai-chat__group-head",project:".ai-chat__group-name",row:".ai-chat__row-self",title:".nav-file-title-content",actions:".ai-chat__row-actions",plus:".ai-chat__group-head button",tabs:".ai-chat__pane-tabs",tab:".ai-chat__open-tab-name",close:".ai-chat__open-tab-close",add:".ai-chat__new",body:".ai-chat__messages"}
async function font(root: Locator, px: number) {
  await root.evaluate((el,n)=>el.style.setProperty("--font-text-size",n+"px"),px)
}
async function record(page: Page, name: string, action: (click: (el:Locator)=>Promise<void>)=>Promise<void>) {
  const origin=await page.evaluate(()=>({x:window.screenX,y:window.screenY+window.outerHeight-window.innerHeight}))
  const video=spawn("ffmpeg",["-loglevel","error","-f","x11grab","-draw_mouse","1","-framerate","24","-video_size","1440x900","-i",process.env.DISPLAY+"+0,0","-c:v","libx264","-preset","ultrafast","-crf","12","-pix_fmt","yuv420p","-movflags","+faststart",base+name+".mp4"],{stdio:["pipe","ignore","inherit"]})
  const closed=once(video,"close")
  const click=async (el:Locator)=>{
    await expect(el).toBeVisible()
    const r=(await el.boundingBox())!
    mouse("mousemove",String(Math.round(origin.x+r.x+r.width/2)),String(Math.round(origin.y+r.y+r.height/2)))
    await page.waitForTimeout(400)
    mouse("mousedown","1")
    await page.waitForTimeout(120)
    mouse("mouseup","1")
    await page.waitForTimeout(850)
  }
  try {await page.waitForTimeout(1750); await action(click); await page.waitForTimeout(1300)}
  finally {video.stdin.end("q"); expect((await closed)[0]).toBe(0)}
}

test("bot layout", async ({obsidian:{page},home})=>{
  await frame(page,1440)
  await enableAiTasks(page,writeFakeAgent(home!,{turns:[[reply("The course outline is ready.")]]}).cli)
  const topics = [project, "Weekly exercises and practice sets", "Introduction to field research", "Course feedback and evaluation", "Workshop calendar and invitations", "Reading group and discussion topics", "Teaching assistant onboarding", "Lecture slides and recordings", "Student handbook and orientation", "Guest speakers and interviews"]
  await createNotes(page,Object.fromEntries(Array.from({length:30},(_,i)=>["Projects/"+String(i+1).padStart(2,"0")+" "+topics[i%10]+".md","---\nstatus: in-progress\n---\n"])))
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
  await font(view,16)
  await row.hover()
  await sample(view,"bot-standard",botSelectors)
  mouse("mousemove","0","0")
  const list=view.locator(".bot-view__list")
  const border=(await view.locator(".bot-view__body > .taskchute-resize-handle").boundingBox())!
  const x=Math.round(border.x+await page.evaluate(()=>window.screenX))
  const y=Math.round(border.y+200+await page.evaluate(()=>window.screenY+window.outerHeight-window.innerHeight))
  await record(page,"bot",async click=>{
    mouse("mousemove",String(x),String(y))
    await wait(page)
    mouse("mousedown","1")
    for(let i=1;i<=20;i++){
      mouse("mousemove",String(x+7*i),String(y))
      await page.waitForTimeout(36)
    }
    mouse("mouseup","1")
    await page.waitForTimeout(1000)
    await font(view,24)
    await page.waitForTimeout(1400)
    await row.hover()
    await click(row.locator(".bot-view__more"))
    await expect(page.locator(".menu-item",{hasText:"Rename"})).toBeVisible()
    await page.keyboard.press("Escape")
    await wait(page)
    await click(view.getByRole("button",{name:"New chat",exact:true}))
    await expect(view.getByRole("tab")).toHaveCount(2)
    await click(view.getByRole("tab").first())
    await expect(view.locator(".ai-chat__reply")).toContainText("outline is ready")
  })
  await sample(view,"bot-expanded",botSelectors)
  expect((await list.boundingBox())!.width).toBeGreaterThan(350)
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
  await font(pane,16)
  await sample(pane,"pane-standard",paneSelectors)
  // Mask the unrelated task board while the right split changes width.
  await pane.evaluate(el=>{
    const cover=document.body.appendChild(document.createElement("div"))
    cover.style.cssText="position:fixed;inset:0 auto 0 0;background:#e9edf2;pointer-events:none;z-index:2147483647"
    const sync=()=>{cover.style.width=el.getBoundingClientRect().left+"px"}
    sync()
    new ResizeObserver(sync).observe(el)
  })
  mouse("mousemove","0","0")
  await record(page,"pane",async click=>{
    await font(pane,24)
    await page.waitForTimeout(1600)
    for(let n=700;n>=320;n-=20) {
      await resize(n)
      await page.waitForTimeout(50)
    }
    await wait(page)
    await click(pane.locator(".ai-chat__back"))
    await expect(group).toBeVisible()
    await wait(page)
    await click(group.getByRole("button",{name:"New chat"}))
    await expect(pane.locator(".ai-chat__name")).toContainText(project)
    await click(pane.locator(".ai-chat__back"))
    await expect(group).toBeVisible()
    await wait(page)
    await click(pane.locator(".ai-chat__row:visible",{hasText:"Review the entire"}).first())
    await expect(pane.locator(".ai-chat__reply")).toContainText("outline is ready")
    for(let n=340;n<=720;n+=20) {
      await resize(n)
      await page.waitForTimeout(50)
    }
    await expect(group).toBeVisible()
  })
  await sample(pane,"pane-expanded",paneSelectors)
})
