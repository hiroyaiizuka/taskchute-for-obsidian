"""Reload an ended CLI with an older live attachment. Keep the real broker, manager, storage and ledger."""
from pathlib import Path
p=Path("tests/e2e/specs/goals/record-ai-sessions-as-tasks.spec.ts")
s=p.read_text()
a=s.index('  test("Reopening the conversation from the history runs')
b=s.index('  test("Reopening the conversation after Obsidian opened',a)
t=s[a:b].replace('Reopening the conversation from the history runs the same task again under a new run id','Reload with stale attachment after CLI exit')
assert t.count('    await endCli(page, fake, first.id)')==1
t=t.replace('    await endCli(page, fake, first.id)', '''    const folder=path.join(home!,".taskchute","runtime")
    const disk=()=>JSON.parse(fs.readFileSync(path.join(folder,fs.readdirSync(folder).find(n=>n.endsWith(".json"))!),"utf8")).runs
    const readState=()=>page.evaluate(([plugin,id])=>{
      const manager=(window.app.plugins.plugins[plugin] as any).aiTaskManager
      const store=manager.deps.sessionState
      const local=store.storage.loadLocalStorage("taskchute-plus.ai-run-session-state.v1").runs.find((x:any)=>x.record.id===id)?.record
      const attachment=JSON.parse(store.options.attachments.read()).runs.find((x:any)=>x.record.id===id)?.record
      const r=manager.getRun(id)
      return {local:local?.cliEndedAt??null,session:attachment?.terminalSessionId,attachment:attachment?.cliEndedAt??null,manager:r?.cliEndedAt??null,blocked:manager.getActiveRunForTask(r.taskPath)?.id??null,errors:(window as any).faultCount}
    },[PLUGIN_ID,first.id] as const)
    await page.evaluate(plugin=>{
      const store=(window.app.plugins.plugins[plugin] as any).aiTaskManager.deps.sessionState
      ;(window as any).faultCount=0
      store.options.attachments.write=()=>{(window as any).faultCount++;throw new Error("test attachment write failure")}
    },PLUGIN_ID)
    const ended=await endCli(page,fake,first.id)
    await expect.poll(()=>runLogs(vaultDir).filter(l=>l.runId===first.id).length).toBe(1)
    const before=await readState()
    expect(before.errors).toBeGreaterThan(0)
    expect(before).toMatchObject({session:first.id,attachment:null,local:ended!.cliEndedAt,manager:ended!.cliEndedAt,blocked:null})
    const record=(step:string,state:unknown)=>fs.appendFileSync(path.join(process.env.OUT!,"stale.jsonl"),JSON.stringify({step,state,runs:disk(),logs:runLogs(vaultDir).map(l=>[l.runId,l.status])})+"\\n")
    record("before",before)''')
pos=t.index('    await openTaskChute(page)')
t=t[:pos]+'''    await openAgain(page,fake.cli)
    await expect.poll(async()=>(await runs(page)).find(x=>x.id===first.id)?.status,{timeout:30000}).toBe("running")
    const after=await readState()
    record("restored",after)
    expect(disk().find((x:any)=>x.runId===first.id).cliEndedAt).toBe(new Date(ended!.cliEndedAt!).toISOString())
    if(process.env.SCENE==="stale"){
      expect(after).toMatchObject({manager:null,blocked:first.id})
      expect(fake.starts()).toHaveLength(1)
      return
    }
    expect(after).toMatchObject({manager:ended!.cliEndedAt,blocked:null})
'''+t[pos:]
t=t.replace('    await endCli(page, fake, reopened.runId!)','''    record("continued",{id:reopened.runId})
    expect(disk().find((x:any)=>x.runId===reopened.runId)).not.toHaveProperty("cliEndedAt")
    await endCli(page, fake, reopened.runId!)''')
t=t.replace('    expect(await closeShell(page, reopened.runId!)).toBe("succeeded")','''    expect(await closeShell(page, reopened.runId!)).toBe("succeeded")
    await expect.poll(()=>disk().map((r:any)=>r.log)).toEqual(["saved","saved"])
    record("closed",{starts:fake.starts().length})
    expect(fake.starts()).toHaveLength(2)''')
p.write_text(s[:b]+t+s[b:])
