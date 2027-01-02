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
type Stage = 'takeover' | 'same' | 'old' | 'oldissued' | 'image' | 'autoOnly' | 'autoDraft' | 'issuedImage' | 'issuedSame' | 'before' | 'issued' | 'late' | 'swapped'
async function exercise(stage:Stage){
  const issued=stage==='issued'||stage==='oldissued'||stage==='issuedSame'||stage==='issuedImage'
  const person=stage==='same'||stage==='issuedSame'?'first72':'next72'
  const app=w['app']
  const disk=w['storage']
  const project='Projects/Course.md'
  const makeFile=()=>Object.assign(new TFile(),{path:taskPath,basename:'T',stat:{mtime:10,size:20,ctime:1}})
  const original=makeFile()
  let file=original
  let late: (()=>void) | undefined
  const requests:string[]=[],messages:string[]=[],inbox:string[]=[]
  let connections=0
  const configure=(m:NonNullable<World['manager']>)=>{
    const deps=m['deps']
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
            const {id,method,params}=JSON.parse(line) as {id:number;method:string;params:{prompt:{text:string}[]}}
            requests.push(generation+'/'+method+'/'+id)
            if(method==='initialize')window.queueMicrotask(()=>input({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true},sessionCapabilities:{resume:{}}}}}))
            if(method==='session/new' && !issued && generation===1)late=()=>input({id,result:{sessionId:'ignored-session'}})
            if(method==='session/new' && (issued||generation>1))window.queueMicrotask(()=>{
              w.sessions.set(sid,{host:'claude',id:sid,said:[{by:'agent',text:'fixture history'}],at:Date.now()})
              input({id,result:{sessionId:sid,configOptions:[{id:'mode',name:'Mode',category:'mode',type:'select',currentValue:'auto',options:[{value:'auto',name:'Auto'}]}]}})
            })
            // As Claude Code does, it says which permission it is in.
            if(method==='session/resume'||method==='session/load')window.queueMicrotask(()=>input({id,result:{configOptions:[{id:'mode',name:'Mode',category:'mode',type:'select',currentValue:'default',options:[{value:'default',name:'Manual'}]}]}}))
            if(method==='session/prompt'){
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
  const registered=p.view['chatTab']?.initialQueue?.task===run
  expect(tab.record).toBe(run)
  expect(!!chat.sessionId).toBe(issued)
  await type(p,person,true)
  await type(p,'draft72')
  expect(chat.deliveries).toHaveLength(2)
  expect(chat.deliveries[0].text).toContain('first72')
  expect(chat.deliveries[1].text).toBe(person)
  if(!issued)expect(chat.deliveries.every(d=>!d.handed)).toBe(true)
  if(stage==='takeover'){
    const originalTicket=p.view['chatTab']?.initialQueue?.ticket
    expect(originalTicket).toBeDefined()
    w.openPane()
    await wait()
    const other=w.pane!
    expect(other.view).not.toBe(p.view)
    other.view.openRun(id)
    await wait()
    expect(other.view['chatTab']?.initialQueue).toBeUndefined()
    expect(other.input?.value).not.toBe('draft72')
    expect(p.view['chatTab']?.initialQueue?.ticket).toBe(originalTicket)
    expect(connections).toBe(1)
    expect(messages).toEqual([])
    w.closePane()
    await wait()
  }
  single(p.tabs.filter(t=>t.id===id)).close!.click()
  await wait()
  press(w.confirm!,'Stop and close')
  await wait()
  expect(run.status).toBe('stopped')
  if(issued)expect(m.chatRecovery(id)?.owner).toMatchObject({taskPath,taskId,project,runId:id})
  else {
    expect(messages).toEqual([])
    if(p.el.textContent?.includes('Not saved')){
      expect(state(p)).toBe(tab)
      expect(p.input?.value).toBe('draft72')
      expect(p.el.textContent).toContain('first72')
      expect(p.el.textContent).toContain(person)
    }
  }
  if(!issued) {
    expect(registered).toBe(true)
    expect(p.el.textContent).not.toContain('Not saved')
    const saved=m['deps'].sessionState!.readBeforeFirst!()!
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({owner:{surface:'right',taskPath,taskId,project,host:'claude',runId:id},
      unissued:true,revision:1,draft:'draft72'})
    expect(saved[0].rows.map(r=>r.id)).toEqual(chat.deliveries.map(d=>d.id))
    expect(saved[0].rows.map(r=>r.text)).toEqual(['first72',person])
    expect(saved[0].rows.every(r=>r.attempt===1 && r.evidence==='notDelivered' && r.intent==='closed')).toBe(true)
  } else expect(registered).toBe(false)
  const chosenRow=single(chat.deliveries.filter(r=>!chat.isTaskPrompt(r.message)))
  const keptRow=single(chat.deliveries.filter(r=>chat.isTaskPrompt(r.message)))
  const storageKey=issued?key:key+'.before'
  const saved=single(disk.get(storageKey) as {draft?:string;rows:{id:string;taskPrompt?:boolean;hasImage?:boolean}[]}[])
  expect(saved.rows).toMatchObject([{id:keptRow.id,taskPrompt:true},{id:chosenRow.id,taskPrompt:false}])
  const legacy=stage==='old'||stage==='oldissued'
  if(legacy)for(const r of saved.rows)delete r.taskPrompt
  if(stage==='autoOnly'||stage==='autoDraft'){
    saved.rows=saved.rows.filter(r=>r.id===keptRow.id)
    if(stage==='autoOnly')delete saved.draft
  }
  if(stage==='image'||stage==='issuedImage')delete single(saved.rows.filter(r=>r.id===chosenRow.id)).hasImage
  const baseline=JSON.stringify(disk.get(storageKey))
  w.reload()
  await wait()
  const q=w.pane!
  expect(w.manager!['deps'].app===w['app']).toBe(true)
  expect(connections).toBe(1)
  if(!issued)expect(messages).toEqual([])
  expect(inbox).toEqual([])
  if(stage==='image'||stage==='autoOnly'){
    const before=w.manager!['deps'].sessionState!.readBeforeFirst!()
    if(stage==='image')expect(before).toBeUndefined()
    else expect(before).toEqual([saved])
    expect(rows(q.el,id)).toEqual([])
    expect(JSON.stringify(disk.get(storageKey))).toBe(baseline)
    expect(messages).toEqual([])
    return
  }
  const selected=single(rows(q.el,id))
  expect(selected.closest('.ai-chat__group')?.getAttribute('data-note')).toBe(project)
  if(!issued)expect(selected.textContent).not.toMatch(/first72|next72|draft72/)
  const draftOnly=legacy||stage==='autoDraft'
  expect(selected.textContent).toContain(draftOnly?'Draft':'Not sent')
  const sent=messages.length
  selected.click()
  await wait()
  expect(connections).toBe(1)
  expect(messages).toHaveLength(sent)
  expect(q.input?.value).toBe('draft72')
  expect(read(q.el)).toEqual(draftOnly?[]:[{label:'Not sent',text:person}])
  expect(texts(q.el,'button')).not.toContain('Discard local copy')
  if(draftOnly){
    // The draft of a chat its AI knows can be sent once the person has it go on.
    if(issued)expect(texts(q.el,'button')).toContain('Resume conversation')
    else expect(texts(q.el,'button')).not.toContain('Resume conversation')
    expect(JSON.stringify(disk.get(storageKey))).toBe(baseline)
    expect(inbox).toEqual([])
    return
  }
  if(issued){
    expect(messages).toEqual(['first72'])
    expect(q.view['chatTab']?.beforeFirst).toBeUndefined()
    expect(w.manager!['deps'].sessionState!.readBeforeFirst!()).toEqual([])
    const buttons=all(q.el,'.ai-chat__queued button')
    expect(buttons.map(b=>b.textContent)).toEqual(['Send now'])
    for (const button of buttons) {
      expect(button.matches(':disabled')).toBe(true)
      button.click()
    }
    await wait()
    expect(w.confirm).toBeUndefined()
    expect(connections).toBe(1)
    expect(messages).toEqual(['first72'])
    expect(inbox).toEqual([])
    if(stage==='issuedSame'||stage==='issuedImage'){
      const manager=w.manager!
      const prepare=jest.spyOn(manager,'prepareChatRecoveryResend')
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
      single(rows(q.el,id)).click()
      await wait()
      expect(q.view['selectedGrant']?.()).toBe(true)
      const send=single(all(q.el,'.ai-chat__queued button'))
      if(stage==='issuedImage'){
        expect(send.matches(':disabled')).toBe(true)
        send.click()
        await wait()
        expect(prepare).not.toHaveBeenCalled()
        expect(inbox).toEqual([])
        expect(JSON.stringify(disk.get(storageKey))).toBe(baseline)
        return
      }
      expect(send.matches(':enabled')).toBe(true)
      send.click()
      send.click()
      await wait()
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(prepare).toHaveBeenCalledWith(id,1,chosenRow.id,1)
      expect(inbox).toEqual([person])
      expect(messages).toEqual(['first72',person])
      w.reload()
      await wait()
      expect(w.manager!.chatRecovery(id)).toMatchObject({draft:'draft72',rows:[{id:keptRow.id,taskPrompt:true,text:'first72'}]})
      expect(inbox).toEqual([person])
      return
    }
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
  if(stage==='takeover')return
  const chosen=person
  const untouched='first72'
  const pick=single(all(q.el,'.ai-chat__queued').filter(e=>e.querySelector('.ai-chat__queued-text')?.textContent===chosen)).querySelector('button')!
  const prepare=jest.spyOn(q.view['surface']!,'prepareFirst')
  expect(pick.disabled).toBe(false)
  pick.click()
  pick.click()
  await wait()
  expect(connections).toBe(1)
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(prepare.mock.calls[0][2]).toMatchObject({id:chosenRow.id,attempt:1,text:chosen,taskPrompt:false})
  expect(w.confirm?.textContent).toContain(chosen)
  if(chosen!==untouched)expect(w.confirm?.textContent).not.toContain(untouched)
  expect(w.confirm?.textContent).toContain(taskPath)
  expect(w.confirm?.textContent).toMatch(/Claude/i)
  if(stage==='same'){
    const stale=single(all(w.confirm!,'button').filter(b=>b.textContent==='Send'))
    press(w.confirm!,'Cancel')
    await wait()
    stale.click()
    await wait()
    expect(messages).toEqual([])
    expect(JSON.stringify(disk.get(storageKey))).toBe(baseline)
    pick.click()
    await wait()
    expect(prepare.mock.calls[1][2]).toBe(prepare.mock.calls[0][2])
  }
  if(stage==='swapped')file=makeFile()
  if(stage==='late'){
    expect(late).toBeDefined()
    late!()
    await wait()
    expect(connections).toBe(1)
    expect(messages).toEqual([])
    expect(JSON.stringify(disk.get(key+'.before'))).toBe(baseline)
    const stale=single(all(w.confirm!,'button').filter(b=>b.textContent==='Send'))
    press(w.confirm!,'Cancel')
    await wait()
    stale.click()
    await wait()
    expect(connections).toBe(1)
    expect(messages).toEqual([])
    expect(JSON.stringify(disk.get(key+'.before'))).toBe(baseline)
    return
  }
  press(w.confirm!,'Send')
  await wait()
  if(stage==='swapped'){
    expect(connections).toBe(1)
    expect(messages).toEqual([])
    expect(inbox).toEqual([])
    expect(JSON.stringify(disk.get(key+'.before'))).toBe(baseline)
    return
  }
  expect(connections).toBe(2)
  expect(messages).toEqual([chosen])
  expect(inbox).toEqual([chosen])
  expect(steps.filter(s=>s.startsWith('start:'))).toHaveLength(1)
  expect(requests.filter(s=>s.includes('/session/prompt/'))).toHaveLength(1)
  const local=JSON.stringify([disk.get(key+'.before'),disk.get(key)])
  expect(local).toContain(untouched)
  expect(local).toContain('draft72')
  if(chosen!==untouched)expect(local).not.toContain(chosen)
  expect(w.manager!['deps'].sessionState!.readBeforeFirst!()).toEqual([])
  const remaining=single(w.manager!.chatRecoveries())
  expect(remaining.owner).toMatchObject({taskPath,taskId,project,host:'claude',sessionId:sid})
  expect(remaining.draft).toBe('draft72')
  expect(remaining.rows).toMatchObject([{id:keptRow.id,attempt:1,text:untouched,taskPrompt:true}])
  expect(rows(q.el,remaining.owner.runId)).toHaveLength(1)
  expect(rows(q.el,id)).toHaveLength(0)
  w.reload()
  await wait()
  const reopened=w.pane!
  const draft=single(rows(reopened.el,remaining.owner.runId))
  expect(draft.textContent).toContain('Draft')
  draft.click()
  await wait()
  expect(reopened.input?.value).toBe('draft72')
  expect(read(reopened.el)).toEqual([])
  expect(texts(reopened.el,'button')).not.toContain('Discard local copy')
  expect(w.manager!.chatRecovery(remaining.owner.runId)).toEqual(remaining)
  expect(inbox).toEqual([chosen])
}
test('C1 same card before session recovers from list and explicitly sends one',()=>exercise('before'))
test('C4 issued same task and project retain ordinary recovery only',()=>exercise('issued'))
test('C10 late session response cannot send or change the saved selection',()=>exercise('late'))
test('C11 replacement after selection revokes confirmation',()=>exercise('swapped'))
test('C12 only the matching personal ID can be chosen after cancellation',()=>exercise('same'))
test('C13 a second right pane cannot acquire the current task ticket or copy its draft',()=>exercise('takeover'))

test('issued task with identical text only offers the personal row',()=>exercise('issuedSame'))
test('unissued unmarked task rows keep their draft and stay private',()=>exercise('old'))
test('issued unmarked task rows keep their draft and stay private',()=>exercise('oldissued'))
test('unissued task cannot send only text after losing image evidence',()=>exercise('image'))

test('automatic initial alone stays saved off the personal list',()=>exercise('autoOnly'))
test('automatic initial beside a draft only offers the draft',()=>exercise('autoDraft'))
test('issued task cannot fall back to text when image evidence is missing',()=>exercise('issuedImage'))

test('a draft beside an automatic first prompt has no interruption mark or count', async () => {
  await exercise('autoDraft')
  const root = w.pane!.el
  const copy = single(w.manager!['deps'].sessionState!.readBeforeFirst!()!)
  const row = single(rows(root, copy.owner.runId))
  const kind = root.querySelector('[data-kind="projects"]')!
  expect(row.textContent).toContain('Draft')
  expect({
    dot: !!row.querySelector('.ai-chat__state.is-interrupted'),
    mark: kind.querySelector('.ai-chat__kind-mark')?.textContent,
    label: kind.getAttribute('aria-label'),
    title: kind.getAttribute('title'),
  }).toEqual({ dot: false, mark: '', label: 'Projects', title: 'Projects' })
})
