import type { AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { TaskCardDialog } from '@/features/project/ui/TaskCardDialog'
import { moveTaskCard } from '@/features/project/board/moveTaskCard'
import type { TaskCard } from '@/features/project/board/taskBoardModel'
import { RequestedTaskChange, type RequestedTaskChangeHost } from '@/features/core/services/RequestedTaskChange'
import { showAiChatRun } from '@/features/ai-task/ui/chat/showAiChat'
import type { TaskInstance } from '@/types'
import { Component, TFile } from 'obsidian'
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { READY } from './fakeAcpClient'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World, type Pane } from '../chatTabs/chatTabsWorld'

// The task file and its metadata must exist when the real manager restores the session.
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

test.each(['unknown', 'none'])('issued unmarked rows stay private while the draft alone is sent: %s',async mark=>{
  const person='next72'
  const app=w['app']
  const disk=w['storage']
  const project='Projects/Course.md'
  const makeFile=()=>Object.assign(new TFile(),{path:taskPath,basename:'T',stat:{mtime:10,size:20,ctime:1}})
  const original=makeFile()
  const file=original

  const messages: string[] = [], inbox: string[] = []
  const destination: [string,string][] = []
  let connections = 0
  mockTaskSource = deps => {
    const app=w['app']
    Object.assign(app.vault,deps.app.vault,{
      getAbstractFileByPath:(path:string)=>path===taskPath?file:null,
      getFileByPath:(path:string)=>path===taskPath?file:null,
      cachedRead:async()=> '## Prompt\nfirst72',
    })
    Object.assign(app.metadataCache,{getFileCache:(f:TFile)=>f===file?{frontmatter:{taskId,ai_task:true,ai_task_host:'claude'}}:null})
    Object.assign(deps,{app})
    deps.listTaskNotes=()=>[file]
    deps.chatOriginProvider!.getOrigin=()=>({project})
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
              w.sessions.set(sid,{host:'claude',id:sid,said:[{by:'agent',text:'fixture history'}],at:Date.now()})
              input({id,result:{sessionId:sid}})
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
  expect(card.column).toBe('running')
  const run=m.getRun(id)!
  expect(run).toMatchObject({taskPath,taskId,host:'claude',origin:{task:taskPath,project}})
  const chat=m.getConversation(id)!
  const tab=state(p)
  expect(tab.record).toBe(run)
  expect(chat.sessionId).toBe(sid)
  await type(p,person,true)
  await type(p,'draft72')
  expect(chat.deliveries).toHaveLength(2)
  expect(chat.deliveries[0].text).toContain('first72')
  expect(chat.deliveries[1].text).toBe(person)
  single(p.tabs.filter(t=>t.id===id)).close!.click()
  await wait()
  press(w.confirm!,'Stop and close')
  await wait()
  expect(run.status).toBe('stopped')

  const saved=m.chatRecovery(id)!
  expect(saved.rows.map(r=>r.taskPrompt)).toEqual([true,false])
  const legacy=JSON.parse(JSON.stringify(saved)) as typeof saved
  for (const r of legacy.rows) delete r.taskPrompt
  if (mark==='unknown') delete legacy.draftHadAttachments
  disk.set(key,[legacy])
  w.reload()
  await wait()
  const q=w.pane!
  const manager=w.manager!
  const checkPrivate=()=>{
    expect(read(q.el)).toEqual([])
    expect(texts(q.el,'button')).not.toContain('Discard local copy')
    expect(q.el.textContent).not.toMatch(/first72|next72/)
    expect(messages).toEqual(['first72'])
    expect(inbox).toEqual([])
    expect(manager.chatRecovery(id)).toEqual(legacy)
  }
  const select=async()=>{
    single(rows(q.el,id)).click()
    await wait()
    expect(q.input?.value).toBe('draft72')
    checkPrivate()
  }
  await select()
  expect(q.input?.readOnly).toBe(true)
      q.view['host'].resumeTask=async chat=>{
        const start=await manager.prepareSessionRun(file,{host:chat.host,modelId:'',effort:'automatic',mode:'brainstorm',
          session:{cwd:chat.cwd,prompt:'',resumeSessionId:chat.sessionId}})
        return (await manager.startPreparedRun(start,{instanceId:'resume72'})).id
      }
      press(q.el,'Resume conversation')
      await wait()
      expect(connections).toBe(2)
      expect(inbox).toEqual([])
      const live=manager.liveRunOf(id)!
      expect(manager['deps'].sessionState!.matchesRun?.(live)).toBe(true)

  expect(destination).toEqual([[sid,'/vault']])
  checkPrivate()
  expect(q.input?.readOnly).toBe(true)
  await select()
  expect(q.input?.readOnly).toBe(false)
  press(q.el,'Send draft')
  await wait()
  if(mark==='unknown'){
    checkPrivate()
    expect(w.confirm?.textContent).toContain('attachments')
    press(w.confirm!, 'Cancel')
    await wait()
    checkPrivate()
    await select()
    press(q.el,'Send draft')
    await wait()
    checkPrivate()
    press(w.confirm!, 'Send text only')
    await wait()
  }
  expect(messages).toEqual(['first72','draft72'])
  expect(inbox).toEqual(['draft72'])
  expect(manager.chatRecovery(id)?.rows).toEqual(legacy.rows)
  expect(manager.chatRecovery(id)?.draft).toBeUndefined()
  w.reload()
  await wait()
  expect(w.manager!.chatRecovery(id)?.rows).toEqual(legacy.rows)
  expect(w.manager!.chatRecovery(id)?.draft).toBeUndefined()
  expect(rows(w.pane!.el,id)).toEqual([])
  expect(inbox).toEqual(['draft72'])
})
