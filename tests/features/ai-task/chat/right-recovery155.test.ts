import { selectRunKind } from '../chatTabs/selectChatKind'
import {ChatLearner} from '@/features/ai-task/chat/ChatLearner'
import {ChatRecorder} from '@/features/ai-task/chat/chatRecorder'
import {SharedChatStore} from '@/features/ai-task/chat/SharedChatStore'
import {BotVault} from '@tests/features/bot/botVault'
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { READY, IN_AUTO } from './fakeAcpClient'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World, type Pane } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const visible = (node: Element) => !node.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')
const all = (el: Element, selector: string) => Array.from(el.querySelectorAll<HTMLElement>(selector)).filter(visible)
const texts = (el: Element, selector: string) => all(el, selector).map(n => n.textContent)
function rows(el: Element, id: string) {
  selectRunKind(el, id)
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

const pane=()=>w.pane!
const el=()=>pane().el
const say=(text:string)=>type(pane(),text,true)
const box=(text:string)=>type(pane(),text)
const held=()=>read(el()).map(r=>[r.text,r.label])
const click=async (label:string,root=el())=>{press(root,label);await wait()}
const hold=(text:string)=>single(all(el(),'.ai-chat__queued').filter(r=>r.querySelector('.ai-chat__queued-text')?.textContent===text))
const choose=async (text:string,label='Send now')=>click(label,hold(text))
const stop=async()=>{const b=pane().find('.ai-chat__send')!;expect(b.getAttribute('aria-label')).toBe('Stop');b.click();await wait()}
const again=async()=>{w.reload();await wait()}
const open=async(id:string)=>{const a=rows(el(),id);if(a.length===1){a[0].click();await wait()}return a.length}
const close=async(id:string)=>{single(pane().tabs.filter(t=>t.id===id)).close!.click();await wait();if(w.confirm)await click('Stop and close',w.confirm)}
async function setup(){
  const wire:{peer:number;id:number;session:string;text:string;method:string;image:boolean;input:(v:object)=>void}[]=[]
  const inbox:string[]=[]
  const methods:string[]=[]
  let stage='',count=0
  const vault=new BotVault()
  const shared=new SharedChatStore(vault.app,()=>'TaskChute/AI/Chats',p=>vault.paths.ensureFolderExists(p))
  const outputs:string[]=[]
  const configure=(m:NonNullable<World['manager']>)=>{
    const deps=m['deps'],app=w['app']
    Object.assign(app.vault,deps.app.vault)
    Object.assign(deps,{app})
    deps.recordChat=(chat,thread)=>{
      const recorder=new ChatRecorder(shared,chat,thread,p=>p)
      const learner=new ChatLearner(chat,thread,async(_,talk)=>{outputs.push(talk);return true},(t,n)=>deps.chatThreads?.learned(t.host,t.sessionId,n))
      return {look(){recorder.look();learner.look()}}
    }
    const original=deps.logWriter.writeRunLog.bind(deps.logWriter)
    deps.logWriter.writeRunLog=(...args)=>{outputs.push(JSON.stringify(args));return original(...args)}
    deps.chat!.createConversation=opts=>new ChatConversation({
      ...opts,clientVersion:'1.0.0',resolveLaunch:async()=>({command:'test',args:[],env:{}}),
      checkSetup:async()=>READY,noteUri:p=>'file:///vault/'+p,readNote:async()=>'',noticeText:()=>'',
      gateway:{spawnProcess(){
        const peer=++count
        let receive:(raw:string)=>void=()=>{}
        const input=(data:object)=>receive(JSON.stringify({jsonrpc:'2.0',...data})+'\n')
        const handle:SpawnedProcessHandle={
          onStdout(cb){receive=cb},onStderr(){},onExit(){},kill(){},
          writeStdin(line){
            const {id,method,params}=JSON.parse(line)
            methods.push(peer+':'+method)
            const reply=(result:object)=>window.queueMicrotask(()=>input({id,result}))
            if(method==='initialize')reply({protocolVersion:1,_meta:{steering:{supported:true}},agentCapabilities:{promptCapabilities:{image:true},sessionCapabilities:{resume:{}}}})
            if(method==='session/new'){
              const sid='right'+peer
              const issue=()=>{
                w.sessions.set(sid,{host:'claude',id:sid,said:[],at:Date.now()})
                const model={id:'model',category:'model',name:'Model',type:'select',currentValue:'small',options:[{value:'small',name:'Small'},{value:'large',name:'Large'}]}
                reply({sessionId:sid,configOptions:[...(stage==='B'?[model]:[]),{id:'mode',name:'Mode',category:'mode',type:'select',currentValue:'auto',options:[{value:'auto',name:'Auto'}]}]})
              }
              issue()
            }
            if(method==='session/set_config_option'){if(stage!=='B')reply({})}
            if(method==='session/resume'){reply(IN_AUTO)}
            if(method==='session/prompt'||method==='_session/steering'){
              const text=params.prompt[0].text
              wire.push({peer,id,session:params.sessionId,text,method,image:params.prompt.some((b:{type:string})=>b.type==='image'),input})
              w.sessions.get(params.sessionId)?.said.push({by:'user',text})
            }
            if(method==='session/cancel'){
              const req=wire.filter(r=>r.peer===peer&&r.method==='session/prompt').at(-1)
              if(req)window.queueMicrotask(()=>input({id:req.id,result:{stopReason:'cancelled'}}))
            }
          },
        };return handle
      }},
    })
    return m
  }
  const factory=w['newManager'].bind(w)
  Object.assign(w,{newManager:()=>configure(factory())})
  configure(w.manager!)
  w.canRead=true
  w.openPane()
  await wait()
  const start=async(mode:string)=>{
    stage=mode
    const run=await w.manager!.startAgentSession({host:'claude',cwd:'/vault',name:'Draft first',prompt:'first',extraArgs:['--model','large']})
    pane().view.openRun(run.id)
    await wait()
    return run.id
  }
  const finish=async(index=wire.length-1)=>{
    const p=wire[index];inbox.push(p.text)
    p.input({id:p.id,result:{stopReason:'end_turn'}});await wait()
  }
  const part=async()=>{
    const p=wire.at(-1)!
    p.input({method:'session/update',params:{sessionId:p.session,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'part'}}}});await wait()
  }
  return {start,finish,part,wire,methods,inbox,outputs,shared,ready(){stage=''}}
}

