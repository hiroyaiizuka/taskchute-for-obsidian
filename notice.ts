test.use({ language: "ja" })
test("show the saved timer after an unconfirmed start", async ({obsidian}) => {
  const {page}=obsidian
  const note=await createTask(page, "今週の記録を整理する")
  await openTaskChute(page)
  const btn=taskRow(page,note).locator(".play-stop-button")
  await expect(btn).toBeVisible()
  await page.evaluate(() => {
    const a=window.app.vault.adapter
    const read=a.read.bind(a)
    const write=a.write.bind(a)
    let saved=false
    a.write=async (...args) => {
      await write(...args)
      if(args[0].endsWith("/running-task.json")) {
        saved=true
        throw Error("Sample storage rejected the response after saving")
      }
    }
    a.read=async (...args) => {
      if(saved && args[0].endsWith("/running-task.json")) throw Error("Sample storage offline")
      return read(...args)
    }
    ;(window as any).restoreIO=()=>{ a.read=read; a.write=write }
    document.addEventListener("pointerdown", e=>{
      const ring=document.createElement("div")
      ring.style.cssText="position:fixed;pointer-events:none;z-index:99999;width:36px;height:36px;border:3px solid #d05b23;border-radius:50%;background:#e8693033;left:"+(e.clientX-18)+"px;top:"+(e.clientY-18)+"px"
      document.body.append(ring)
      setTimeout(()=>ring.remove(),550)
    },{once:true,capture:true})
  })
  const frame=async(n:number)=>page.screenshot({path:"media/f"+n+".png"})
  await frame(0)
  await btn.click()
  await frame(1)
  const expected=process.env.SCENE==="before" ? "タスクの開始に失敗しました" : "タイマーの変更を確認できませんでした"
  await expect(page.locator(".notice").filter({hasText:expected}).first()).toBeVisible()
  await page.waitForTimeout(650)
  await frame(2)
  await page.evaluate(()=> (window as any).restoreIO())
  await reopenView(page)
  await expect.poll(()=>rowState(taskRow(page,note))).toBe("running")
  await page.waitForTimeout(500)
  await frame(3)
  // The sample write is intentionally rejected. Require its exact diagnostic.
  // The release build shortens class names, so the after scene matches the method that rejected it.
  const failure=process.env.SCENE==="before" ? /^\[error\] \[TaskExecutionService\] startInstance failed Error: Sample storage offline(\n|$)/ : /^\[error\] \[TaskExecutionService\] startInstance failed \S+\n\s+at \S*\.writeAndConfirm /
  expect(obsidian.errors).toHaveLength(1)
  expect(obsidian.errors[0]).toMatch(failure)
  obsidian.errors.shift()
})
