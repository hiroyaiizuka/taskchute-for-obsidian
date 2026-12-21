from pathlib import Path
p=Path("tests/e2e/specs/goals/record-ai-sessions-as-tasks.spec.ts")
s=p.read_text()
def sub(a,b):
 global s
 assert a in s
 s=s.replace(a,b,1)
sub("    await endCli(page, fake, first.id)\n", """    const folder = path.join(home!, ".taskchute", "runtime")
    const raw = () => fs.readFileSync(path.join(folder,fs.readdirSync(folder).find(name=>name.endsWith(".json"))!), "utf8")
    const rowOf = (id:string) => JSON.parse(raw()).runs.find((r:any)=>r.runId===id)
    const snapshot = (label:string) => {
      const text=raw()
      fs.writeFileSync(path.join(process.env.OUT!,label+".json"),text)
      console.log(label, text)
    }
    await expect.poll(()=>rowOf(first.id)?.status).toBe("running")
    snapshot("started")
    const initial = rowOf(first.id)
    expect(initial).not.toHaveProperty("cliEndedAt")
    const firstEnd = await endCli(page, fake, first.id)
    expect(firstEnd!.status).toBe("running")
    await expect.poll(()=>runLogs(vaultDir).some(log=>log.runId===first.id && log.status==="succeeded")).toBe(true)
    const firstTime = new Date(firstEnd!.cliEndedAt!).toISOString()
    snapshot("ended")
    if (process.env.CONTROL==="old") {
      expect(initial).not.toHaveProperty("endsWithProcess")
      expect(rowOf(first.id)).not.toHaveProperty("cliEndedAt")
    } else {
      expect(initial.endsWithProcess).toBe(true)
      expect(rowOf(first.id)).toMatchObject({status:"running",endedAt:null,log:null,endsWithProcess:true,cliEndedAt:firstTime})
    }
""")
sub("    await endCli(page, fake, reopened.runId!)\n","""    snapshot("again")
    expect(rowOf(reopened.runId!)).not.toHaveProperty("cliEndedAt")
    const secondEnd = await endCli(page, fake, reopened.runId!)
    const secondTime = new Date(secondEnd!.cliEndedAt!).toISOString()
    if (process.env.CONTROL!=="old") {
      expect(rowOf(first.id).cliEndedAt).toBe(firstTime)
      expect(rowOf(reopened.runId!)).toMatchObject({endsWithProcess:true,cliEndedAt:secondTime,status:"running",endedAt:null,log:null})
      expect(secondTime).not.toBe(firstTime)
    }
""")
sub('    expect(await closeShell(page, reopened.runId!)).toBe("succeeded")','''    expect(await closeShell(page, reopened.runId!)).toBe("succeeded")
    if (process.env.CONTROL!=="old") {
      await expect.poll(()=>rowOf(first.id)?.log).toBe("saved")
      await expect.poll(()=>rowOf(reopened.runId!)?.log).toBe("saved")
      expect(rowOf(first.id).cliEndedAt).toBe(firstTime)
      expect(rowOf(reopened.runId!).cliEndedAt).toBe(secondTime)
    }
    snapshot("closed")''')
p.write_text(s)