test.each(['interrupted','absent','new writing'])('a chat that was stopped before its AI had anything, after Obsidian was opened again: %s',async mode=>{
  const x=await setup()
  await x.start('B')
  expect(x.methods.at(-1)).toBe('1:session/set_config_option')
  await say('before')
  await stop()
  await say('after')
  if(mode!=='absent')w.sessions.get('right1')!.said.push({by:'agent',text:'Existing history'})
  await again()
  if(mode==='new writing')await box('keep this')
  x.ready()
  /** What is in the boxes, tab by tab. */
  const written=async()=>{
    const texts:string[]=[]
    for(let at=0;at<pane().tabs.length;at++){pane().tabs[at].button?.click();await wait();const text=pane().input?.value;if(text)texts.push(text)}
    return texts
  }
  // All of it is in the copy of the chat, from which each goes out once it is chosen.
  const said=['first','before','after']
  expect(w.manager!.chatRecoveries().map(({rows})=>rows.map(({text})=>text))).toEqual([said])
  expect(x.wire).toEqual([])
  const [{owner:{runId}}]=w.manager!.chatRecoveries()
  if(mode==='new writing'){
    // The copy is opened beside what is being written, which keeps its box.
    await open(runId)
    expect(held().map(([word])=>word)).toEqual(said)
    expect(await written()).toEqual(['keep this'])
  }
  await open(runId)
  const at=()=>w.manager!.chatRecoveries()[0]?.owner.runId ?? (w['storage'].get('taskchute-plus.ai-chat-recovery.v1.before') as {owner:{runId:string}}[]|undefined)?.[0]?.owner.runId
  for(const text of said){
    expect(x.wire.map(r=>r.text)).toEqual(said.slice(0,said.indexOf(text)))
    if(all(el(),'button').some(b=>b.textContent==='Resume conversation')){await click('Resume conversation');await open(at())}
    expect(held().map(([word])=>word)).toEqual(said.slice(said.indexOf(text)))
    await choose(text)
    if(w.confirm)await click('Send',w.confirm)
    await wait()
    await x.finish()
    const next=at()
    if(next)await open(next)
  }
  await again()
  expect(x.wire.map(r=>r.text)).toEqual(said)
  // Its AI has nothing of the number of a chat that nothing was ever said in: all of it goes to one new chat.
  expect(x.wire.map(r=>r.session)).toEqual(said.map(()=>mode==='absent'?'right2':'right1'))
  expect(w.manager!.chatRecoveries()).toEqual([])
  if(mode==='new writing')expect(await written()).toEqual(['keep this'])
})

