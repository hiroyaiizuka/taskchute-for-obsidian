"""Instrument the original Linux crash measurement in its temporary test checkout."""
from pathlib import Path
p=Path('tests/e2e/specs/home115.spec.ts')
s=p.read_text()
s=s[:s.index('test("late"')]
def replace(a,b):
    global s
    assert s.count(a)==1,a
    s=s.replace(a,b)
replace('Promise<{ id: string; calledAt: number;', 'Promise<{ id: string; sessionId?: string; calledAt: number;')
replace('    const id = await this.page.evaluate(', '    const {id, sessionId} = await this.page.evaluate(')
replace('        return (await aiTaskManager!.startRun(vault.getAbstractFileByPath(file), { mode: "terminal" })).id', '''        const run = await aiTaskManager!.startRun(vault.getAbstractFileByPath(file), { mode: "terminal" })
        return {id:run.id,sessionId:(aiTaskManager!.getRun(run.id) as any)?.terminalSessionId}''')
replace('    return { id, calledAt, aiSeenAt: Date.now() }', '    return { id, sessionId, calledAt, aiSeenAt: Date.now() }')
replace('    const { id, calledAt, aiSeenAt } = await body.start(task)', '    const { id, sessionId, calledAt, aiSeenAt } = await body.start(task)')
replace('  const startAgain = await body.startAgain(task)', '''  if (round === 0) await body.page.screenshot({path:path.join(OUT,"reopened.png")})
  const startAgain = await body.startAgain(task)''')
replace('  back.startAgain !== "started" && back.aliveAis === 1','  back.startAgain === "AiRunAlreadyActiveError" && back.aliveAis === 1')
replace('    await sleep(500)\n    body = await desk.open(config)', '''    await sleep(500)
    if (process.env.SCENE === "fault") {
      // Only damage the throwaway runner's private record which really contains this run.
      expect(filesAtCrash.runIds).toContain(id)
      const files = fs.readdirSync(os.tmpdir()).filter(name => ATTACHMENTS.test(name))
      const one = files.filter(name => JSON.parse(fs.readFileSync(path.join(os.tmpdir(),name),"utf8")).runs.some((r:any)=>r.record.id===id))
      expect(one).toHaveLength(1)
      fs.writeFileSync(path.join(os.tmpdir(), one[0]), "{")
    }
    body = await desk.open(config)''')
replace('    const row = {\n      round,','''    const persisted = desk.run(id)
    expect(persisted?.runId).toBe(id)
    const restoredSessionId=await body.page.evaluate(([plugin,run])=>(window.app.plugins.plugins[plugin] as any).aiTaskManager.getRun(run)?.terminalSessionId,[PLUGIN_ID,id])
    if (process.env.SCENE === "head") {
      expect(sessionId).toBeTruthy()
      expect(restoredSessionId).toBe(sessionId)
      expect(persisted?.endedAt).toBeNull()
      expect(persisted?.log).toBeNull()
      expect(filesAtCrash.runIds).toContain(id)
    }
    if (round === 0) await body.page.screenshot({path:path.join(OUT,"after-retry.png")})
    const row = {
      id, sessionId, restoredSessionId, pid, persisted, round,''')
replace('  expect(await crashAfter("soon", spread(24, 0, 4))).toEqual([])', '''  const scenario=process.env.SCENE
  const failed = await crashAfter("soon",scenario==="fault" ? [0, 1] : spread(24, 0, 4))
  if (scenario==="base" || scenario==="fault") {
    expect(failed.some(({back:b})=>b.aiAlive && b.tabs===0 && b.ledger==="interrupted" && b.startAgain==="started" && b.aliveAis>1)).toBe(true)
  } else {
    expect(scenario).toBe("head")
    expect(failed).toEqual([])
  }''')
p.write_text(s)
