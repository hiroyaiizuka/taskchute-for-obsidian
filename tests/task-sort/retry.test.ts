import { Notice, TFile, TFolder } from 'obsidian'
import { initializeServices } from '@/app/serviceFactory'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

import {readFileSync} from 'fs'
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
  const services = await initializeServices(app.plugin as unknown as Parameters<typeof initializeServices>[0])
  Object.assign(app.plugin, services)
  const pm = services.pathManager
    return pm
  }
const path='TaskChute/Task/Work.md',day='2026-12-16'
type Input = {bytes: [string,string][], settings:{folderNames:{log?:string}}}
const defaultState='TaskChute/Logs/2026-12-state.json'
const timers='TaskChute/Logs/running-task.json'
const log='TaskChute/Logs/2026-12-tasks.json'
const prompts=()=>document.querySelector<HTMLButtonElement>('[data-folder-choice="Logs"]')
const cancel=(el:Element)=>Array.from(el.querySelectorAll('button')).find(btn=>btn.textContent?.trim()==='Cancel')!
const matrix=['legacy cancel','ordinary cancel','offday cancel','ordinary close','legacy before','ordinary before','offday before','ordinary after','offday after','legacy after','ordinary reload','ordinary double','ordinary settings','legacy settings','offday settings','ordinary unread','offday unread','legacy unread','ordinary dismiss','live before','offday dismiss','ordinary singular',
 'ordinary reselect','ordinary edit','ordinary switch','offday reload']
