import { selectRunKind } from '../chatTabs/selectChatKind'
import type { Recovery } from '@/features/ai-task/types'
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

const key='taskchute-plus.ai-chat-recovery.v1'


const button = (root: Element, label: string) => single(all(root, 'button:enabled').filter(b => b.textContent === label))
async function closed(count = 1) {
  const disk = w['storage']
  const original = disk.set.bind(disk)
  const messages: string[] = []
  const replies: Array<() => void> = []
  let block = false, failures = 0, created = 0
  jest.spyOn(disk, 'set').mockImplementation((k, v) => {
    if (block && k === key) { failures++; return disk }
    return original(k, v)
  })
  const configure=(m:NonNullable<World['manager']>)=>{
    const deps=m['deps']
    const app=w['app']
    Object.assign(app.vault,deps.app.vault)
    Object.assign(deps,{app})
    deps.chat!.createConversation=opts=>new ChatConversation({
      ...opts,clientVersion:'1.0.0',resolveLaunch:async()=>({command:'test',args:[],env:{}}),
      checkSetup:async()=>READY,noteUri:p=>'file:///vault/'+p,readNote:async()=>'',noticeText:()=>'',
      gateway:{spawnProcess(){
        let resumed=false
        let receive:(line:string)=>void=()=>{ /* not listening yet */ }
        const input=(data:object)=>receive(JSON.stringify({jsonrpc:'2.0',...data})+'\n')
        const handle:SpawnedProcessHandle={
          onStdout(cb){receive=cb},onStderr(){},onExit(){},kill(){},
          writeStdin(line){
            const {id,method,params}=JSON.parse(line) as {id:number;method:string;params:{prompt:{text:string}[]}}
            if(method==='initialize')window.queueMicrotask(()=>input({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true},sessionCapabilities:{resume:{}}}}}))
            if(method==='session/new')window.queueMicrotask(()=>{
              const sid='session'+ ++created
              w.sessions.set(sid,{host:'claude',id:sid,said:[{by:'agent',text:'fixture history'}],at:Date.now()})
              input({id,result:{sessionId:sid,configOptions:[{id:'mode',name:'Mode',category:'mode',type:'select',currentValue:'auto',options:[{value:'auto',name:'Auto'}]}]}})
            })
            if(method==='session/resume'){resumed=true;window.queueMicrotask(()=>input({id,result:{}}))}
            if(method==='session/prompt'){
              const text=params.prompt[0].text
              messages.push(text)
              const answer=()=>input({id,result:{stopReason:'end_turn'}})
              if(resumed)window.queueMicrotask(answer)
              else replies.push(answer)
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
  configure(w.manager!)
  w.canRead=true
  w.openPane()
  await wait()
  const pane = w.pane!
  const ids: string[] = []
  for (let n=1; n<=count; n++) {
    expect(ACTIONS.new(w,pane)).not.toBeNull()
    await wait()
    await type(pane, 'first'+n, true)
    const run = pane.shown
    ids.push(run)
    await type(pane, 'queued'+n, true)
    await type(pane, 'draft'+n)
    single(pane.tabs.filter(t => t.id === run)).close!.click()
    await wait()
    press(w.confirm!, 'Stop and close')
    await wait()
  }
  const stored = () => (disk.get(key) as Recovery[]).filter(item => item.owner)
  expect(stored()).toHaveLength(count)
  const id = ids[0]
  const first = single(stored().filter(r => r.owner.runId === id))
  const open = async () => {
    const q = w.pane!
    single(rows(q.el, id)).click()
    await wait()
    expect(read(q.el).map(r => r.text)).toEqual(['first1','queued1'])
    expect(q.input?.value).toBe('draft1')
    return q.el
  }
  return { disk, messages, replies, id, first, stored, open,
    setBlocked: (value:boolean) => { block=value }, failures: () => failures }
}

async function warning(el: Element) {
  press(el, 'Discard local copy')
  await wait()
  const modal = w.confirm!
  expect(modal.textContent).toContain('first1')
  expect(modal.textContent).toContain('queued1')
  expect(modal.textContent).toContain('draft1')
  expect(modal.textContent).toContain('Other local copies and chat history will be kept.')
  expect(modal.textContent).not.toMatch(/first2|queued2|draft2/)
  expect(modal.classList.contains('taskchute-confirm-modal--destructive')).toBe(true)
  return button(modal, 'Discard')
}

test('D1 cancellation and one confirmed local discard preserve the other copy and shared history after late response',async()=>{
  const r=await closed(2)
  const before=r.disk.get(key)
  const rest=r.stored().filter(e=>e.owner.runId!==r.id)
  expect(rest[0].draft).toBe('draft2')
  w.reload()
  await wait()
  const history=JSON.stringify([...w.sessions])
  const el=await r.open()
  const stale=await warning(el)
  press(w.confirm!,'Cancel')
  await wait()
  stale.click()
  await wait()
  expect(r.disk.get(key)).toEqual(before)
  const confirm=await warning(el)
  confirm.click();confirm.click()
  await wait()
  expect(r.stored()).toEqual(rest)
  expect(rows(el,r.id)).toHaveLength(0)
  r.replies[0]()
  await wait()
  w.reload()
  await wait()
  expect(r.stored()).toEqual(rest)
  expect(rows(w.pane!.el,r.id)).toHaveLength(0)
  expect(JSON.stringify(r.disk.get(key))).not.toMatch(/first1|queued1|draft1/)
  expect(JSON.stringify([...w.sessions])).toBe(history)
  expect(r.messages).toEqual(['first1','first2'])
})

test('D2 failed local write keeps all text and requires a new choice after reload',async()=>{
  const r=await closed()
  const before=r.disk.get(key)
  const el=await r.open()
  const confirm=await warning(el)
  r.setBlocked(true)
  confirm.click()
  await wait()
  expect(r.failures()).toBeGreaterThan(0)
  expect(r.disk.get(key)).toEqual(before)
  expect(read(el).map(row=>row.text)).toEqual(['first1','queued1'])
  expect(w.pane!.input?.value).toBe('draft1')
  r.setBlocked(false)
  w.reload()
  await wait()
  confirm.click()
  await wait()
  expect(r.disk.get(key)).toEqual(before)
  const retry=await warning(await r.open())
  retry.click()
  await wait()
  w.reload()
  await wait()
  expect(r.stored()).toEqual([])
  expect(r.messages).toEqual(['first1'])
})

test('D3 another pane opening the same recovery revokes an old discard even after it leaves',async()=>{
  const r=await closed()
  const confirm=await warning(await r.open())
  w.openPane()
  await wait()
  await r.open()
  w.closePane()
  await wait()
  confirm.click()
  await wait()
  expect(r.stored()).toEqual([r.first])
  expect(r.messages).toEqual(['first1'])
})

test('D4 updated draft at confirmation cannot be discarded with an old selection',async()=>{
  const r=await closed()
  const confirm=await warning(await r.open())
  const next={...r.first,revision:r.first.revision+1,draft:'changed'}
  expect(w.manager!['deps'].sessionState!.writeClosed!(next)).toBe('saved')
  const discard=jest.spyOn(w.manager!,'discardChatRecovery')
  confirm.click()
  await wait()
  expect(discard).not.toHaveBeenCalled()
  expect(r.stored()).toEqual([next])
  expect(r.messages).toEqual(['first1'])
})

test.each(['display', 'resume', 'delivery', 'consent', 'discard'])('a changed recovery destination blocks %s', async step => {
  const r = await closed()
  const el = w.pane!.el
  const destination = { host: 'claude', id: 'session1', path: '/sessions/session1.jsonl', cwd: '/vault' }
  let changed = step === 'display'
  Object.assign(w.manager!, { checkRecoveryTarget: async () => {
    if (!changed) return destination
    return step === 'display' ? undefined : { ...destination, path: '/other/session1.jsonl' }
  } })
  if (step === 'display') {
    single(rows(el, r.id)).click()
  } else {
    await r.open()
    if (step === 'discard') {
      const confirm = await warning(el)
      changed = true
      confirm.click()
    } else {
      changed = step === 'resume'
      press(el, 'Resume conversation')
      await wait()
      if (step === 'delivery') {
        changed = true
        press(el, 'Send now')
      }
      if (step === 'consent') {
        press(el, 'Resend')
        await wait()
        expect(w.confirm?.textContent).toMatch(/duplicate/i)
        changed = true
        press(w.confirm!, 'Resend')
      }
    }
  }
  await wait()
  expect(read(el)).toEqual([])
  expect(w.pane!.input?.value).not.toBe('draft1')
  expect(r.stored()).toEqual([r.first])
  expect(r.messages).toEqual(['first1'])
})

test('a late history result cannot display the old draft in a different tab', async () => {
  const r = await closed()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const enter = jest.fn(async () => {
    await gate
    return { host: 'claude', id: 'session1', path: '/sessions/session1.jsonl', cwd: '/vault' }
  })
  Object.assign(w.manager!, { checkRecoveryTarget: enter })
  const p = w.pane!
  single(rows(p.el, r.id)).click()
  await wait()
  expect(enter).toHaveBeenCalledTimes(1)
  expect(read(p.el)).toEqual([])
  expect(ACTIONS.new(w, p)).not.toBeNull()
  await type(p, 'other')
  release()
  await wait()
  expect(read(p.el)).toEqual([])
  expect(p.input?.value).toBe('other')
  expect(r.stored()).toEqual([r.first])
  expect(r.messages).toEqual(['first1'])
})
