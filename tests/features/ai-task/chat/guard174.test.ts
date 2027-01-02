import { Device } from '../aiRunTurnsHarness'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

beforeEach(()=>{jest.useFakeTimers()})
afterEach(()=>{jest.clearAllTimers();jest.restoreAllMocks();jest.useRealTimers()})
const tick=()=>jest.advanceTimersByTimeAsync(500)
const host='claude'
async function stopped() {
  const d = new Device()
  d.mode = 'chat'
  const storage = d.storage()
  const store = new AiRunSessionStateStore(storage)
  const write = storage.saveLocalStorage
  let blocked = ''
  storage.saveLocalStorage = (key, value) => {
    if (key === blocked) throw Error('quota')
    return write(key,value)
  }
  jest.spyOn(d,'storage').mockReturnValue(storage)
  let tabs: object[] = []
  const sent:string[]=[]
  let launches=0
  let issue=()=>{},answer=()=>{}
  function screen(){
    const w=d.openWindow(), m=w.manager, app=w.deps.app
    let current:object|undefined
    const view={host:{app,manager:()=>m,settings:()=>({aiTaskEnabledHosts:[host]})},
      openChatTabs:()=>tabs,get chatTab(){return current},get paneTabs(){return [current]}}
    Object.assign(app.vault,{adapter:{getBasePath:()=>'/vault'}})
    Object.assign(app,{workspace:{getLeavesOfType:()=>[{view}]}})
    w.deps.chatThreads=new ChatThreadStore(d.storage())
    w.deps.chat!.createConversation=options=>fakeConversation({...options,createClient:undefined,gateway:{spawnProcess:()=>{
      const n=++launches
      let input:(line:string)=>void=()=>{}
      const reply=(id:number,result:object)=>input(JSON.stringify({jsonrpc:'2.0',id,result})+'\n')
      const handle:SpawnedProcessHandle={onStdout(f){input=f},onStderr(){},onExit(){},kill(){},writeStdin(line){
        const {method,id,params}=JSON.parse(line)
        if(method==='initialize')queueMicrotask(()=>reply(id,{protocolVersion:1,agentCapabilities:{}}))
        if(method==='session/new'){
          issue=()=>reply(id,{sessionId:'session-'+n})
          if(n>1)queueMicrotask(issue)
        }
        if(method==='session/prompt'){expect(params.sessionId === 'session-2').toBe(true);sent.push(...params.prompt.map((p:{text:string})=>p.text));answer=()=>reply(id,{stopReason:'end_turn'})}
      }}
      return handle
    }}}).chat
    const surface=m.registerDraftSurface(view,()=>current)!
    const show=(tab?:object)=>{current=tab}
    return {surface,m,show,view,storage:w.deps.sessionState!}
  }
  const v=screen()
  const origin = {}
  const tab = {kind:'chat', id:'local', local:{}, host, origin, record:{id:'local',mode:'chat',host,status:'starting',origin}}
  v.show(tab)
  const begin = v.surface.begin(tab)!
  const run = await v.m.startAgentSession({host,cwd:'/vault',name:'',prompt:''})
  const chat = v.m.getConversation(run.id)!
  Object.assign(tab,{local:undefined, id:run.id, runId:run.id, record:run, conversation:chat})
  const ticket = begin.bind(tab,run)!
  expect(ticket).toBeDefined()
  const drafts = new Map<object,string>()
  Object.assign(tab,{initialQueue:{ticket,drafts}})
  await tick()
  const add = (text:string) => {
    chat.send({text,attachments:[]})
    drafts.set(chat.queue[chat.queue.length-1],chat.deliveries[chat.deliveries.length-1].id)
  }
  add('equal')
  add('equal')
  const old = chat.queue[0]
  chat.stopReply()
  add('extra')
  expect(chat.phase.kind).toBe('interrupted')
  expect(old).not.toBe(chat.queue[0])
  const waiting = chat.queue
  const ids = [...drafts.values()]
  const draft = {text:'writing',attachments:[]}
  const projection = {record:run,conversation:chat,draft,host}
  tabs = [projection]
  const hold = () => {
    expect(ticket.stage(old,ids[0])).toBeUndefined()
    expect(ticket.stage(waiting[0],ids[1])).toBeUndefined()
    waiting.forEach((q,i)=>expect(ticket.stage(q,ids[i])?.id).toBe(ids[i]))
    return () => ticket.hold(waiting,draft.text)
  }
  return {v,store,run,ticket,waiting,hold,drafts,ids,projection,tabs,screen,sent,tab,
    quota:(key='')=>{blocked=key}, answer:()=>answer(), launches:()=>launches}
}

