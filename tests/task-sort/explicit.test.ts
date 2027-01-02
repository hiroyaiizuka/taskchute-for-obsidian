import { Notice, TFile, TFolder } from 'obsidian'
import { initializeServices } from '@/app/serviceFactory'
import { readTaskCards } from '@/features/project/board/readTaskCards'
import * as chooser from '@/ui/modals/ChooseFolderModal'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

import {readFileSync} from 'fs'
import {createHash} from 'crypto'
const mark=(d:unknown)=>process.stdout.write('STEP '+JSON.stringify(d)+'\n')
  const setup = async (app:Obsidian) => {
  const vault = app.plugin.app.vault
  const get = vault.getAbstractFileByPath.bind(vault)
  const folders = new Map<string, TFolder>()
  vault.getAbstractFileByPath = p => {
    const file = get(p)
    if (!file || file instanceof TFile) return file
    const folder = folders.get(p) ?? Object.assign(Object.create(TFolder.prototype) as TFolder, file)
    folders.set(p, folder)
    return folder
  }
  Object.assign(app.plugin.app.workspace, { layoutReady: true })
  const services = await initializeServices(app.plugin as Parameters<typeof initializeServices>[0])
  Object.assign(app.plugin, services)
  const pm = services.pathManager
    return pm
  }
