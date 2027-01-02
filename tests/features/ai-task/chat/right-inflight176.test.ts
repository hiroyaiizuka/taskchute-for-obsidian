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
            if(method==='session/resume'){correct &&= params.sessionId==='right2' && params.cwd==='/vault';reply(IN_AUTO)}
            if(method==='session/prompt'||method==='_session/steering'){
              const text=params.prompt[0].text
              wire.push({peer,id,session:params.sessionId,text,method,image:params.prompt.some((b:{type:string})=>b.type==='image'),input})
              correct &&= params.sessionId==='right2' && peer>=2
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
    finish:(index=0)=>{
      const req=wire[index]
      if(req && received.length>index){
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
const original='seed172', queued='next172', draft='draft172'

async function reserve(blockIssue: boolean) {
  const peer = await setup(blockIssue)
  expect(ACTIONS.new(w,pane()) !== null).toBe(true)
  await wait()
  await say(original)
  const id = pane().shown
  await say(queued)
  await box(draft)
  await close(id)
  expect(single(initial()).revision).toBe(1)
  await again()
  expect(await open(id)).toBe(1)
  const second = button(queued)!
  expect(second).toBeTruthy()
  await choose(original)
  const consent = single(all(w.confirm!,'button').filter(b=>b.textContent==='Send'))
  consent.click()
  await w.pass(50)
  return {peer,id,second,consent}
}

test.each(['close','continue'])('first reservation across redraw: %s', async action => {
  const {peer,id,second,consent} = await reserve(true)
  const prior = single(initial())
  expect(prior.revision===2 && prior.draft===draft && !prior.targetRun).toBe(true)
  const disabled = second.disabled
  const uncertain = read(el()).some(r=>r.text===original && r.label==='Delivery unconfirmed')
  await wait()
  const closable = pane().tabs.some(tab=>tab.id===id && tab.close)
  const other = !!button(queued)
  process.stdout.write('REDRAW '+JSON.stringify({action,disabled,uncertain,closable,other})+'\n')
  expect({disabled,uncertain,closable,other}).toEqual({disabled:true,uncertain:true,closable:true,other:false})
  second.click()
  consent.click()
  await wait()
  expect(!!w.confirm || peer.wire.length>0).toBe(false)
  if (action==='close') await close(id)
  peer.release()
  await wait()
  peer.release()
  await wait()
  expect(peer.methods.filter(m=>m.endsWith(':session/new')).length).toBe(2)
  if (action==='close') {
    expect(pane().tabs.some(tab=>tab.id===id)).toBe(false)
    await again()
    expect(await open(id)).toBe(1)
    const [chosen,later]=prior.rows
    expect(single(initial())).toEqual({...prior,revision:3,rows:[{...chosen,evidence:'notDelivered',intent:'cancelled'},later]})
    expect(!!button(original) && !!button(queued)).toBe(true)
    expect(pane().input?.value===draft && read(el()).length===2).toBe(true)
    expect(peer.wire.length+peer.received.length).toBe(0)
  } else {
    expect(peer.wire.length===1 && peer.received.length===1 && peer.received[0]===original && peer.correct()).toBe(true)
    expect(single(initial()).revision).toBe(3)
    peer.finish()
    await wait()
    const copy=single(stored())
    expect(!initial().length && 'owner' in copy && copy.draft===draft && single(copy.rows).text===queued).toBe(true)
  }
})

test.each(['other','duplicate','switch','write','cleanup','read'])('first target stopped after handoff: %s', async action => {
  const {peer,id,consent} = await reserve(false)
  await wait()
  const link = single(initial())
  const target = link.targetRun!
  expect(link.revision===3 && !!target && peer.wire.length===1 && !peer.received.length).toBe(true)
  expect(await open(target)).toBe(1)
  const active = w.manager!.getConversation(target)!
  const attempt = single(active.deliveries)
  expect(attempt.handed && attempt.attempt===2 && attempt.id===link.rows[0].id).toBe(true)
  const disk = w['storage']
  const write = disk.set.bind(disk)
  let failed = 0
  const fault = jest.spyOn(disk,'set').mockImplementation((key,value)=>{
    if ((action==='write' && key==='taskchute-plus.ai-chat-recovery.v1') ||
        (action==='cleanup' && key==='taskchute-plus.ai-chat-recovery.v1.before')) {
      failed++
      throw Error('No space')
    }
    return write(key,value)
  })
  const get = disk.get.bind(disk)
  let inserted = false
  const readFault = jest.spyOn(disk,'get').mockImplementation(key=>{
    const result = get(key)
    if (action==='read' && key==='taskchute-plus.ai-chat-recovery.v1' && Array.isArray(result) &&
        result.some(r=>r.owner?.runId===target)) {
      inserted = true
      failed++
      throw Error('Cannot read')
    }
    return result
  })
  await close(target)
  readFault.mockRestore()
  fault.mockRestore()
  if (action==='read') expect(inserted).toBe(true)
  const snapshot = () => w.manager!.chatRecovery(target)
  const saved = snapshot()
  const held = pane().tabs.some(t=>t.id===target)
  const unsaved = el().textContent?.includes('Not saved')
  const match = saved?.revision===1 && saved.owner.runId===target && saved.owner.sessionId===peer.wire[0].session &&
    saved.draft===draft && JSON.stringify(saved.rows)===JSON.stringify([{...link.rows[0],intent:'closed'},link.rows[1]])
  process.stdout.write('STOP '+JSON.stringify({action,held,unsaved,failed,match:!!match,ended:active.phase.kind==='ended',
    original:initial().length,closed:stored().length,listed:rows(el(),target).length,received:peer.received.length})+'\n')
  expect(active.phase.kind==='ended' && !peer.received.length).toBe(true)
  if (action==='write' || action==='cleanup' || action==='read') {
    expect(failed>0 && match).toBe(true)
    // It is said not to be saved, unless the copy was read again after it was written.
    expect([held,unsaved]).toEqual(action==='cleanup' ? [false,false] : [true,true])
    if (action==='write') expect(JSON.stringify(single(initial()))===JSON.stringify(link)).toBe(true)
    else expect(stored().length).toBe(1)
    expect(!button(original) && !button(queued)).toBe(true)
    consent.click()
    await wait()
    expect(peer.wire.length).toBe(1)
    return
  }
  expect({held,unsaved,match,failed}).toEqual({held:false,unsaved:false,match:true,failed:0})
  expect(initial().length).toBe(0)
  peer.release()
  await wait()
  expect(peer.received.length===1 && peer.received[0]===original && !peer.answered.length).toBe(true)
  await again()
  if (pane().shown !== 'list') {
    expect(ACTIONS.list(w,pane())!==null).toBe(true)
    await wait()
  }
  expect(pane().shown==='list' && !rows(el(),id).length).toBe(true)
  expect(await open(target)).toBe(1)
  const messages = read(el())
  expect(messages.length===2 && messages[0].label==='Delivery unconfirmed' && messages[1].label==='Not sent' &&
    messages[0].text===original && messages[1].text===queued && pane().input?.value===draft).toBe(true)
  await click('Resume conversation')
  expect(await open(target)).toBe(1)
  expect(peer.wire.length).toBe(1)
  await choose(original,'Resend')
  expect(/duplicate/i.test(w.confirm?.textContent??'')).toBe(true)
  const stale = single(all(w.confirm!,'button').filter(b=>b.textContent==='Resend'))
  if (action==='switch') {
    expect(ACTIONS.new(w,pane())!==null).toBe(true)
    await wait()
    stale.click()
    consent.click()
    await wait()
    expect(peer.wire.length===1 && JSON.stringify(snapshot())===JSON.stringify(saved) && !read(el()).length).toBe(true)
    return
  }
  await click('Cancel',w.confirm)
  stale.click()
  consent.click()
  await wait()
  expect(peer.wire.length===1 && JSON.stringify(snapshot())===JSON.stringify(saved)).toBe(true)
  const duplicate = action==='duplicate'
  const chosen = duplicate ? original : queued
  if (duplicate) {
    await choose(original,'Resend')
    expect(/duplicate/i.test(w.confirm?.textContent??'')).toBe(true)
    await click('Resend',w.confirm)
  } else {
    const send = button(queued)!
    send.click()
    send.click()
    await wait()
    expect(!!w.confirm).toBe(false)
  }
  const pending = snapshot()
  const selected = saved!.rows[duplicate ? 0 : 1]
  expect(pending?.revision===saved!.revision+1 && pending.rows.some(r=>r.id===selected.id &&
    r.attempt===selected.attempt+1 && r.intent==='unverified') && pending.draft===draft).toBe(true)
  expect(peer.wire.length===2 && peer.wire[1].text===chosen && peer.correct() && !peer.wire[1].image).toBe(true)
  peer.finish(0)
  await wait()
  expect(JSON.stringify(snapshot())===JSON.stringify(pending)).toBe(true)
  peer.release()
  await wait()
  expect(peer.received.length===2 && peer.received[1]===chosen).toBe(true)
  peer.finish(1)
  await wait()
  await again()
  const latest = snapshot()
  const kept = latest?.draft===draft && JSON.stringify(latest.rows)===JSON.stringify([saved!.rows[duplicate?1:0]])
  process.stdout.write('RESUME '+JSON.stringify({action,kept,wire:peer.wire.length,received:peer.received.length,
    correct:peer.correct(),answered:peer.answered.length,shared:peer.shared.list().length,outputs:peer.outputs.length})+'\n')
  expect(kept && peer.wire.length===2 && peer.answered.length===2).toBe(true)
  expect(peer.shared.list().length+peer.outputs.length).toBe(0)
})