test.each(matrix)('reuse %s',async scenario=>{
 const [kind,mode]=scenario.split(' ')
 const changed=['reselect','edit','switch'].includes(mode)
 const input=JSON.parse(readFileSync(__dirname + '/fixtures/reuse/seed.json','utf8')) as Input
 if(kind!=='legacy')input.bytes=input.bytes.filter(([p])=>!p.includes('/Logs/')||p===timers)
 if(kind==='offday')for(const entry of input.bytes)if(entry[0]===path)entry[1]=entry[1].replace(day,'2026-12-15')
 if(kind==='live'){
  const run={date:day,taskTitle:'Renamed',taskId:'tc-A',taskPath:'TaskChute/Task/Renamed.md',startTime:'2026-12-16T00:00:00.000Z',isRoutine:true,slotKey:'none',instanceId:'TaskChute/Task/Renamed.md_2026-12-16_base'}
  input.bytes.find(([p])=>p===timers)![1]=JSON.stringify([run])
 }
 const destination=mode==='singular'?'Log':'Logs'
 const state=defaultState.replace('/Logs/', '/'+destination+'/')
 const pending=['cancel','close','settings','dismiss','singular'].includes(mode)
 if(pending)delete input.settings.folderNames.log
 const start=async (data:Input)=>{
  const app=new Obsidian()
  for(const [p,t] of data.bytes)app.vault.put(p,t)
  Object.assign(app.plugin.settings,data.settings)
  if(changed)app.plugin.settings.showTaskCreationAdvancedSettings=true
  app.wait(1)
  app.plugin.app.metadataCache.getFirstLinkpathDest=name=>app.vault.files.get(name+'.md')?.file??null
  const pm=await setup(app)
  const view=await app.openView()
  Object.assign(app.plugin,{taskChuteViews:{getViews:()=>[view]}})
  await flush()
  const close=()=>{app.closeViews();pm.dispose();document.body.innerHTML=''}
  return {app,view,close}
 }
 const {app,view,close}=await start(input)
 const text=(p:string)=>app.vault.files.get(p)?.text
 const writes:string[]=[]
 const put=app.vault.put.bind(app.vault)
 const before=Object.fromEntries(input.bytes)
 let faults=0,armed=true
 app.vault.put=(p,t)=>{
  if(armed && p===state){
   if(((mode==='before'||mode==='reselect')&&(kind!=='live'||faults===0))||(mode==='after'&&faults>0)){faults++;throw Error('fixture:before')}
   if(mode==='after'||mode==='unread'||mode==='edit'||mode==='switch'){faults++;writes.push(p);put(p,t);throw Error('fixture:after')}
  }
  writes.push(p);return put(p,t)
 }
 const copies=():{instanceId:string,originalTaskId:string,scheduledTime?:string}[]=>JSON.parse(text(state)??'{}').days?.[day]?.duplicatedInstances??[]
 const rows=()=>view.taskInstances.map(i=>[i.task.taskId,i.state,i.instanceId])
 const snap=(step:string,modal:Element)=>{
  const notices=jest.mocked(Notice).mock.calls.map(c=>typeof c[0]==='string'?c[0]:c[0].textContent)
  process.stdout.write('CASE '+JSON.stringify({scenario,step,closed:!modal.isConnected,notices,faults,writes:writes.slice(),copies:copies().map(c=>c.instanceId),rows:rows()})+'\n')
  expect(writes.filter(p=>!p.startsWith('TaskChute/'+destination+'/'))).toEqual([])
  expect(text(timers)).toBe(before[timers])
  expect(text(path)).toBe(before[path])
  if(kind==='legacy')expect(JSON.parse(text(log)!).taskExecutions[day]).toEqual(JSON.parse(before[log]).taskExecutions[day])
  return notices
 }
 const form=async()=>{
  jest.mocked(Notice).mockClear()
  view.taskCreationController.showAddTaskModal()
  const modal=document.querySelector<HTMLElement>('.modal-container')!
  const name=modal.querySelector<HTMLInputElement>('input.form-input')!
  name.value='Work';name.dispatchEvent(new Event('input',{bubbles:true}));name.focus()
  await new Promise(resolve=>setTimeout(resolve,170))
  const item=Array.from(document.querySelectorAll<HTMLElement>('.suggestion-item')).find(e=>e.textContent?.includes('Work'))!
  item.click();await flush()
  const radio=modal.querySelector<HTMLInputElement>('input[name=taskCreationMode]:checked')!
  expect(radio.value).toBe('reuse')
  const submit=modal.querySelector<HTMLButtonElement>('button[type=submit]')!
  return {modal,name,radio,submit}
 }
 const settle=async()=>{await flush();await view.executionLogService.ensureReconciled();await flush()}
 try{
  const {modal,name,radio,submit}=await form()
  expect(writes).toEqual([])
  if(kind==='live')expect(view.taskInstances.some(i=>i.task.taskId==='tc-A'&&i.state==='running')).toBe(true)
  const setTime=(time:string)=>{
   modal.querySelector('details')!.open=true
   const field=modal.querySelector<HTMLInputElement>('.task-creation-scheduled-time')!
   field.value=time
   field.dispatchEvent(new Event('input',{bubbles:true}))
  }
  if(changed)setTime('11:12')
  if(mode==='settings')jest.spyOn(app.plugin,'saveSettings').mockRejectedValueOnce(Error('fixture:settings'))
  if(mode==='reload')jest.spyOn(view,'reloadTasksAndRestore').mockRejectedValueOnce(Error('fixture:reload'))
  submit.click();if(mode==='double')submit.click();await flush()
  if(pending){
   expect(prompts()).toBeTruthy()
   if(mode==='close'||mode==='dismiss')cancel(modal).click()
   if(mode==='settings'||mode==='dismiss')prompts()!.click()
   else cancel(prompts()!.closest('.modal-container')!).click()
  }
  await settle()
  const notices=snap('first',modal)
  armed=false
  if(mode==='reload'){
   expect(notices.join(' ')).not.toMatch(/Failed to reuse/)
   expect(notices.join(' ')).toMatch(/saved.*refresh/i)
   expect(modal.isConnected).toBe(false)
  }
  if(changed){
   expect(faults).toBeGreaterThan(0)
   expect(modal.isConnected).toBe(true)
   const prior=copies()[0]?.instanceId
   if(mode==='edit')setTime('14:15')
   else {
    name.blur();name.focus()
    name.value='Renamed'
    name.dispatchEvent(new Event('input',{bubbles:true}))
    await new Promise(resolve=>setTimeout(resolve,170))
    Array.from(document.querySelectorAll<HTMLElement>('.suggestion-item')).find(e=>e.textContent?.includes('Renamed'))!.click()
    await flush()
    expect(radio.checked).toBe(true)
   }
   if(mode==='switch'){
    const original=app.vault.adapter.read.bind(app.vault.adapter)
    const read=jest.spyOn(app.vault.adapter,'read').mockImplementation(async p=>{
     if(p===state)throw Error('fixture:unreadable')
     return original(p)
    })
    submit.click();await settle()
    const unknown=snap('unknown',modal)
    expect(read).toHaveBeenCalledWith(state)
    read.mockRestore()
    expect(unknown.join(' ')).toMatch(/verify/i)
    expect(modal.isConnected).toBe(true)
    expect(writes).toEqual([state])
   }
   submit.click();await settle()
   const result=snap('changed',modal)
   if(mode==='reselect'){
    expect(prior).toBeUndefined()
    expect(modal.isConnected).toBe(false)
   }else{
    expect(modal.isConnected).toBe(true)
    expect(result.join(' ')).toMatch(/Work.*11:12.*edit/i)
    expect(copies()[0].instanceId).toBe(prior)
    cancel(modal).click()
   }
   expect(writes).toEqual([state])
   expect(copies()[0].scheduledTime).toBe('11:12')
  }
  if(mode==='close'||mode==='dismiss'){expect(modal.isConnected).toBe(false);expect(writes).toEqual([]);expect(notices.join(' ')).not.toMatch(/Duplicated|Reused/);return}
  if(mode==='cancel'||mode==='before'||mode==='settings'||mode==='singular'){
   if(pending)expect(app.plugin.settings.folderNames?.log).toBeUndefined()
   expect(notices.join(' ')).not.toMatch(/Duplicated|Reused/)
   expect(copies()).toHaveLength(0)
   expect(writes).toEqual([])
   expect(modal.isConnected).toBe(true)
   expect(name.value).toBe('Work');expect(radio.checked).toBe(true)
   expect(submit.disabled).toBe(false)
   submit.click();await flush()
   if(pending)document.querySelector<HTMLButtonElement>('[data-folder-choice="'+destination+'"]')!.click()
   await settle()
   snap('retry',modal)
   expect(writes).toEqual([state])
   expect(modal.isConnected).toBe(false)
  }else if(mode==='after'||mode==='reload'||mode==='unread'){
   expect(copies()).toHaveLength(1)
   if(mode!=='reload'){expect(modal.isConnected).toBe(true);expect(notices.join(' ')).not.toMatch(/Duplicated|Reused/)}
   const prior=copies()[0].instanceId
   if(mode==='unread'){
    const original=app.vault.adapter.read.bind(app.vault.adapter)
    const read=jest.spyOn(app.vault.adapter,'read').mockImplementation(async p=>{
     if(p===state)throw Error('fixture:unreadable')
     return original(p)
    })
    const n=writes.length
    submit.click();await settle();snap('unreadable',modal)
    const reads=read.mock.calls.map(([p])=>p)
    read.mockRestore()
    expect(writes.length).toBe(n)
    expect(reads).toContain(state)
    expect(modal.isConnected).toBe(true)
   }
   if(modal.isConnected){submit.click();await settle();snap('again',modal)}
   expect(copies().map(c=>c.instanceId)).toEqual([prior])
   expect(modal.isConnected).toBe(false)
   expect(writes).toEqual([state])
  }
  expect(copies().map(c=>c.originalTaskId)).toEqual([mode==='reselect'?'tc-A':'tc-B'])
  await view.reloadTasksAndRestore();await settle();snap('reload',modal)
  expect(view.taskInstances.filter(i=>i.instanceId===copies()[0].instanceId&&i.state==='idle')).toHaveLength(1)
  if(mode==='double'){
   const second=await form()
   second.submit.click();await settle();snap('independent',second.modal)
   expect(new Set(copies().map(c=>c.instanceId)).size).toEqual(2)
  }
  if(changed){
   expect(copies()).toHaveLength(1)
   expect(copies()[0].scheduledTime).toBe('11:12')
   expect(text('TaskChute/Log/seed.json')).toBe(before['TaskChute/Log/seed.json'])
  }
  const saved={bytes:Array.from(app.vault.files,([p,f]):[string,string]=>[p,f.text]),settings:JSON.parse(JSON.stringify(app.plugin.settings))}
  close()
  const cold=await start(saved)
  try{
   const ids=copies().map(c=>c.instanceId)
   expect(cold.view.taskInstances.filter(i=>ids.includes(i.instanceId)&&i.state==='idle')).toHaveLength(mode==='double'?2:1)
   expect(JSON.parse(cold.app.vault.files.get(state)!.text).days[day].duplicatedInstances).toEqual(copies())
   expect(cold.app.vault.files.get(timers)?.text).toBe(before[timers])
   if(kind==='live')expect(cold.view.taskInstances.some(i=>i.task.taskId==='tc-A'&&i.state==='running')).toBe(true)
  }finally{cold.close()}
 }finally{close();jest.restoreAllMocks();jest.useRealTimers()}
})