test.each(['closed','reloaded'])('select the original row after %s',async mode=>{
  const x=await setup()
  const id=await x.start('C')
  await x.part()
  await say('before')
  await box('half')
  await close(id)
  if(mode==='reloaded')await again()
  x.ready()
  const m=w.manager!
  const copy=m.chatRecovery(id)!
  expect(copy.rows.map(r=>r.text)).toEqual(['first','before'])
  expect(held()).toEqual([])
  expect(await open(id)).toBe(1)
  const sent=()=>x.wire.map(r=>[r.session,r.text,r.image])
  const previous=[['right1','first',false]]
  expect(sent()).toEqual(previous)
  expect(held()).toEqual([['first','Delivery unconfirmed'],['before','Not sent']])
  await click('Resume conversation')
  expect(sent()).toEqual(previous)
  expect(await open(id)).toBe(1)
  const chosen='before'
  await choose(chosen)
  expect(sent()).toEqual([...previous,['right1',chosen,false]])
  await x.finish()
  expect(x.inbox).toEqual([chosen])
  expect(m.chatRecovery(id)?.rows).toEqual(copy.rows.filter(r=>r.text!==chosen))
  expect(m.chatRecovery(id)?.draft).toBe(copy.draft)
  expect(x.shared.list()).toEqual([])
  expect(x.outputs).toEqual([])
})

const key = 'taskchute-plus.ai-chat-recovery.v1'
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZPxAAAAAASUVORK5CYII='
async function attach() {
  const input = pane().find<HTMLInputElement>('.ai-chat__file-input')!
  const bytes = Uint8Array.from(atob(pixel), c => c.charCodeAt(0))
  const file = new File([bytes], 'pixel.png', { type: 'image/png' })
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer })
  Object.defineProperty(input, 'files', { value: [file] })
  input.dispatchEvent(new Event('change'))
  await wait()
  expect(pane().find('.ai-chat__attachments img')?.getAttribute('src')).toContain(pixel)
}

/** The copy as a version wrote it that kept only the words of a draft, and that something had been attached. */
function writtenBefore(id: string): void {
  const { rows: [written, ...others], ...rest } = w.manager!.chatRecovery(id)!
  expect(others).toEqual([])
  expect(written).toMatchObject({ text: 'half', hasImage: true })
  w['storage'].set(key, [{ ...rest, rows: [], draft: written.text, draftHadAttachments: true }])
}

