import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"

const project = "TaskChute/Projects/Course site.md"
const review = "TaskChute/Review/One.md"
const data = ".obsidian/plugins/taskchute-plus/data.json"
const texts = ["Opens on 1/31", "Outline ready"]
const notes = {
  [project]: "---\nstatus: todo\n---\n## Log\n- [[2026-01-05]]\n    - 💬 18:10 Opens on 1/31\n    - 💬 18:15 Outline ready\n",
  [review]: "Sample review\n",
}
const expected = (projectCommentsEnabled: boolean) => ({defaultReminderMinutes: 37, dayCommentsEnabled: true, projectCommentsEnabled})
test.use({ seedVault: { ...notes, [data]: JSON.stringify(expected(false)) } })
function notesIntact(vault: string) {
  return Object.entries(notes).every(([name, content]) => fs.readFileSync(path.join(vault,name),"utf8") === content)
}
function disk(vault: string) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(vault, data),"utf8"))
    return {defaultReminderMinutes:s.defaultReminderMinutes, dayCommentsEnabled:s.dayCommentsEnabled,
      projectCommentsEnabled:s.projectCommentsEnabled, review:s.folderNames?.review === "Review"}
  } catch { return null }
}
async function read(page: import("@playwright/test").Page) {
  return page.evaluate(async id => {
    const plugin = window.app.plugins.plugins[id] as any
    const sample = (s: any) => ({defaultReminderMinutes:s?.defaultReminderMinutes,dayCommentsEnabled:s?.dayCommentsEnabled,
      projectCommentsEnabled:s?.projectCommentsEnabled,review:s?.folderNames?.review==="Review"})
    return {live:sample(plugin.settings),reread:sample(await plugin.loadData())}
  }, PLUGIN_ID)
}
function save(name:string, record:unknown) {
  fs.writeFileSync(path.join(process.env.TC_EVIDENCE!,name+".json"),JSON.stringify(record,null,2),{flag:"wx"})
}
test("tc263 posted project",async({obsidian,home})=>{
  const {page,vaultDir}=obsidian
  const r={main:0,popup:0,popupIllegal:0,initial:disk(vaultDir),turns:[] as any[],first:0,hidden:false,
    posts:0,draft:false,continued:false,notes:false}
  const button=page.locator(".bot-view .project-screen-frame > .taskchute-day-comments-button")
  const panel=page.locator(".project-screen-frame > .taskchute-day-comments-window")
  const input=panel.locator("textarea")
  page.context().on("page",p=>{
    p.on("pageerror",err=>{ r.popup++; if(/illegal access/i.test(err.message)) r.popupIllegal++ })
    p.on("console",msg=>{ if(msg.type()==="error") r.popup++ })
  })
  async function change(value:boolean) {
    const turn={value,trusted:false,closed:false,live:null,reread:null,disk:null} as any
    r.turns.push(turn)
    const popout=page.context().waitForEvent("page",{timeout:3000})
    await page.evaluate(id=>{
      window.app.setting.open()
      window.app.setting.openTabById(id)
    },PLUGIN_ID)
    const prefs=await popout
    await prefs.waitForLoadState()
    const row=(name:string)=>prefs.locator(".setting-item").filter({has:prefs.getByText(name,{exact:true})})
    await row("Advanced settings").click()
    const toggle=row("Show comments in the project list").locator(".checkbox-container")
    await toggle.click()
    await expect.poll(()=>page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.projectCommentsEnabled,PLUGIN_ID)).toBe(value)
    if(value)await expect(toggle).toHaveClass(/is-enabled/)
    else await expect(toggle).not.toHaveClass(/is-enabled/)
    await expect(button).toHaveJSProperty("hidden",!value)
    await toggle.evaluate(async el=>{
      await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
      await Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished))
    })
    const close=prefs.locator('.titlebar-button.mod-close:visible,.titlebar .mod-close:visible,.titlebar [aria-label="Close window" i]:visible,.titlebar [aria-label="Close" i]:visible')
    prefs.on("console",m=>{ if(m.text()==="tc263:trusted")turn.trusted=true })
    await close.evaluate(el=>el.addEventListener("click",event=>{
      if(event.isTrusted)console.info("tc263:trusted")
    },{once:true,capture:true}))
    await close.click()
    await expect.poll(()=>prefs.isClosed()).toBe(true)
    turn.closed=true
    Object.assign(turn,await read(page),{disk:disk(vaultDir)})
    expect.soft(turn.trusted).toBe(true)
    for(const current of [turn.live,turn.reread,turn.disk])expect.soft(current).toMatchObject(expected(value))
  }
  try {
    await page.setViewportSize({width:1440,height:900})
    await enableAiTasks(page,writeFakeAgent(home!).cli)
    await openTaskChute(page)
    await page.locator('.taskchute-view-root [data-screen="bots"]').click()
    await page.locator(".bot-view__row",{hasText:"Course site"}).click()
    await expect(button).toHaveCount(1)
    await expect(button).toBeHidden()
    await change(true)
    await button.click()
    await input.fill("Draft")
    await expect(panel.locator(".taskchute-comment-text")).toHaveText(texts)
    r.first=2
    await change(false)
    await expect(button).toBeHidden()
    await expect(panel).toHaveCount(0)
    r.hidden=true
    await change(true)
    await button.click()
    await expect(input).toHaveValue("Draft")
    r.draft=true
    await expect(panel.locator(".taskchute-comment-text")).toHaveText(texts)
    r.posts=2
    await input.press("End")
    await input.pressSequentially(" continued")
    await expect(input).toHaveValue("Draft continued")
    r.continued=true
  } finally {
    r.main=obsidian.errors.length
    r.notes=notesIntact(vaultDir)
    save("posted",r)
  }
  expect(r.notes).toBe(true)
  expect(r.popup).toBe(0)
})

