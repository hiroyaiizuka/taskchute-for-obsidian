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


test.each(['after stop', 'after receipt'])('explicit close %s', async stage => {
  const peer = await setup(false)
  expect(ACTIONS.new(w, pane()) !== null).toBe(true)
  await wait()
  await say(original)
  const id = pane().shown
  expect(w.manager!.getConversation(id)!.sessionId === undefined && peer.methods.at(-1) === '1:session/new').toBe(true)
  await say(queued)
  const stopped = stage === 'after stop'
  if (stopped) {
    await stop()
    await say(added)
  }
  await box(draft)
  await close(id)
  const source = initial().find(entry => entry.owner.runId === id)
  const expected = stopped ? [original, queued, added] : [original, queued]
  const tabClosed = !pane().tabs.some(tab => tab.id === id)
  const saved = !!source && source.revision === 1 && source.draft === draft &&
    source.rows.length === expected.length && source.rows.every((row, index) =>
      row.text === expected[index] && row.attempt === 1 && row.evidence === 'notDelivered')
  process.stdout.write('CLOSE '+JSON.stringify({stage, tabClosed, saved, sent:peer.wire.length})+'\n')
  expect({tabClosed,saved}).toEqual({tabClosed:true,saved:true})
  await again()
  expect(await open(id)).toBe(1)
  const text = stopped ? added : original
  expect(peer.wire.length).toBe(0)
  expect(pane().input?.value === draft && read(el()).every(row=>row.label==='Not sent')).toBe(true)
  await choose(text)
  expect(w.confirm?.textContent?.includes(text)).toBe(true)
  expect(peer.methods.filter(m => m.endsWith(':session/new')).length).toBe(1)
  await click('Send',w.confirm)
  const link = single(initial())
  expect(link.revision===3 && !!link.targetRun && peer.wire.length===1 && peer.received.length===0).toBe(true)
  peer.release()
  await wait()
  expect(peer.received.length===1 && peer.received[0]===text && peer.answered.length===0).toBe(true)
  expect(JSON.stringify(single(initial()))===JSON.stringify(link)).toBe(true)
  peer.finish()
  await wait()
  const target=link.targetRun!
  const kept=source!.rows.filter(row=>row.text!==text)
  const transferred=()=>initial().length===0 && stored().some(entry=>'owner' in entry &&
    entry.owner.runId===target && entry.draft===draft && JSON.stringify(entry.rows)===JSON.stringify(kept))
  const cleaned=transferred()
  const selected=await open(target)
  const tab=pane().tabs.find(item=>item.id===target)
  const offered=!!tab?.close
  if(offered)await close(target)
  const closed=offered && !pane().tabs.some(item=>item.id===target)
  const retained=transferred()
  await again()
  const restored=transferred()
  process.stdout.write('RECEIPT '+JSON.stringify({stage,cleaned,selected,offered,closed,retained,restored,
    sent:peer.wire.length,received:peer.received.length,answered:peer.answered.length,correct:peer.correct()})+'\n')
  expect({cleaned,selected,offered,closed,retained,restored}).toEqual({
    cleaned:true,selected:1,offered:true,closed:true,retained:true,restored:true,
  })
  expect(peer.correct() && peer.wire.length===1 && peer.received.length===1 && peer.answered.length===1).toBe(true)
  expect(peer.shared.list().length+peer.outputs.length).toBe(0)
})

test.each([2,3])('first snapshot revision %i explains the hold without reusing consent', async revision => {
  const peer = await setup(revision === 2)
  expect(ACTIONS.new(w, pane()) !== null).toBe(true)
  await wait()
  await say(original)
  const id = pane().shown
  await say(queued)
  await box(draft)
  await close(id)
  await again()
  expect(await open(id)).toBe(1)
  await choose(original)
  const confirmed = single(all(w.confirm!, 'button').filter(node=>node.textContent==='Send'))
  confirmed.click()
  await wait()
  const prior = single(initial())
  expect(prior.revision).toBe(revision)
  await again()
  const isHanded = revision===3
  expect(await open(isHanded ? prior.targetRun! : id)).toBe(1)
  confirmed.click()
  await wait()
  expect(peer.wire.length).toBe(isHanded ? 1 : 0)
  expect(peer.received.length).toBe(0)
  expect(read(el()).map(({text,label})=>[text,label])).toEqual([[original,isHanded?'Delivery unconfirmed':'Not sent'],[queued,'Not sent']])
  expect(pane().input?.value).toBe(draft)
  // The one that was handed over is not offered without the question.
  if (isHanded) {
    expect(single(initial()).rows.map(({text,unconfirmed})=>[text,!!unconfirmed])).toEqual([[original,true],[queued,false]])
    expect(all(el(),'.ai-chat__queued button').map(({textContent})=>textContent)).toEqual(['Resend','Send now'])
  }
  else expect(!!button(original) && !!button(queued) && single(initial()).rows[0].intent==='cancelled').toBe(true)
})

test('failed local write after stop leaves all rows and draft on the same tab', async () => {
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