test.each(['plain', 'image', 'unmarked', 'other rows', 'changed', 'stale'])('draft after close and reload: %s', async mode => {
  const x = await setup()
  const queued = mode === 'other rows'
  const id = await x.start(queued ? 'C' : 'D')
  if (queued) {
    await x.part()
    await attach()
    await say('before')
  } else await x.finish()
  const attached = !queued && mode !== 'plain'
  if (attached) await attach()
  await box('half')
  await close(id)
  if (attached) writtenBefore(id)
  const saved = w.manager!.chatRecovery(id)!
  expect(saved.draft).toBe('half')
  expect(saved.rows.map(r => r.text)).toEqual(queued ? ['first', 'before'] : [])
  expect(JSON.stringify([...w['storage']])).not.toMatch(/pixel\.png|iVBORw0KGgo/)
  if (mode === 'unmarked') {
    const legacy = { ...saved }
    delete legacy.draftHadAttachments
    w['storage'].set(key, [legacy])
  }
  await again()
  const m = w.manager!
  expect(await open(id)).toBe(1)
  expect(pane().input?.value).toBe('half')
  expect(pane().input?.readOnly).toBe(true)
  await click('Resume conversation')
  expect(pane().input?.readOnly).toBe(true)
  expect(await open(id)).toBe(1)
  expect(pane().input?.readOnly).toBe(false)
  expect(pane().input?.value).toBe('half')
  expect(m.chatRecovery(id)?.draftHadAttachments).toBe(mode === 'unmarked' ? undefined : attached)
  expect(pane().find('.ai-chat__attachments img')).toBeFalsy()
  await box('')
  expect(m.chatRecovery(id)?.draft).toBe('half')
  await box('half edited')
  const edited = m.chatRecovery(id)!
  expect(edited.draft).toBe('half edited')
  expect(edited.rows).toEqual(saved.rows)
  expect(edited.revision).toBe(saved.revision + 1)
  expect(x.wire.map(r => r.text)).toEqual(['first'])
  const send = () => click('Send draft')
  await send()
  if (attached) {
    expect(w.confirm?.textContent).toContain('attachments')
    expect(w.confirm?.textContent).toContain('half edited')
    expect(x.wire).toHaveLength(1)
    if (mode === 'stale' || mode === 'changed') {
      const old = pane().input!
      if (mode === 'stale') {
        await open(id)
        old.value = 'expired'
        old.dispatchEvent(new Event('input'))
      } else await box('different')
      await click('Send text only', w.confirm)
      expect(x.wire).toHaveLength(1)
      expect(m.chatRecovery(id)?.draft).toBe(mode === 'stale' ? 'half edited' : 'different')
      return
    }
    await click('Cancel', w.confirm)
    expect(m.chatRecovery(id)).toEqual(edited)
    expect(x.wire).toHaveLength(1)
    expect(await open(id)).toBe(1)
    await send()
    await click('Send text only', w.confirm)
  } else expect(w.confirm).toBeFalsy()
  expect(x.wire.map(r => [r.session, r.text, r.image])).toEqual([['right1', 'first', false], ['right1', 'half edited', false]])
  await x.finish()
  expect(x.inbox.filter(t => t === 'half edited')).toHaveLength(1)
  await again()
  expect(w.manager!.chatRecovery(id)?.draft).toBeUndefined()
  expect(w.manager!.chatRecovery(id)?.rows ?? []).toEqual(saved.rows)
  expect(JSON.stringify([x.shared.list(), x.outputs])).not.toContain('half')
})

test.each(['reread', 'conflict', 'failed reservation', 'other draft', 'other input', 'other image'])('draft protection: %s', async mode => {
  const x = await setup()
  const id = await x.start('D')
  await x.finish()
  await attach()
  await box('half')
  await close(id)
  writtenBefore(id)
  const other = 'taskchute-plus.ai-chat-drafts.v1'
  const before = { 'claude:right1': 'separate' }
  if (mode === 'other draft') w['storage'].set(other, before)
  await again()
  await open(id)
  await click('Resume conversation')
  const manager = w.manager!
  if (mode === 'other input' || mode === 'other image') {
    const current = pane()
    const record = manager.liveRunOf(id)!
    w.openPane()
    pane().view.openRun(record.id)
    await wait()
    if (mode === 'other input') await box('separate')
    else await attach()
    single(rows(current.el, id)).click()
    await wait()
    expect(current.input?.readOnly).toBe(true)
    expect(manager.chatRecovery(id)?.draft).toBe('half')
    if (mode === 'other input') expect(pane().input?.value).toBe('separate')
    else expect(pane().find('.ai-chat__attachments img')).toBeTruthy()
    expect(x.wire).toHaveLength(1)
    return
  }
  await open(id)
  if (mode === 'other draft') {
    expect(w['storage'].get(other)).toEqual(before)
    expect(manager.chatRecovery(id)?.draft).toBe('half')
    expect(pane().input?.readOnly).toBe(true)
    return
  }
  await box('updated')
  const saved = manager.chatRecovery(id)!
  expect(saved.draft).toBe('updated')
  if (mode === 'reread') {
    await again()
    await open(id)
    expect(w.manager!.chatRecovery(id)).toEqual(saved)
    expect(pane().input?.value).toBe('updated')
  } else {
    await click('Send draft')
    const newer = { ...saved, draft: 'different', revision: saved.revision + 1 }
    const store = manager['deps'].sessionState!
    if (mode === 'conflict') expect(store.writeClosed?.(newer)).toBe('saved')
    else jest.spyOn(store, 'writeClosed').mockReturnValueOnce('unavailable')
    await click('Send text only', w.confirm)
    expect(manager.chatRecovery(id)).toEqual(mode === 'conflict' ? newer : saved)
    expect(pane().input?.value).toBe('updated')
  }
  expect(x.wire.map(r => r.text)).toEqual(['first'])
})

