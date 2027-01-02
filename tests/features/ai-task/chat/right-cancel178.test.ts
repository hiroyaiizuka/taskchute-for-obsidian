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
            if(method==='session/resume'){correct &&= params.sessionId==='right2' && params.cwd==='/vault';reply({})}
            if(method==='session/prompt'||method==='_session/steering'){
              const text=params.prompt[0].text
              wire.push({peer,id,session:params.sessionId,text,method,image:params.prompt.some((b:{type:string})=>b.type==='image'),input})
              correct &&= params.sessionId==='right'+peer && peer>=2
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
  const first = single(initial())
  expect(first.revision).toBe(1)
  await again()
  expect(await open(id)).toBe(1)
  const second = button(queued)!
  expect(second).toBeTruthy()
  await choose(original)
  const consent = single(all(w.confirm!,'button').filter(b=>b.textContent==='Send'))
  consent.click()
  await w.pass(50)
  return {peer,id,second,consent,first}
}

const key = 'taskchute-plus.ai-chat-recovery.v1.before'
const same = (left:unknown,right:unknown) => JSON.stringify(left)===JSON.stringify(right)
const cross = (id:string) => single(pane().tabs.filter(tab=>tab.id===id)).close!
const held = (id:string) => pane().tabs.some(tab=>tab.id===id)
const status = (stage:string, fields:Record<string,unknown>) => process.stdout.write('CHECK '+JSON.stringify({stage,...fields})+'\n')

test.each(['immediate','at500','redraw','write','read','again'])('explicit first close: %s', async stage => {
  const {peer,id,second,consent,first} = await reserve(true)
  if (stage==='at500') await w.pass(450)
  else if (stage!=='immediate') await wait()
  const prior = single(initial())
  const [a,b] = first.rows
  expect(prior.revision===2 && !prior.targetRun && prior.rows[0].attempt===2 &&
    prior.rows[0].intent==='unverified' && prior.rows[0].id===a.id && same(prior.rows[1],b)).toBe(true)
  expect(!peer.wire.length && peer.methods.includes('2:session/new') && second.disabled).toBe(true)
  const disk=w['storage']
  let writes=0, failures=0
  const get=disk.get.bind(disk), set=disk.set.bind(disk)
  const put=jest.spyOn(disk,'set').mockImplementation((k,value)=>{
    if(k===key){
      writes++
      if(stage==='write' && !failures){
        failures++
        cross(id).click()
        throw Error('No space')
      }
    }
    return set(k,value)
  })
  const load=jest.spyOn(disk,'get').mockImplementation(k=>{
    if(k===key && stage==='read' && writes && !failures){failures++;throw Error('Unreadable')}
    return get(k)
  })
  const x=cross(id)
  x.click()
  const retry = stage==='write'||stage==='read'
  if(retry) {
    expect(held(id)).toBe(true)
    peer.release()
    await wait()
    const retained=held(id) && read(el()).length===2 && pane().input?.value===draft &&
      !button(queued) && !button(original) && el().textContent?.includes('Not saved')
    expect(retained && failures===1 && writes===(stage==='write'?2:1) && !peer.wire.length).toBe(true)
    // Once the start has ended, that nothing was handed over is written too.
    expect(single(initial()).revision).toBe(3)
    if(stage==='write') cross(id).click()
    else press(el(),'Retry saving')
  }
  x.click()
  second.click()
  consent.click()
  load.mockRestore()
  put.mockRestore()
  const expected = {...prior,revision:3,rows:[{...prior.rows[0],evidence:'notDelivered',intent:'cancelled'},b]}
  const closed = !held(id)
  const saved = same(initial(),[expected])
  status(stage,{closed,saved,writes,failures,wire:peer.wire.length})
  expect(closed && saved && !stored().length).toBe(true)
  expect(writes).toBe(stage==='write'?2:1)
  peer.release()
  await wait()
  peer.release()
  await wait()
  expect(peer.wire.length+peer.received.length).toBe(0)
  await again()
  expect(await open(id)).toBe(1)
  const shown = read(el())
  expect(shown.length===2 && shown[0].text===a.text && shown[1].text===b.text &&
    shown.every(r=>r.label==='Not sent') && pane().input?.value===draft).toBe(true)
  expect(!!button(original) && !!button(queued) && !peer.wire.length && !w.confirm).toBe(true)
  await choose(queued)
  expect(w.confirm?.textContent?.includes(queued)).toBe(true)
  const yes = single(all(w.confirm!,'button').filter(n=>n.textContent==='Send'))
  yes.click()
  yes.click()
  await wait()
  const reserved=single(initial())
  expect(reserved.revision===4 && !reserved.targetRun && same(reserved.rows[0],expected.rows[0]) &&
    reserved.rows[1].id===b.id && reserved.rows[1].attempt===2 && reserved.rows[1].intent==='unverified').toBe(true)
  x.click()
  consent.click()
  await wait()
  expect(held(id) && same(initial(),[reserved])).toBe(true)
  if (stage==='again') {
    cross(id).click()
    await wait()
    peer.release()
    await wait()
    await again()
    const repeated=single(initial())
    expect(repeated.revision===5 && !repeated.targetRun && repeated.draft===draft &&
      repeated.rows.every(r=>r.attempt===2 && r.intent==='cancelled' && r.evidence==='notDelivered')).toBe(true)
    expect(await open(id)).toBe(1)
    expect(!!button(original) && !!button(queued) && !peer.wire.length).toBe(true)
    return
  }
  peer.release()
  await wait()
  const linked=single(initial())
  expect(linked.revision===5 && !!linked.targetRun && peer.wire.length===1 && !peer.received.length &&
    peer.wire[0].peer===3 && peer.wire[0].text===queued && !peer.wire[0].image && peer.correct()).toBe(true)
  peer.release()
  await wait()
  expect(peer.received.length===1 && peer.received[0]===queued && !peer.answered.length && same(initial(),[linked])).toBe(true)
  peer.finish()
  await wait()
  await again()
  const copy=single(stored())
  const kept='owner' in copy && copy.owner.runId===linked.targetRun && copy.owner.sessionId===peer.wire[0].session &&
    copy.draft===draft && same(copy.rows,[expected.rows[0]])
  status(stage,{kept,wire:peer.wire.length,received:peer.received.length,answered:peer.answered.length,
    correct:peer.correct(),shared:peer.shared.list().length,outputs:peer.outputs.length})
  expect(kept && !initial().length && peer.answered.length===1 && peer.wire.length===1).toBe(true)
  expect(peer.shared.list().length+peer.outputs.length).toBe(0)
})