const path='TaskChute/Task/Work.md',project='Projects/Sample.md',day='2026-12-16'
test.each(['seed','true-readOnly','false-readOnly','pending','cancelDuring','ordinary','direct','rapid'])('explicit add %s',async mode=>{
 const paired=mode.endsWith('Only')
 const raw=readFileSync(__dirname + '/fixtures/reuse/'+(paired?mode:'seed')+'.json','utf8')
 const seed=JSON.parse(raw)
 const id=paired?'tc-A':'tc-B'
 const root='TaskChute/'+seed.settings.folderNames.log+'/'
 const log=root+'2026-12-tasks.json',timers=root+'running-task.json',state=root+'2026-12-state.json'
 const original=Object.fromEntries(seed.bytes)
 const old=JSON.parse(original[log]).taskExecutions[day][0]
 const pending=mode==='pending'
 if(pending)delete seed.settings.folderNames.log
 if(mode==='ordinary')seed.bytes=seed.bytes.filter(([p]:string[])=>!p.includes('/Logs/')||p===timers)
 const chooserCall=jest.spyOn(chooser,'showChooseFolderModal').mockResolvedValue(null)
 let minutes=1
 const open=async (input:typeof seed)=>{
  const app=new Obsidian()
  for (const [p,t] of input.bytes)app.vault.put(p,t)
  Object.assign(app.plugin.settings,JSON.parse(JSON.stringify(input.settings)))
  const save=()=>({bytes:Array.from(app.vault.files,([p,f])=>[p,f.text]),settings:JSON.parse(JSON.stringify(app.plugin.settings))})
  expect(save().bytes).toEqual(input.bytes)
  expect(app.plugin.settings.folderNames).toEqual(input.settings.folderNames)
  app.wait(minutes)
  app.plugin.app.metadataCache.getFirstLinkpathDest=name=>app.vault.files.get(name+'.md')?.file??null
  const writes:string[]=[]
  const put=app.vault.put.bind(app.vault)
  app.vault.put=(p,t)=>{writes.push(p);return put(p,t)}
  const trash=jest.spyOn(app.plugin.app.fileManager,'trashFile')
  const pm=await setup(app)
  const view=await app.openView();await flush()
  Object.assign(app.plugin,{taskChuteViews:{getViews:()=>[view]}})
  const text=(p:string)=>app.vault.files.get(p)?.text
  const json=(p:string)=>JSON.parse(text(p)??'{}')
  const settle=async()=>{await flush();await view.executionLogService.ensureReconciled();await flush()}
  const reload=async()=>{await view.reloadTasksAndRestore();await settle()}
  const current=()=>view.taskInstances.filter(i=>i.task.taskId===id&&i.task.file===app.vault.files.get(path)?.file)
  const snap=async(label:string)=>{
   if(!pending){
    view.taskList=document.createElement('div')
    view.containerEl.appendChild(view.taskList)
    const updated=jest.spyOn(view.executionLogService,'updateDailySummaryTotals')
    view['taskListRenderer'].render()
    await updated.mock.results.at(-1)?.value
    updated.mockRestore()
    await settle()
   }
   const rows=view.taskInstances.map(i=>[i.state,i.instanceId,i.task.taskId,i.task.file?.path,i.comment])
   const dom=!pending&&view.taskList?Array.from(view.taskList.querySelectorAll('.task-item')).map(e=>e.getAttribute('data-instance-id')):[]
   const month=json(log),runs=month.taskExecutions?.[day]??[],s=month.dailySummary?.[day]
   const st=json(state).days?.[day]
   const putPaths=writes.splice(0)
   const oldSame=JSON.stringify(runs[0])===JSON.stringify(old)
   mark({mode,label,digest:createHash('sha256').update(raw).digest('hex'),folder:pm.peekGroupFolderPath('log'),rows,dom,summary:s&&[s.totalTasks,s.completedTasks,s.totalMinutes,s.completionRate],runs,oldSame,timers:json(timers),
     copies:st?.duplicatedInstances,deleted:st?.deletedInstances,trash:trash.mock.calls.length,writes:putPaths,
     B:text(path)===original[path],other:text(paired?'Archive/After.md':'TaskChute/Task/Renamed.md')===original[paired?'Archive/After.md':'TaskChute/Task/Renamed.md']})
   expect(text(path)).toBe(original[path])
   expect(text(paired?'Archive/After.md':'TaskChute/Task/Renamed.md')).toBe(original[paired?'Archive/After.md':'TaskChute/Task/Renamed.md'])
   expect(trash).not.toHaveBeenCalled()
   if(mode!=='ordinary')expect(runs[0]).toEqual(old)
   if(!pending){
    expect([...dom].sort()).toEqual(rows.map(r=>r[1]).sort())
    expect(s.totalTasks).toBe(dom.length)
    expect(putPaths.filter(p=>p.startsWith(paired?'TaskChute/Logs/':'TaskChute/Log/'))).toEqual([])
   }else expect(putPaths).toEqual([])
  }
  const add=async(action='save')=>{
   jest.mocked(Notice).mockClear()
   const controller=view.taskCreationController
   const reuse=jest.spyOn(controller as any,'reuseExistingTask')
   const pre=save(),n=writes.length
   controller.showAddTaskModal()
   const modal=document.querySelector('.modal-container')!
   const input=modal.querySelector<HTMLInputElement>('input.form-input')!
   input.value='Work';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus()
   await new Promise(resolve=>setTimeout(resolve,170))
   const suggestion=Array.from(document.querySelectorAll<HTMLElement>('.suggestion-item')).find(e=>e.textContent?.includes('Work'))!
   expect(suggestion).toBeDefined()
   suggestion.click();await flush()
   const radio=modal.querySelector<HTMLInputElement>('input[name=taskCreationMode]:checked')
   expect(radio?.value).toBe('reuse')
   expect(save()).toEqual(pre); expect(writes.length).toBe(n)
   const cancel=Array.from(modal.querySelectorAll('button')).find(e=>e.textContent?.trim()==='Cancel')!
   const submit=modal.querySelector<HTMLButtonElement>('button[type=submit]')!
   if(action!=='cancel')submit.click()
   if(mode==='rapid'&&action==='save')submit.click()
   if(action!=='save')cancel.click()
   await settle()
   const ok=await reuse.mock.results[0]?.value
   mark({mode,action,selected:suggestion.textContent,radio:radio?.value,calls:reuse.mock.calls.map(x=>x[0]),ok,closed:!modal.isConnected,notices:jest.mocked(Notice).mock.calls.map(c=>typeof c[0]==='string'?c[0]:c[0].textContent),writes:writes.slice(n),chooser:chooserCall.mock.calls.length})
   if(pending){expect(ok).toBe(false);expect(modal.isConnected).toBe(true);expect(input.value).toBe('Work');expect(radio?.checked).toBe(true)}
   if(action==='cancel')expect(reuse).not.toHaveBeenCalled()
   if(mode==='rapid'&&action==='save')expect(reuse).toHaveBeenCalledTimes(1)
   reuse.mockRestore()
   if(action!=='save'||pending){expect(save().bytes).toEqual(pre.bytes);expect(writes.length).toBe(n)}
   else expect(ok).toBe(true)
  }
  const click=async(target:typeof view.taskInstances[number])=>{
    const button=Array.from(view.taskList.querySelectorAll<HTMLElement>('.task-item')).find(e=>e.dataset.instanceId===target.instanceId)?.querySelector<HTMLButtonElement>('.play-stop-button')
    expect(button?.disabled).toBe(false);button!.click();await settle()
  }
  const card=async()=>{const [c]=await readTaskCards(app.plugin,view.executionLogService,project,new Date())
   mark({mode,card:c&&[c.column,c.commentCount,c.runs]});expect(c.commentCount).toBe(0)}
  return {app,pm,view,current,add,click,snap,reload,save,card,close:()=>{app.closeViews();pm.dispose();document.body.innerHTML=''}}
 }
 let h=await open(seed)
 const restart=async(label:string)=>{const data=h.save();h.close();minutes+=10;h=await open(data);await h.snap(label)}
 try{
  await h.snap('before')
  if(pending){expect(h.pm.peekGroupFolderPath('log')).toBeNull();await h.add();await h.snap('refused');return}
  if(mode==='direct'){
   const saved=h.save().bytes
   const ok=await h.view.taskCreationController['reuseExistingTask'](path)
   mark({mode,op:'direct',ok})
   expect(ok).toBe(false); expect(h.save().bytes).toEqual(saved)
   await h.snap('directAttempt');return
  }
  if(mode==='cancelDuring'){await h.add('abort');await h.snap('aborted');return}
  if(mode!=='ordinary'){
   await h.card();await h.reload();await h.snap('read')
   await h.add('cancel');await h.snap('cancelled')
   expect(h.current()).toHaveLength(0)
  }
  await h.add();await h.snap('added');await h.reload();await h.snap('reload')
  await restart('cold')
  if(mode==='rapid'){ expect(h.current()).toHaveLength(1);return }
  if(mode==='ordinary'){expect(h.current()).toHaveLength(2);return}
  expect(h.current()).toHaveLength(1)
  expect(h.current()[0].state).toBe('idle')
  await h.card()
  if(mode==='seed'){
   await h.add();await h.snap('second');await restart('secondCold')
   expect(h.current()).toHaveLength(2)
   await h.view['duplicateInstance'](h.current()[0],true);await h.reload();await h.snap('duplicate')
   expect(h.current()).toHaveLength(3)
  }else{
   const target=h.current()[0]
   await h.view['deleteTask'](target);await h.reload();await h.snap('temporary')
   expect(h.current()).toHaveLength(0)
   await h.add();await h.snap('readded');await restart('reopened')
   expect(h.current()).toHaveLength(1)
   await h.click(h.current()[0]);await h.reload();await h.snap('started')
   const running=h.current().find(i=>i.state==='running')!
   h.app.wait(2);await h.click(running);await h.reload();await h.snap('stopped');await restart('finished')
   await h.card()
   const done=h.current().find(i=>i.state==='done')!
   await h.click(done);await h.reload();await h.snap('repeat')
   const again=h.current().find(i=>i.state==='running')!
   h.app.wait(1);await h.click(again);await h.reload();await h.snap('repeatStop');await restart('repeatCold')
   await h.card()
  }
 }finally{h.close();jest.restoreAllMocks();jest.useRealTimers()}
})