test('a recovery after restart is interrupted in the list and nothing is sent', async () => {
  const x = await setup()
  const id = await x.start('B')
  await say('before')
  await stop()
  await say('after')
  await again()
  const row = single(rows(el(), id))
  expect(row.querySelector('button')).toBeNull()
  expect(row.querySelector('.ai-chat__state.is-interrupted')).not.toBeNull()
  expect(row.getAttribute('aria-label')).toContain('Interrupted')
  expect(w.manager!.chatRecoveries()[0].rows.map(item => item.text)).toEqual(['first', 'before', 'after'])
  expect(x.wire).toEqual([])
})

function recoveryMarks(id: string) {
  const row = single(rows(el(), id))
  const kind = row.closest<HTMLElement>('[data-section]')!.dataset.section
  const button = el().querySelector(`[data-kind="${kind}"]`)!
  return {
    dot: !!row.querySelector('.ai-chat__state.is-interrupted'),
    mark: button.querySelector('.ai-chat__kind-mark')?.textContent,
    label: button.getAttribute('aria-label'),
    title: button.getAttribute('title'),
  }
}

const interrupted = { dot: true, mark: '!', label: 'Sessions · Interrupted: 1', title: 'Sessions · Interrupted: 1' }
const quiet = { dot: false, mark: '', label: 'Sessions', title: 'Sessions' }

test.each(['draft only', 'delivery unconfirmed', 'waiting'])('recovery marks after close and restart: %s', async scenario => {
  const x = await setup()
  const id = await x.start(scenario === 'waiting' ? 'B' : 'C')
  if (scenario === 'draft only') {
    await x.finish()
    await box('half')
  } else if (scenario === 'delivery unconfirmed') await x.part()
  else await stop()
  await close(id)
  const sent = x.wire.length
  const calls = x.methods.length
  await again()
  const copy = w.manager!.chatRecovery(id)!
  if (scenario === 'draft only') expect(copy).toMatchObject({ draft: 'half', rows: [] })
  else if (scenario === 'delivery unconfirmed') expect(copy.rows.map(r => r.evidence)).toEqual(['unknown'])
  else expect(copy.rows.map(r => r.text)).toEqual(['first'])
  expect(x.wire).toHaveLength(sent)
  expect(x.methods.slice(calls)).toEqual([])
  expect(recoveryMarks(id)).toEqual(scenario === 'draft only' ? quiet : interrupted)
})

test.each([
  ['finished', false],
  ['cut off', false],
  ['finished', true],
  ['cut off', true],
] as const)('an open chat restored after restart: %s, draft copy: %s', async (result, draft) => {
  const x = await setup()
  const id = await x.start('C')
  await x.part()
  if (result === 'finished') await x.finish()
  const calls = x.methods.length
  await again()
  const run = w.manager!.getRun(id)!
  expect(run.status).toBe('interrupted')
  if (draft) {
    w['storage'].set(key, [{
      owner: { runId: id, tabId: id, host: run.host, surface: 'right', sessionId: run.sessionId },
      revision: 1, draft: 'half', rows: [],
    }])
    pane().view.showList()
    await wait()
    expect(single(rows(el(), id)).textContent).toContain('Draft')
  }
  expect(x.methods.slice(calls)).toEqual([])
  expect(x.wire).toHaveLength(1)
  expect(recoveryMarks(id)).toEqual(result === 'finished' ? quiet : interrupted)
})