test.each(['leave','reload','handed'])('no explicit first cancellation: %s', async stage => {
  const {peer,id,consent}=await reserve(stage!=='handed')
  await wait()
  const prior=single(initial())
  const handed=stage==='handed'
  expect(prior.revision).toBe(handed?3:2)
  if (stage==='leave') {
    expect(ACTIONS.list(w,pane())!==null).toBe(true)
    await wait()
  } else await again()
  consent.click()
  peer.release()
  await wait()
  peer.release()
  await wait()
  expect(peer.wire.length).toBe(handed?1:0)
  expect(peer.received.length).toBe(handed?1:0)
  if (!handed) {
    const [a,...rest]=prior.rows
    expect(same(initial(),[{...prior,revision:3,rows:[{...a,evidence:'notDelivered',intent:'cancelled'},...rest]}])).toBe(true)
    expect(await open(id)).toBe(1)
    expect(!!button(original) && !!button(queued) && pane().input?.value===draft && !w.confirm).toBe(true)
    await close(id)
    expect(peer.wire.length).toBe(0)
    return
  }
  // What was handed over is said to be unsure, in the copy of the chat it went to.
  expect(initial()).toEqual([])
  expect(await open(id)).toBe(0)
  expect(await open(prior.targetRun!)).toBe(1)
  expect(read(el()).map(({text,label})=>[text,label])).toEqual([[original,'Delivery unconfirmed'],[queued,'Not sent']])
  expect(pane().input?.value===draft).toBe(true)
  await wait()
  expect(peer.wire.length).toBe(1)
})

test.each(['changed','other pane'])('a stale first choice cannot release a reservation: %s', async stage => {
  const {peer,id,consent}=await reserve(true)
  const prior=single(initial())
  if (stage==='changed') {
    const competing = {...prior,draft:draft+'!'}
    w['storage'].set(key,[competing])
    cross(id).click()
    if(held(id)) cross(id).click()
    await wait()
    expect(held(id) && !button(original) && !button(queued)).toBe(true)
    expect(same(initial(),[competing])).toBe(true)
  } else {
    w.openPane()
    await wait()
    expect(await open(id)).toBe(1)
    expect(!button(original) && !button(queued)).toBe(true)
    await close(id)
    expect(same(initial(),[prior])).toBe(true)
    w.closePane()
  }
  const snapshot=initial()
  consent.click()
  peer.release()
  await wait()
  peer.release()
  await wait()
  expect(peer.wire.length+peer.received.length).toBe(0)
  // The start was given up before anything was handed over, unless another has written the copy.
  const [a,...rest]=prior.rows
  expect(same(initial(),stage==='changed' ? snapshot : [{...prior,revision:3,rows:[{...a,evidence:'notDelivered',intent:'cancelled'},...rest]}])).toBe(true)
})

