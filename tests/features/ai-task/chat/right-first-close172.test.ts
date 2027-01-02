import { selectRunKind } from '../chatTabs/selectChatKind'
import {ChatLearner} from '@/features/ai-task/chat/ChatLearner'
import {ChatRecorder} from '@/features/ai-task/chat/chatRecorder'
import {SharedChatStore} from '@/features/ai-task/chat/SharedChatStore'
import {BotVault} from '@tests/features/bot/botVault'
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
  selectRunKind(el, id)
  return all(el, '[data-run]').filter(n => n.dataset.run === id).flatMap(n => all(n, '.ai-chat__row-self'))
}
function single<T>(items: readonly T[]): T {
  expect(items.length).toBe(1)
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

const click=async (label:string,root=el())=>{press(root,label);await wait()}
const hold=(text:string)=>single(all(el(),'.ai-chat__queued').filter(r=>r.querySelector('.ai-chat__queued-text')?.textContent===text))
const choose=async (text:string,label='Send now')=>click(label,hold(text))
const stop=async()=>{const b=pane().find('.ai-chat__send')!;expect(b.getAttribute('aria-label')).toBe('Stop');b.click();await wait()}
const again=async()=>{w.reload();await wait()}
const open=async(id:string)=>{const a=rows(el(),id);if(a.length===1){a[0].click();await wait()}return a.length}
const close=async(id:string)=>{single(pane().tabs.filter(t=>t.id===id)).close!.click();await wait();if(w.confirm)await click('Stop and close',w.confirm)}
async function setup(blockIssue:boolean){
  const wire:{peer:number;id:number;session:string;text:string;method:string;image:boolean;input:(v:object)=>void}[]=[]
  const received:string[]=[], answered:string[]=[]
  const pending:(()=>void)[]=[]
  const accepted:(()=>void)[]=[]
  let correct=true
  const methods:string[]=[]
  let count=0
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
              correct &&= params.cwd==='/vault'
              const issue=()=>{
                w.sessions.set(sid,{host:'claude',id:sid,said:[],at:Date.now()})
                reply({sessionId:sid,configOptions:[{id:'mode',name:'Mode',category:'mode',type:'select',currentValue:'auto',options:[{value:'auto',name:'Auto'}]}]})
              }
              if(peer===1 || blockIssue)pending.push(issue)
              else issue()
            }
            if(method==='session/resume'){reply({})}
            if(method==='session/prompt'||method==='_session/steering'){
              const text=params.prompt[0].text
              wire.push({peer,id,session:params.sessionId,text,method,image:params.prompt.some((b:{type:string})=>b.type==='image'),input})
              correct &&= params.sessionId==='right'+peer && peer===2
              accepted.push(()=>{
                received.push(text)
                w.sessions.get(params.sessionId)?.said.push({by:'user',text})
              })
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

  return {
    wire,methods,received,answered,shared,outputs,
    correct:()=>correct,
    release:()=>{pending.splice(0).forEach(f=>f());accepted.splice(0).forEach(f=>f())},
    finish:()=>{
      const req=wire[0]
      if(req && received.length===1){
        answered.push(req.text)
        req.input({id:req.id,result:{stopReason:'end_turn'}})
      }
    },
  }
}

const initial=()=>w.manager!['deps'].sessionState!.readBeforeFirst!()!
const stored=()=>w.manager!['deps'].sessionState!.readClosed!()!
const button=(text:string)=>all(el(),'.ai-chat__queued').find(r=>r.querySelector('.ai-chat__queued-text')?.textContent===text)
  ?.querySelector<HTMLButtonElement>('button:enabled')
const original='seed172', queued='next172', added='added172', draft='draft172'

test.each(['stop','reserved','handed','immediate'])('first delivery boundary: %s',async stage=>{
  const peer=await setup(stage==='reserved'||stage==='immediate')
  expect(ACTIONS.new(w,pane())!==null).toBe(true)
  await wait()
  await say(original)
  const id=pane().shown
  const chat=w.manager!.getConversation(id)!
  expect(chat.sessionId===undefined && peer.methods.at(-1)==='1:session/new').toBe(true)
  await say(queued)
  if(stage==='stop'){
    await stop()
    await say(added)
  }
  await box(draft)
  const trace=(step:string)=>{
    const copy=initial().find(e=>e.owner.runId===id)
    const held=read(el())
    process.stdout.write('OBS '+JSON.stringify({
      stage,step,rev:copy?.revision??0,saved:copy?.rows.length??0,closed:stored().length,
      savedDraft:copy?.draft===draft,linked:!!copy?.targetRun,
      selected:copy?.rows.filter(r=>r.attempt===2 && r.intent==='unverified').length??0,
      sourceTab:pane().tabs.some(t=>t.id===id),sourceRow:rows(el(),id).length,
      targetTab:pane().tabs.some(t=>t.id===copy?.targetRun),
      targetRow:copy?.targetRun?rows(el(),copy.targetRun).length:0,
      draft:pane().input?.value===draft,waiting:held.length,uncertain:held.filter(r=>r.label==='Delivery unconfirmed').length,
      usable:all(el(),'.ai-chat__queued button:enabled').length,warning:!!w.confirm,
      unsaved:el().textContent?.includes('Not saved'),sent:peer.wire.length,received:peer.received.length,
      answered:peer.answered.length,correct:peer.correct(),shared:peer.shared.list().length,outputs:peer.outputs.length,
    })+'\n')
  }
  trace('initial')
  expect(peer.wire.length).toBe(0)
  if(stage==='stop'){
    await again()
    trace('reload')
    const count=await open(id)
    trace('selection')
    expect(peer.wire.length).toBe(0)
    expect(count).toBe(1)
    expect(read(el()).some(r=>r.text===added && r.label==='Not sent')).toBe(true)
    expect(pane().input?.value===draft).toBe(true)
    await choose(added)
    if(w.confirm)await click('Send',w.confirm)
    peer.release()
    await wait()
    peer.release()
    peer.finish()
    await wait()
    trace('result')
    expect(peer.received.length===1 && peer.received[0]===added && peer.answered.length===1 && peer.correct()).toBe(true)
    return
  }
  await close(id)
  trace('closed')
  const frozen=single(initial())
  expect(frozen.revision===1 && frozen.draft===draft && frozen.rows.length===2).toBe(true)
  await again()
  expect(await open(id)).toBe(1)
  trace('open')
  expect(pane().input?.value===draft).toBe(true)
  await choose(original)
  expect(w.confirm?.textContent?.includes(original)).toBe(true)
  expect(peer.wire.length).toBe(0)
  // Press × after confirmation and before the 300 ms list redraw.
  if(stage==='immediate'){
    press(w.confirm!,'Send')
    await w.pass(50)
  }else await click('Send',w.confirm)
  trace('confirmed')
  const snapshot=single(initial())
  const reserved=stage==='reserved'||stage==='immediate'
  expect(snapshot.revision).toBe(reserved?2:3)
  expect(snapshot.rows.some(r=>r.id===frozen.rows[0].id && r.attempt===2 && r.intent==='unverified')).toBe(true)
  expect(snapshot.draft===draft && snapshot.rows[1].id===frozen.rows[1].id).toBe(true)
  expect(peer.wire.length).toBe(reserved?0:1)
  expect(peer.received.length).toBe(0)

  // Only press an actual close control. The blank target may not have a row yet.
  const target=snapshot.targetRun
  if(target && !pane().tabs.some(t=>t.id===target))await open(target)
  const closable=target && pane().tabs.some(t=>t.id===target && t.close)?target:id
  trace('beforeClose')
  const canClose=pane().tabs.some(t=>t.id===closable && t.close)
  if(canClose)await close(closable)
  if(stage==='immediate')process.stdout.write('CONTROL '+JSON.stringify({
    canClose,closed:!pane().tabs.some(t=>t.id===closable),started:peer.methods.includes('2:session/new'),
  })+'\n')
  trace('secondClose')
  expect(peer.received.length).toBe(0)
  peer.release()
  await wait()
  trace('lateRead')
  peer.finish()
  await wait()
  trace('lateReply')
  await again()
  trace('reread')
  // Handed over already: the chat it went to keeps it. Not yet: closing takes the choice back.
  const count=await open(target??id)
  trace('reselect')
  const originalButton=button(original)
  const otherButton=button(queued)
  if(otherButton){otherButton.click();await wait()}
  trace('requestOther')
  const offered=!!w.confirm
  if(stage==='immediate')process.stdout.write('CHECK '+JSON.stringify({
    count,offered,otherEnabled:!!otherButton,originalEnabled:!!originalButton,
    same:JSON.stringify(initial())===JSON.stringify([snapshot]),
    order:read(el()).map(r=>r.text).join() === [original,queued].join(),
  })+'\n')
  if(w.confirm)await click('Cancel',w.confirm)
  expect(peer.wire.length).toBe(reserved?0:1)
  expect(peer.correct()).toBe(true)
  expect(peer.received.every(t=>t===original)).toBe(true)
  expect(peer.received.length).toBe(reserved?0:1)
  expect(peer.answered.length).toBe(peer.received.length)
  expect(peer.shared.list().length+peer.outputs.length).toBe(0)
  expect(canClose).toBe(true)
  expect(count).toBe(1)
  expect(pane().input?.value===draft).toBe(true)
  if(reserved){
    const [chosen,other]=snapshot.rows
    expect(initial()).toEqual([{...snapshot,revision:3,rows:[{...chosen,evidence:'notDelivered',intent:'cancelled'},other]}])
    expect(!!originalButton && !!otherButton && offered).toBe(true)
  }else{
    expect(initial()).toEqual([])
    const kept=single(stored())
    if(!('owner' in kept))throw Error('No copy of the chat it went to')
    expect(kept.owner.runId).toBe(target)
    expect(kept.rows.map(r=>[r.text,r.evidence])).toEqual([[original,'unknown'],[queued,'notDelivered']])
    expect(read(el())).toEqual([{label:'Delivery unconfirmed',text:original},{label:'Not sent',text:queued}])
    // Before the person has the chat go on, it can be removed, and nothing can be sent.
    expect(originalButton?.getAttribute('aria-label')).toBe('Remove')
    expect(!otherButton && !offered).toBe(true)
  }
})

test('an unsent first message awaiting recovery is marked interrupted without resending', async () => {
  const peer = await setup(false)
  ACTIONS.new(w, pane())
  await wait()
  await say(original)
  const id = pane().shown
  await close(id)
  await again()
  const row = single(rows(el(), id))
  expect(row.querySelector('button')).toBeNull()
  expect(row.querySelector('.ai-chat__state.is-interrupted')).not.toBeNull()
  expect(peer.wire).toEqual([])
  expect(single(initial()).rows.map(item => item.text)).toEqual([original])
})

test('a pending first message contributes one interruption to its kind after restart', async () => {
  const peer = await setup(false)
  ACTIONS.new(w, pane())
  await wait()
  await say(original)
  const id = pane().shown
  await say(queued)
  await close(id)
  const calls = peer.methods.length
  await again()
  expect(single(initial()).rows.map(item => item.text)).toEqual([original, queued])
  expect(peer.methods.slice(calls)).toEqual([])
  expect(peer.wire).toEqual([])
  const row = single(rows(el(), id))
  const kind = el().querySelector('[data-kind="sessions"]')!
  expect(row.querySelector('.ai-chat__state.is-interrupted')).not.toBeNull()
  expect(kind.querySelector('.ai-chat__kind-mark')?.textContent).toBe('!')
  expect(kind.getAttribute('aria-label')).toBe('Sessions · Interrupted: 1')
  expect(kind.getAttribute('title')).toBe('Sessions · Interrupted: 1')
})