test.each(['working', 'waiting'])('Continue takes priority over the saved copy while %s', async state => {
  const x = await setup()
  const id = await x.start('C')
  await x.part()
  await say('before')
  await close(id)
  await again()
  expect(await open(id)).toBe(1)
  expect(x.wire.map(r => r.text)).toEqual(['first'])
  await click('Continue')
  expect(x.wire.map(r => r.text)).toEqual(['first', 'Continue'])
  const sent = x.wire[1]
  if (state === 'waiting') {
    sent.input({ id: 500, method: 'session/request_permission', params: {
      sessionId: sent.session, toolCall: { toolCallId: 'edit', title: 'Edit notes' },
      options: [{ optionId: 'allow', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }],
    } })
    await wait()
  }
  const live = w.manager!.liveRunOf(id, sent.session)!
  const chat = w.manager!.getConversation(live.id)!
  expect(chat.phase.kind).toBe('working')
  expect(chat.needsUser).toBe(state === 'waiting')
  expect(w.manager!.chatRecovery(id)?.rows.map(r => r.text)).toEqual(['first', 'before'])
  const label = state === 'waiting' ? 'Sessions · Needs you: 1' : 'Sessions · Working: 1'
  expect(recoveryMarks(id)).toEqual({ dot: false, mark: state === 'waiting' ? '?' : '…', label, title: label })
  const row = single(rows(el(), id))
  expect(row.querySelector(state === 'waiting' ? '.ai-chat__waiting-tag' : '.ai-chat__state.is-working')).not.toBeNull()
  if (state === 'working') {
    await x.finish()
    expect(recoveryMarks(id)).toEqual(interrupted)
    expect(x.wire.map(r => r.text)).toEqual(['first', 'Continue'])
  }
})

test.each(['draft only', 'waiting', 'unconfirmed'])('a failed write only marks a message left to send: %s', async scenario => {
  const x = await setup()
  const id = await x.start(scenario === 'waiting' ? 'B' : 'C')
  if (scenario === 'draft only') {
    await x.finish()
    await box('half')
  } else if (scenario === 'unconfirmed') {
    await x.finish()
    await say('personal')
    await x.part()
  } else await say('before')
  const store = w.manager!['deps'].sessionState!
  const write = jest.spyOn(store, 'writeClosed').mockReturnValue('unsaved')
  const sent = x.wire.length
  await close(id)
  expect(write).toHaveBeenCalled()
  expect(x.wire).toHaveLength(sent)
  const row = single(rows(el(), 'unsaved:' + id))
  expect(row.textContent).toContain('Not saved')
  expect(recoveryMarks('unsaved:' + id)).toEqual(scenario === 'draft only' ? quiet : interrupted)
})

test('a window reload keeps the unconfirmed and unsent rows separate from the draft', async () => {
  const x = await setup()
  const id = await x.start('C')
  await x.part()
  await say('Not yet sent')
  await box('Half written')
  await close(id)
  await again()
  const copy = single(w.manager!.chatRecoveries())
  expect(copy.draft).toBe('Half written')
  expect(await open(copy.owner.runId)).toBe(1)
  expect(held()).toEqual([['first', 'Delivery unconfirmed'], ['Not yet sent', 'Not sent']])
  expect(x.wire.map(row => row.text)).toEqual(['first'])
})

test('Continue after reloading an interrupted turn sends only Continue to the original session', async () => {
  const x = await setup()
  await x.start('C')
  await x.part()
  await again()
  x.ready()
  expect(x.wire.map(row => row.text)).toEqual(['first'])
  await click('Continue')
  expect(x.wire.map(row => [row.session, row.text])).toEqual([['right1', 'first'], ['right1', 'Continue']])
})
