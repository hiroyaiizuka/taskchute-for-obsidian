import type { TFile } from 'obsidian'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { AI_RUN_SESSION_STATE_STORAGE_KEY, AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { Device } from '../aiRunTurnsHarness'
import { memorySessionFs } from '../sessions/memorySessionFs'

const sessionId = '11111111-1111-4111-8111-000000000001'
const taskId = '00000000-0000-4000-8000-000000000001'
const task = 'Tasks/T.md'
const host = 'claude'
const id = 'first-personal'
const project = 'Project.md'

function restored(change = '') {
  const device = new Device()
  device.mode = 'chat'
  device.frontmatter.set(task, {ai_task:true, taskId:change === 'task' ? 'other' : taskId})
  const {deps} = device.openWindow()
  // As in Obsidian: a note is one file, and the notes of tasks can be listed.
  const note = deps.app.vault.getAbstractFileByPath(task) as TFile
  const find = deps.app.vault.getAbstractFileByPath.bind(deps.app.vault)
  Object.assign(deps.app.vault, {getAbstractFileByPath:(path:string)=>path === task ? note : find(path)})
  deps.listTaskNotes = () => [note]
  const storage = device.storage()
  const threads = new ChatThreadStore(storage)
  threads.keep({id, sessionId, task, project, host, name:'', startedAt:123})
  const store = new AiRunSessionStateStore(storage)
  const events = [{kind:'init',sessionId}]
  if (change === 'missing') events.pop()
  if (change === 'mixed') events.push({kind:'init',sessionId:'another'})
  const record = {id, taskPath:'', taskName:'', host, status:'interrupted', mode:'chat',
    sessionId, startedAt:change === 'time' ? 456 : 123, events, cwd:change === 'cwd' ? '/other' : '/vault'}
  storage.saveLocalStorage(AI_RUN_SESSION_STATE_STORAGE_KEY, {version:1,runs:[{record}]})
  const owner = {runId:id, tabId:id, host, surface:'right', sessionId, taskPath:task, taskId, project} as const
  const row = {id:'auto',text:'first',intent:'closed',attempt:1,evidence:'notDelivered',
    hasImage:false,taskPrompt:change === 'legacy' ? undefined : true} as const
  expect(store.writeClosed({owner,rows:[row],draft:'draft',revision:1,place:{folder:'/vault',cwd:'/vault'}})).toBe('saved')
  const [item] = store.readClosed()!
  if (!('owner' in item)) throw Error('no saved card')
  const memory = memorySessionFs('/home/u',{},['/vault','/other'])
  memory.append('/home/u/.claude/projects/-vault/'+sessionId+'.jsonl', JSON.stringify({
    type:'user',uuid:'u',parentUuid:null,cwd:change === 'history' ? '/other' : '/vault',
    message:{role:'user',content:'history'}})+'\n',1)
  const manager = new AiTaskManager({...deps, chatThreads:threads, sessionState:store,
    chatOriginProvider:{getInstructions:async()=>null,getOrigin:()=>({project:change === 'project' ? 'Other.md' : project})},
    sessionHistory:new AgentSessionHistory(memory.fs,new Map([[host,claudeSessions]]),new SessionArchiveStore({}))})
  return {manager,store,item,storage}
}

test('interrupted first personal delivery checks its saved card without rebuilding the task fields', async () => {
  const {manager,store,item,storage} = restored()
  expect(manager.getRun(id)?.taskPath).toBe('')
  expect(await manager.checkRecoveryTarget(item)).toMatchObject({host,id:sessionId,cwd:'/vault'})
  manager['deps'].chatThreads = new ChatThreadStore(storage)
  expect(await manager.checkRecoveryTarget(item)).toBeUndefined()
  expect(store.readClosed()).toEqual([item])
  manager.dispose()
})

test('conflicting or missing first delivery evidence never grants a destination or removes a draft', async () => {
  for (const change of ['time','cwd','missing','mixed','legacy','task','project','history']) {
    const {manager,item,store} = restored(change)
    expect([change,await manager.checkRecoveryTarget(item)]).toEqual([change,undefined])
    expect(store.readClosed()).toEqual([item])
    manager.dispose()
  }
})