test('a fresh selection can reserve the cancelled message at the next attempt', async () => {
  const {peer,id,consent}=await reserve(true)
  const old=single(initial())
  await close(id)
  peer.release()
  await wait()
  await again()
  expect(await open(id)).toBe(1)
  await choose(original)
  consent.click()
  await wait()
  expect(w.confirm?.textContent?.includes(original) && !peer.wire.length).toBe(true)
  await click('Send',w.confirm)
  const reserved=single(initial())
  expect(reserved.revision===4 && reserved.rows[0].attempt===3 &&
    reserved.rows[0].id===old.rows[0].id && same(reserved.rows[1],old.rows[1])).toBe(true)
  peer.release()
  await wait()
  peer.release()
  await wait()
  expect(peer.wire.length===1 && single(peer.received)===original && peer.correct()).toBe(true)
  peer.finish()
  await wait()
  await again()
  const copy=single(stored())
  expect(!initial().length && 'owner' in copy && copy.draft===draft && same(copy.rows,[old.rows[1]])).toBe(true)
})

const stop=async()=>{const b=pane().find('.ai-chat__send')!;expect(b.getAttribute('aria-label')).toBe('Stop');b.click();await wait()}
const added='added172'

test('trial store: failed local write after stop leaves all rows and draft on the same tab', async () => {
  const peer = await setup(false)
  expect(ACTIONS.new(w,pane()) !== null).toBe(true)
  await wait()
  await say(original)
  const id = pane().shown
  await say(queued)
  await stop()
  await say(added)
  await box(draft)
  const disk = w['storage']
  const write = disk.set.bind(disk)
  let rejected = 0
  const fault = jest.spyOn(disk, 'set').mockImplementation((key, value) => {
    if (key === 'taskchute-plus.ai-chat-recovery.v1.before') {
      rejected++
      throw Error('No space')
    }
    return write(key, value)
  })
  await close(id)
  fault.mockRestore()
  const visible = read(el())
  const expected = [original,queued,added]
  const retained = visible.length === expected.length &&
    visible.every((row,i)=>row.text===expected[i] && row.label==='Not sent')
  const held = {
    rejected,retained,draft:pane().input?.value===draft,tab:pane().tabs.some(t=>t.id===id),
    unsaved:el().textContent?.includes('Not saved'),saved:initial().length,sent:peer.wire.length,
  }
  process.stdout.write('FAILED_WRITE '+JSON.stringify(held)+'\n')
  expect(held).toEqual({rejected:1,retained:true,draft:true,tab:true,unsaved:true,saved:0,sent:0})
  await click('Retry saving')
  expect(pane().tabs.some(t=>t.id===id)).toBe(false)
  await again()
  expect(await open(id)).toBe(1)
  const saved = single(initial())
  expect(saved.revision===1 && saved.draft===draft && saved.rows.length===expected.length &&
    saved.rows.every((row,i)=>row.text===expected[i] && row.evidence==='notDelivered')).toBe(true)
  expect(peer.wire.length+peer.received.length).toBe(0)
})

test('trial store: cleanup failure after handoff retains the linked reservation', async () => {
  const {peer,consent}=await reserve(false)
  await wait()
  const link=single(initial())
  const target=link.targetRun!
  expect(link.revision===3 && !!target && peer.wire.length===1 && !peer.received.length).toBe(true)
  expect(await open(target)).toBe(1)
  const active=w.manager!.getConversation(target)!
  const disk=w['storage']
  const write=disk.set.bind(disk)
  let failures=0
  const fault=jest.spyOn(disk,'set').mockImplementation((k,value)=>{
    if(k===key) { failures++; throw Error('No space') }
    return write(k,value)
  })
  await close(target)
  fault.mockRestore()
  expect(failures>0 && active.phase.kind==='ended' && !peer.received.length).toBe(true)
  expect(held(target) || !!el().textContent?.includes('Not saved')).toBe(false)
  const copy=w.manager!.chatRecovery(target)!
  expect(copy.draft===draft && copy.rows.map(({text,evidence})=>[text,evidence]).join()===[[original,'unknown'],[queued,'notDelivered']].join()).toBe(true)
  consent.click()
  await wait()
  expect(peer.wire.length).toBe(1)
  await again()
  expect([initial().length,stored().length,await open(target)]).toEqual([0,1,1])
  expect(peer.wire.length).toBe(1)
})

test.each([2,3])('a reservation that was there when Obsidian started stays as it is at revision %i', async revision => {
  const id='pre74'
  const entry={
    owner:{host:'claude',surface:'right',runId:id,tabId:'00000000-0000-4000-8000-000000000001'},
    revision, unissued:true, draft, ...(revision===3?{targetRun:'target74'}:{}),
    rows:[
      {id:'msg74',attempt:2,text:original,hasImage:false,evidence:'unknown',intent:'unverified'},
      {id:'msg75',attempt:1,text:queued,hasImage:false,evidence:'notDelivered',intent:'closed'},
    ],
  }
  const disk=w['storage']
  disk.set(key,[entry])
  const expected=JSON.stringify([entry])
  const peer=await setup(true)
  expect(await open(id)).toBe(1)
  expect(!button(original) && !button(queued) && pane().input?.value===draft).toBe(true)
  await close(id)
  await again()
  expect(peer.wire.length+peer.received.length).toBe(0)
  expect(JSON.stringify(initial())===expected && JSON.stringify(disk.get(key))===expected).toBe(true)
})
