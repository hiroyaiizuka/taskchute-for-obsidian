from pathlib import Path
p=Path("tests/e2e/specs/goals/record-ai-sessions-as-tasks.spec.ts")
s=p.read_text()
assert s.count('function fakeClaude(testInfo: { outputPath(name: string): string }, home: string)')==1
assert s.count('process.exit(0)')==1
s=s.replace('function fakeClaude(testInfo: { outputPath(name: string): string }, home: string)', 'function fakeClaude(testInfo: { outputPath(name: string): string }, home: string, exitCode=0)')
s=s.replace('process.exit(0)', 'process.exit(${exitCode})')
s=s.replace("async function openAgain(page: Page, cli: string)", "async function openAgain(page: Page, cli: string, delayList=false)")
guard='''  if (delayList) await page.evaluate(()=>{
    const app=window.app as any
    const callbacks:Array<()=>void>=[]
    const ready=app.workspace.onLayoutReady
    const get=app.vault.getAbstractFileByPath
    let earlyReads=0
    app.workspace.onLayoutReady=(cb:()=>void)=>callbacks.push(cb)
    app.vault.getAbstractFileByPath=function(p:string){
      if (p.includes("AI/Logs")) {earlyReads++;return null}
      return get.call(this,p)
    }
    ;(window as any).listNow=()=>{
      app.workspace.onLayoutReady=ready
      app.vault.getAbstractFileByPath=get
      for (const cb of callbacks) cb()
      return {earlyReads,count:callbacks.length}
    }
  })
'''
assert s.count("  await applySettings(page, cli)\n}")==1
s=s.replace("  await applySettings(page, cli)\n}",guard+"  await applySettings(page, cli)\n}")
s+='''
for (const delayList of [false,true]) test("Reload after the CLI log lands "+(delayList?"with delayed listing":"with ready listing"), async ({obsidian,home}, testInfo)=>{
  test.setTimeout(180_000)
  const {page,vaultDir}=obsidian
  const fake=fakeClaude(testInfo,home!,7)
  quietShell(home!)
  await setUp(page,fake.cli)
  await fromTreeRow(page,"goal","brainstorm")
  await expect.poll(()=>fake.starts().length,{timeout:30_000}).toBe(1)
  const id=fake.starts()[0].runId!
  const folder=path.join(home!,".taskchute","runtime")
  const row=()=>JSON.parse(fs.readFileSync(path.join(folder,fs.readdirSync(folder).find(name=>name.endsWith(".json"))!),"utf8")).runs.find((r:any)=>r.runId===id)
  await page.evaluate(()=>{
    const vault=window.app.vault as any
    const create=vault.create.bind(vault)
    vault.create=async (...args:any[])=>{
      const file=await create(...args)
      if(args[0].includes("AI/Logs/")){
        ;(window as any).waitingToAcknowledge=true
        await new Promise(()=>{})
      }
      return file
    }
  })
  const end=await endCli(page,fake,id)
  await page.waitForFunction(()=>(window as any).waitingToAcknowledge===true)
  const note=()=>runLogs(vaultDir).filter(l=>l.runId===id)
  expect(note()).toMatchObject([{status:"failed"}])
  await openAgain(page,fake.cli,delayList)
  await expect.poll(async()=>(await runs(page)).find(r=>r.id===id)?.status,{timeout:30_000}).toBe("running")
  expect(await page.evaluate(([plugin,id])=>!!(window.app.plugins.plugins[plugin] as any).aiTaskManager.getRun(id).logNotePath,[PLUGIN_ID,id])).toBe(false)
  await closeShell(page,id)
  if(delayList){
    const observed=await page.evaluate(()=>(window as any).listNow())
    expect(observed.count).toBeGreaterThan(0)
    console.log("delayed listing",observed)
  }
  const expected=process.env.CONTROL==="early" && delayList?"failed":"saved"
  await expect.poll(()=>row()?.log,{timeout:15_000}).toBe(expected)
  const snapshot=(step:string)=>{
    const runs=[row()]
    expect(runs[0].cliEndedAt).toBe(new Date(end!.cliEndedAt!).toISOString())
    const dir=path.join(vaultDir,"TaskChute","AI","Logs")
    const logs=fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(f=>f.isFile() && f.name.endsWith(".md")).map(f=>fs.readFileSync(path.join(f.parentPath,f.name),"utf8"))
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain(id)
    expect(logs[0]).toContain("exit_code: 7")
    expect(note()).toMatchObject([{status:"failed"}])
    const notes=[{id,status:note()[0].status,exit:7,end:runs[0].cliEndedAt}]
    fs.appendFileSync(path.join(process.env.OUT!,delayList?"early.jsonl":"edges.jsonl"),JSON.stringify({step,runs,notes})+"\\n")
  }
  snapshot("ack exit")
  await openAgain(page,fake.cli)
  await expect.poll(()=>row()?.log,{timeout:15_000}).toBe(expected)
  snapshot("ack second reload")
})
'''
p.write_text(s)