test('manager retirement saves only the current stopped queue before the surface leaves', async()=>{
  const x=await stopped()
  x.v.m.prepareForRendererReload()
  const [entry]=x.store.readBeforeFirst()!
  expect(entry).toMatchObject({owner:{runId:x.run.id},revision:1,unissued:true,draft:'writing'})
  expect(entry.rows.map(r=>r.id)).toEqual(x.ids)
  expect(entry.rows.every(r=>r.attempt===1&&r.evidence==='notDelivered')).toBe(true)
  const z=x.screen()
  await tick()
  const item=z.surface.pending({host})![0]
  expect(z.surface.recover({...item})).toBeUndefined()
  const selected=z.surface.recover(item)!
  const tab={kind:'chat',host,runId:x.run.id,id:x.run.id,recovery:selected}
  z.show(tab)
  const prepare=()=>z.surface.prepareFirst(selected,tab,selected.rows[2])!
  const old=prepare()
  const fresh=prepare()
  await old.send()
  expect(x.launches()).toBe(1)
  expect(x.sent).toEqual([])
  const sending=fresh.send()
  expect(x.store.readBeforeFirst()?.[0].revision).toBe(2)
  await tick()
  await sending
  await fresh.send()
  expect(x.sent).toEqual(['extra'])
  const linked=x.store.readBeforeFirst()![0]
  expect(linked.revision).toBe(3)
  expect(linked.rows[2]).toMatchObject({id:x.ids[2],attempt:2,evidence:'unknown',intent:'unverified'})
  expect(x.store.readClosed()).toEqual([])
  x.answer()
  await tick()
  expect(x.store.readClosed()).toMatchObject([{owner:{runId:linked.targetRun,sessionId:'session-2'},rows:entry.rows.slice(0,2),draft:'writing'}])
  expect(x.store.readBeforeFirst()).toEqual([])
})

test('stopped ticket retries only frozen inputs after quota failure and never writes twice',async()=>{
  const x=await stopped()
  x.quota('taskchute-plus.ai-chat-recovery.v1.before')
  const save=x.hold()
  expect(save()).toBe('unsaved')
  expect(x.store.readBeforeFirst()).toEqual([])
  x.v.m.stopRun(x.run.id)
  await tick()
  x.quota()
  expect(x.ticket.hold(x.waiting,'changed')).toBe('unavailable')
  expect(save()).toBe('saved')
  expect(save()).toBe('unavailable')
  x.v.m.prepareForRendererReload()
  expect(x.store.readBeforeFirst()).toMatchObject([{revision:1,draft:'writing'}])
  expect(x.sent).toEqual([])
})

test('retiring a replaced selection, ticket, message, or projection saves nothing through it: what waits is kept once, from the chat itself',async()=>{
  for (const cause of ['different tab','released','ticket','id','duplicate','copy','missing','ambiguous input']) {
    const x=await stopped()
    if(cause==='different tab') x.v.show({...x.tab})
    if(cause==='released') x.v.surface.release()
    if(cause==='ticket') Object.assign(x.tab,{initialQueue:{ticket:{...x.ticket},drafts:x.drafts}})
    if(cause==='id') x.drafts.set([...x.drafts.keys()][0],x.ids[1])
    if(cause==='duplicate') x.tabs.push(x.projection)
    if(cause==='copy') x.projection.record={...x.run}
    if(cause==='missing') x.tabs.length=0
    if(cause==='ambiguous input') Object.assign(x.projection,{draft:undefined})
    x.v.m.prepareForRendererReload()
    const [kept,...more]=x.store.readBeforeFirst()!
    expect(more).toEqual([])
    // Not the copy of the tab: that has its run, and what is being written.
    expect([x.run.id,x.tab.id]).not.toContain(kept.owner.runId)
    expect(kept.owner).toMatchObject({host,surface:'right'})
    expect(kept.draft).toBeUndefined()
    expect(kept.rows.map(({text,evidence})=>[text,evidence])).toEqual(['equal','equal','extra'].map(text=>[text,'notDelivered']))
    x.v.m.prepareForRendererReload()
    expect(x.store.readBeforeFirst()).toEqual([kept])
    expect(x.sent).toEqual([])
  }
})
