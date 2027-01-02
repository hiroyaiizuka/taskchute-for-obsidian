import { resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'
import type { AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { TaskCardDialog } from '@/features/project/ui/TaskCardDialog'
import { moveTaskCard } from '@/features/project/board/moveTaskCard'
import type { TaskCard } from '@/features/project/board/taskBoardModel'
import { RequestedTaskChange, type RequestedTaskChangeHost } from '@/features/core/services/RequestedTaskChange'
import { showAiChatRun } from '@/features/ai-task/ui/chat/showAiChat'
import type { TaskInstance } from '@/types'
import { Component, Notice, TFile } from 'obsidian'
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { READY } from './fakeAcpClient'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World, type Pane } from '../chatTabs/chatTabsWorld'

// Install the vault and project provider before the real constructor, even on a cold start.
let mockTaskSource: ((deps:AiTaskManagerDeps)=>void)|undefined
jest.mock('@/features/ai-task/services/AiTaskManager',()=>{
  const actual=jest.requireActual<typeof import('@/features/ai-task/services/AiTaskManager')>('@/features/ai-task/services/AiTaskManager')
  return {...actual,AiTaskManager:new Proxy(actual.AiTaskManager,{
    construct(Target,args:[AiTaskManagerDeps]) {
      mockTaskSource?.(args[0])
      return new Target(...args)
    },
  })}
})
afterEach(()=>{mockTaskSource=undefined})

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const visible = (node: Element) => !node.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')
const all = (el: Element, selector: string) => Array.from(el.querySelectorAll<HTMLElement>(selector)).filter(visible)
const texts = (el: Element, selector: string) => all(el, selector).map(n => n.textContent)
function rows(el: Element, id: string) {
  return all(el, '[data-run]').filter(n => n.dataset.run === id).flatMap(n => all(n, '.ai-chat__row-self'))
}
function single<T>(items: readonly T[]): T {
  expect(items).toHaveLength(1)
  return items[0]
}
function read(el: Element) {
  return all(el, '.ai-chat__queued').map(row => ({
    label: single(texts(row, '.ai-chat__queued-label')),
    text: single(texts(row, '.ai-chat__queued-text')),
  }))
}
function press(root: Element, label: string) {
  single(all(root, 'button:enabled').filter(b => b.textContent?.trim() === label)).click()
}

const state = (p: Pane) => p.view['chatTab']!
let w: World
const wait = () => w.pass(500)
async function type(p: Pane, text: string, send = false) {
  const box = p.input!
  box.value = text
  box.dispatchEvent(new Event('input'))
  if (send) expect(ACTIONS.send(w, p)).toEqual({ sent: true })
  await wait()
}
beforeEach(() => { jest.useFakeTimers(); w = new World() })
afterEach(() => {
  while (w.pane) w.closePane()
  w.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const key='taskchute-plus.ai-chat-recovery.v1'
const taskPath='Tasks/T.md'
const taskId='00000000-0000-4000-8000-000000000001'
const sid='session-view-56'

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZPxAAAAAASUVORK5CYII='
async function attach(p:Pane) {
  const input = p.find<HTMLInputElement>('.ai-chat__file-input')!
  const bytes = Uint8Array.from(atob(pixel), c => c.charCodeAt(0))
  const file = new File([bytes], 'pixel.png', { type: 'image/png' })
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer })
  Object.defineProperty(input, 'files', { value: [file] })
  input.dispatchEvent(new Event('change'))
  await wait()
  expect(p.find('.ai-chat__attachments img')?.getAttribute('src')).toContain(pixel)
}

type Swap = 'before reload' | 'after selection'
type Stage = Swap | 'C4' | 'same text' | 'image unknown' | 'late metadata' | 'late file' |
  'recreated' | 'replaced after selection' | 'another pane' | 'cancelled consent'

async function exercise(stage:Stage) {
  const sameId=stage==='before reload'||stage==='after selection'
  const person=stage==='same text'?'first72':'next72'
  const app=w['app']
  const disk=w['storage']
  const project='Projects/Course.md'
  const makeFile=()=>Object.assign(new TFile(),{path:taskPath,basename:'T',stat:{mtime:10,size:20,ctime:1}})
  const original=makeFile()
  let file=original
  const course=Object.assign(new TFile(),{path:project,basename:'Course'})
  let available=true, indexed=true
  const lookup=(path:string)=>path===taskPath && available?file:path===project?course:null

  const messages: string[] = [], inbox: string[] = []
  const destination: [string,string][] = []
  let connections = 0
  mockTaskSource = deps => {
    const app=w['app']
    Object.assign(app.vault,deps.app.vault,{
      getAbstractFileByPath:lookup,
      getFileByPath:lookup,
      cachedRead:async()=> '## Prompt\nfirst72',
    })
    Object.assign(app.metadataCache,{getFileCache:(f:TFile)=>f===file && indexed?{frontmatter:{
      taskId:file===original||sameId?taskId:'00000000-0000-4000-8000-000000000002',
      project_path:project,ai_task:true,ai_task_host:'claude',
    }}:null})
    Object.assign(deps,{app})
    deps.listTaskNotes=()=>available?[file]:[]
    deps.chatOriginProvider!.getOrigin=(task,meta)=>({project:resolveTaskProjectFile(app,task.path,meta)?.path})
  }
  const configure=(m:NonNullable<World['manager']>)=>{
    const deps=m['deps']
    deps.chat!.createConversation=opts=>new ChatConversation({
      ...opts,clientVersion:'1.0.0',resolveLaunch:async()=>({command:'test',args:[],env:{}}),
      checkSetup:async()=>READY,noteUri:p=>'file:///vault/'+p,readNote:async()=>'',noticeText:()=>'',
      gateway:{spawnProcess(){
        const generation=++connections
        let receive:(line:string)=>void=()=>{ /* not listening yet */ }
        const input=(data:object)=>receive(JSON.stringify({jsonrpc:'2.0',...data})+'\n')
        const handle:SpawnedProcessHandle={
          onStdout(cb){receive=cb},onStderr(){},onExit(){},kill(){},
          writeStdin(line){
            const {id,method,params}=JSON.parse(line) as {id:number;method:string;params:{cwd:string;sessionId:string;prompt:{text:string}[]}}
            if(method==='initialize')window.queueMicrotask(()=>input({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true},sessionCapabilities:{resume:{}}}}}))
            if(method==='session/new')window.queueMicrotask(()=>{
              expect(params.cwd).toBe('/vault')
              w.sessions.set(sid,{host:'claude',id:sid,said:[{by:'agent',text:'fixture history'}],at:Date.now()})
              input({id,result:{sessionId:sid,configOptions:[{id:'mode',name:'Mode',category:'mode',type:'select',currentValue:'auto',options:[{value:'auto',name:'Auto'}]}]}})
            })

            // As Claude Code does, it says which permission it is in.
            if(method==='session/resume'||method==='session/load'){
              destination.push([params.sessionId,params.cwd])
              window.queueMicrotask(()=>input({id,result:{configOptions:[{id:'mode',name:'Mode',category:'mode',type:'select',currentValue:'default',options:[{value:'default',name:'Manual'}]}]}}))
            }
            if(method==='session/prompt'){
              expect(params.sessionId).toBe(sid)
              expect(params.prompt).toHaveLength(1)
              const text=params.prompt[0].text
              messages.push(text)
              const answer=()=>{inbox.push(text);input({id,result:{stopReason:'end_turn'}})}
              if(generation>1)window.queueMicrotask(answer)
            }
          },
        }
        return handle
      }},
    })

    return m
  }
  const factory=w['newManager'].bind(w)
  Object.assign(w,{newManager:()=>configure(factory())})
  mockTaskSource(w.manager!['deps'])
  const m=configure(w.manager!)
  w.canRead=true
  w.openPane()
  await wait()
  const p=w.pane!
  const card={column:'today',isRoutine:false,isToday:true,handStatus:null,reopenedAt:null,
    task:{name:'T',path:taskPath,isAi:true,taskId,projectPath:project},runs:[],runningSince:null,run:null} as unknown as TaskCard
  const row={task:{file,path:taskPath,name:'T',taskId},instanceId:'today72',state:'idle'} as TaskInstance
  const steps:string[]=[]
  // Use the production board and timer request dispatcher. Simulate only the day's timer persistence.
  function unused():never {throw new Error('Unexpected timer transition')}
  const timer=new RequestedTaskChange({
    loadCandidate:unused,dropCandidate:unused,moveCandidateToToday:unused,addExtraRow:unused,
    canStart:unused,hasComment:unused,resume:unused,complete:unused,reset:unused,remember:unused,
    restoreFinished:unused,restoreTimer:unused,stopTimers:unused,resetTimerOffList:unused,reopenSession:unused,
    getRows:()=>[row],loadTimersOffList:async()=>[],isSession:()=>false,
    start:async(selected:TaskInstance)=>{
      expect(selected).toBe(row)
      expect(selected.task.file).toBe(original)
      const prepared=await m.prepareRun(original,{mode:'chat'})
      steps.push('prepare:'+prepared.taskId)
      row.state='running'
      const run=await m.startPreparedRun(prepared,{instanceId:selected.instanceId})
      steps.push('start:'+run.id)
      await showAiChatRun(app,run.id)
    },
  } satisfies RequestedTaskChangeHost)
  const interval = Object.getOwnPropertyDescriptor(Component.prototype, 'registerInterval')
  const toggle = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'toggle')
  Object.assign(Component.prototype,{registerInterval:()=>{}})
  Object.assign(HTMLElement.prototype,{toggle(this:HTMLElement,show:boolean){this.hidden=!show}})
  const dialog=new TaskCardDialog({app,getCard:()=>card,openNote:jest.fn(),commentsOf:()=>null,
    editCompletion:jest.fn(),chatsOf:()=>[],openChat:jest.fn(),
    move:async(c,to)=>{
      steps.push(c.column+'>'+to)
      await moveTaskCard({app,changeTimer:(note,change)=>timer.apply(note,change)},c,to,new Date())
      c.column=to
    }})
  try {
    dialog.open()
    await wait()
    const selection=dialog.contentEl.querySelector('select')!
    expect(selection.value).toBe('today')
    selection.value='running'
    selection.dispatchEvent(new Event('change'))
    await wait()
  } finally {
    dialog.close()
    if (interval) Object.defineProperty(Component.prototype, 'registerInterval', interval)
    else Reflect.deleteProperty(Component.prototype, 'registerInterval')
    if (toggle) Object.defineProperty(HTMLElement.prototype, 'toggle', toggle)
    else Reflect.deleteProperty(HTMLElement.prototype, 'toggle')
  }
  const id=p.shown
  expect(steps).toEqual(['today>running','prepare:'+taskId,'start:'+id])
  expect(card.column).toBe('running')
  const run=m.getRun(id)!
  expect(run).toMatchObject({taskPath,taskId,host:'claude',origin:{task:taskPath,project}})
  const chat=m.getConversation(id)!
  const tab=state(p)
  expect(tab.record).toBe(run)
  expect(chat.sessionId).toBe(sid)
  await type(p,person,true)
  if(stage==='cancelled consent')await attach(p)
  await type(p,'draft72')
  expect(chat.deliveries).toHaveLength(2)
  expect(chat.deliveries[0].text).toContain('first72')
  expect(chat.deliveries[1].text).toBe(person)
  single(p.tabs.filter(t=>t.id===id)).close!.click()
  await wait()
  press(w.confirm!,'Stop and close')
  await wait()
  expect(run.status).toBe('stopped')

  if(stage==='cancelled consent'){
    // As a version wrote it that kept only the words of a draft, and that something had been attached.
    const {rows:[first,second,written],...rest}=m.chatRecovery(id)!
    expect(written).toMatchObject({text:'draft72',hasImage:true,taskPrompt:false})
    disk.set(key,[{...rest,rows:[first,second],draft:written.text,draftHadAttachments:true}])
  }
  const saved=m.chatRecovery(id)!
  expect(saved.rows.map(r=>r.taskPrompt)).toEqual([true,false])

  const [automatic,chosen]=saved.rows
  expect(saved.owner).toMatchObject({runId:id,host:'claude',taskId,taskPath,project,sessionId:sid})
  expect(saved.place).toMatchObject({cwd:'/vault',folder:'/vault'})
  expect(saved.draft).toBe('draft72')
  expect(saved.draftHadAttachments).toBe(stage==='cancelled consent')
  expect(automatic.id).not.toBe(chosen.id)
  if(stage==='image unknown'){
    const stored=single(disk.get(key) as {rows:{id:string;hasImage?:boolean}[]}[])
    delete single(stored.rows.filter(r=>r.id===chosen.id)).hasImage
  }
  const baseline=JSON.stringify(disk.get(key))
  available=stage!=='late file'
  indexed=stage!=='late metadata'
  if(stage==='recreated'||stage==='before reload')file=makeFile()
  w.reload(stage === 'before reload')
  await wait()
  const manager=w.manager!
  const unchanged=()=>{
    expect(messages).toEqual(['first72'])
    expect(inbox).toEqual([])
    expect(JSON.stringify(disk.get(key))).toBe(baseline)
  }
  const privateCopy=(pane:Pane)=>{
    expect(pane.input?.value).not.toBe('draft72')
    expect(read(pane.el)).toEqual([])
    expect(pane.el.textContent).not.toMatch(/next72|draft72/)
    expect(texts(pane.el,'button')).not.toContain('Resume conversation')
    unchanged()
  }
  if(stage==='recreated'||!available||!indexed){
    expect(rows(w.pane!.el,id)).toEqual([])
    privateCopy(w.pane!)
    if(stage==='recreated')return
    // Open a fresh right view with the same, already constructed manager.
    w.closePane()
    available=indexed=true
    w.openPane()
    await wait()
    expect(w.manager).toBe(manager)
    privateCopy(w.pane!)
  }
  const q=w.pane!
  function connectResume(){
    q.view['host'].resumeTask=async chat=>{
      const start=await manager.prepareSessionRun(file,{host:chat.host,modelId:'',effort:'automatic',mode:'brainstorm',
        session:{cwd:chat.cwd,prompt:'',resumeSessionId:chat.sessionId}})
      return (await manager.startPreparedRun(start,{instanceId:'resume72'})).id
    }
  }

  if(sameId){
    // Count each stage independently, including writes that receipt cleanup may replace.
    const writes=jest.spyOn(disk,'set')
    const prepare=jest.spyOn(manager,'prepareChatRecoveryResend')
    connectResume()
    const listed=rows(q.el,id)
    expect(listed.length).toBeLessThanOrEqual(1)
    listed[0]?.click()
    await wait()
    const draftVisible=q.input?.value===saved.draft
    const personalVisible=read(q.el).some(row=>row.text===person)
    const resume=all(q.el,'button:enabled').find(b=>b.textContent==='Resume conversation')
    resume?.click()
    await wait()
    const beforeSend=messages.length-1
    if(destination.length){
      single(rows(q.el,id)).click()
      await wait()
    }
    const send=all(q.el,'.ai-chat__queued button:enabled').find(b=>b.textContent==='Send now')
    if(stage==='after selection'){
      expect(draftVisible && personalVisible && !!resume && !!send && q.view['selectedGrant']?.()).toBe(true)
      file=makeFile()
    }
    expect(file!==original && lookup(taskPath)===file).toBe(true)
    send?.click()
    await wait()
    const reservations=writes.mock.calls.filter(([k,v])=>k===key && (v as (typeof saved)[]).some(copy=>
      copy.owner.runId===id && copy.rows.some(row=>row.id===chosen.id && row.attempt===2 && row.intent==='unverified')))
    const retained=(disk.get(key) as (typeof saved)[]).find(copy=>copy.owner.runId===id)
    const validBeforeSwap=stage==='after selection'
    expect({
      draftVisible,personalVisible,resumeOffered:!!resume,resumed:destination.length,
      wrongTarget:destination.some(([session,cwd])=>session!==sid||cwd!==saved.place?.cwd),
      beforeSend,prepared:prepare.mock.calls.length,reserved:reservations.length,
      prompts:messages.length-1,personal:messages.slice(1).filter(text=>text===person).length,
      replies:inbox.length,personalReplies:inbox.filter(text=>text===person).length,
      draftKept:retained?.draft===saved.draft,automaticKept:retained?.rows.some(row=>row.id===automatic.id),
      personalKept:retained?.rows.some(row=>row.id===chosen.id),unchanged:JSON.stringify(disk.get(key))===baseline,
    }).toEqual({
      draftVisible:validBeforeSwap,personalVisible:validBeforeSwap,resumeOffered:validBeforeSwap,
      resumed:validBeforeSwap?1:0,wrongTarget:false,beforeSend:0,prepared:0,reserved:0,
      prompts:0,personal:0,replies:0,personalReplies:0,draftKept:true,automaticKept:true,personalKept:true,unchanged:true,
    })
    return
  }
  const selected=single(rows(q.el,id))
  expect(selected.closest('.ai-chat__group')?.getAttribute('data-note')).toBe(project)
  expect(selected.textContent).toContain('Not sent')
  selected.click()
  await wait()
  unchanged()
  expect(destination).toEqual([])
  expect(connections).toBe(1)
  expect(q.input?.value).toBe('draft72')
  expect(read(q.el)).toEqual([{label:'Not sent',text:person}])
  expect(texts(q.el,'button')).not.toContain('Discard local copy')
  expect(q.view['chatTab']?.beforeFirst).toBeUndefined()
  expect(manager['deps'].sessionState!.readBeforeFirst!()).toEqual([])
  const disabled=single(all(q.el,'.ai-chat__queued button'))
  expect(disabled.textContent).toBe('Send now')
  expect(disabled.matches(':disabled')).toBe(true)
  disabled.click()
  await wait()
  expect(w.confirm).toBeUndefined()
  unchanged()
  if(stage==='C4'){
    const savedTab = state(q)
    const readStorage = disk.get.bind(disk)
    const snapshot = JSON.stringify(readStorage(key))
    const failure = jest.spyOn(disk, 'get').mockImplementation(k => {
      if (k === key) throw Error('storage unavailable')
      return readStorage(k)
    })
    jest.mocked(Notice).mockClear()
    single(q.tabs.filter(t => t.id === id)).button!.click()
    await wait()
    expect(Notice).toHaveBeenCalledWith('Could not read saved messages.')
    expect(state(q)).toBe(savedTab)
    expect(q.input?.value).toBe('draft72')
    expect(read(q.el).map(r => r.text)).toEqual([person])
    expect(JSON.stringify(readStorage(key))).toBe(snapshot)
    expect(connections).toBe(1)
    expect(messages).toEqual(['first72'])
    failure.mockRestore()
    return
  }

  const prepare=jest.spyOn(manager,'prepareChatRecoveryResend')
  connectResume()
  press(q.el,'Resume conversation')
  await wait()
  expect(connections).toBe(2)
  expect(destination).toEqual([[sid,'/vault']])
  unchanged()
  expect(manager['deps'].sessionState!.matchesRun?.(manager.liveRunOf(id)!)).toBe(true)
  single(rows(q.el,id)).click()
  await wait()
  expect(q.view['selectedGrant']?.()).toBe(true)
  const send=single(all(q.el,'.ai-chat__queued button'))
  if(stage==='image unknown'){
    expect(send.matches(':disabled')).toBe(true)
    send.click()
  }else if(stage==='replaced after selection'){
    file=makeFile()
    send.click()
  }else if(stage==='another pane'){
    w.closePane()
    w.openPane()
    await wait()
    expect(w.pane).not.toBe(q)
    expect(w.pane!.isMiddle).toBe(false)
    send.click()
    await wait()
    privateCopy(w.pane!)
  }else if(stage==='cancelled consent'){
    press(q.el,'Send draft')
    await wait()
    expect(w.confirm?.textContent).toContain('attachments')
    const stale=single(all(w.confirm!,'button').filter(b=>b.textContent==='Send text only'))
    press(w.confirm!,'Cancel')
    await wait()
    single(rows(q.el,id)).click()
    await wait()
    stale.click()
  }else{
    expect(send.matches(':enabled')).toBe(true)
    send.click()
    send.click()
    await wait()
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(prepare).toHaveBeenCalledWith(id,1,chosen.id,1)
    expect(messages).toEqual(['first72',person])
    expect(inbox).toEqual([person])
    w.reload()
    await wait()
    expect(w.manager!.chatRecovery(id)).toMatchObject({draft:'draft72',rows:[automatic]})
    expect(inbox).toEqual([person])
    return
  }
  await wait()
  expect(prepare).not.toHaveBeenCalled()
  unchanged()
}

test.each<Stage>(['C4','same text','image unknown'])('issued card ready before restoration: %s',exercise)
test.each<Stage>(['late metadata','late file'])('explicit selection after indexing: %s',exercise)
test.each<Stage>(['recreated','replaced after selection','another pane','cancelled consent'])(
  'issued card cannot reuse authority: %s',exercise)

test.each<Swap>(['before reload','after selection'])('same ID replacement: %s',exercise)