test.describe("controlled",()=>{
  test.beforeAll(()=>{process.env.TASKCHUTE_E2E_PLUGIN_DIR=process.env.TC_CONTROL})
  test("tc263 renderer change",async({obsidian})=>{
    const {page,vaultDir}=obsidian
    const r:any={stage:"hold",initial:disk(vaultDir)}
    const events=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("tc263.trace")||"[]"))
    try{
      await page.setViewportSize({width:390,height:844})
      await page.waitForFunction(()=>JSON.parse(localStorage.getItem("tc263.trace")||"[]")
        .some((e:any)=>e.event==="held"&&e.doc==="old"),null,{timeout:10000})
      r.events=await events()
      r.stage="switch"
      await page.evaluate(()=>{
        localStorage.setItem("tc263.switched","1")
        ;(window.app as any).emulateMobile(true)
      })
      await expect(page.locator("body")).toHaveClass(/is-phone/)
      r.stage="new document"
      await page.waitForFunction(id=>window.app?.workspace?.layoutReady && !!(window.app.plugins.plugins[id] as any)?.settings,PLUGIN_ID)
      await page.waitForFunction(()=>JSON.parse(localStorage.getItem("tc263.trace")||"[]")
        .some((e:any)=>e.doc==="new" && ["saveData.end","loadData.end"].includes(e.event) && e.review),null,{timeout:10000})
      r.stage="read"
      r.values=await read(page)
      r.stage="verified"
    }finally{
      r.events=await events().catch(()=>r.events)
      r.disk=disk(vaultDir)
      r.notes=notesIntact(vaultDir)
      r.errors=obsidian.errors.length
      save("exit",r)
    }
    const old=r.events.filter((e:any)=>e.doc==="old")
    const after=old.findIndex((e:any)=>e.event==="beforeunload")
    expect.soft(r.initial).toEqual({...expected(false),review:false})
    expect.soft(r.notes).toBe(true)
    for(const s of [r.values.live,r.values.reread,r.disk])expect.soft(s).toEqual({...expected(false),review:true})
    expect.soft(r.events.filter((e:any)=>e.event==="start").map((e:any)=>e.doc)).toEqual(["old","new"])
    expect.soft(old.find((e:any)=>e.event==="held")?.review).toBe(true)
    expect.soft(after).toBeGreaterThan(-1)
    expect.soft(old.slice(after+1).map((e:any)=>e.event)).toEqual(expect.arrayContaining(["flush","pagehide"]))
    expect.soft(old.slice(after+1).filter((e:any)=>["saveSettings","saveData"].includes(e.event))).toHaveLength(0)
    expect.soft(r.events.filter((e:any)=>e.event.endsWith(".error"))).toHaveLength(0)
  })
})
