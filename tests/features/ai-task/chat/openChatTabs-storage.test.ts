import { OpenChatTabs } from '@/features/ai-task/chat/openChatTabs'

const id = 'new:claude:1'
function disk() {
  const data = new Map<string, unknown>()
  let fault = ''
  const app = {
    loadLocalStorage(key: string) {
      if (fault === 'read') throw Error('read')
      return data.get(key) ?? null
    },
    saveLocalStorage(key: string, value: unknown) {
      if (fault === 'write') throw Error('quota')
      data.set(key,JSON.parse(JSON.stringify(value)))
    },
  }
  const right = new OpenChatTabs(app)
  right.remember([id],id,{[id]:{project:'old.md',independent:true}})
  return {app,right,fail:(value='')=>{fault=value}}
}
test('sidebar rename cannot overwrite a newer independent tab choice',()=>{
  const {app,right}=disk()
  new OpenChatTabs(app).remember([id],id,{[id]:{project:'old.md'}})
  right.renameRight('old.md','new.md',true)
  expect(new OpenChatTabs(app).blank(id)).toEqual({project:'old.md'})
  expect(right.blank(id)?.project).toBe('old.md')
})
test('sidebar failed write leaves the old order and retries the same selection',()=>{
  const {app,right,fail}=disk()
  fail('write')
  expect(()=>right.remember(['chat'],'chat')).toThrow('quota')
  expect(right.active).toBe(id)
  fail()
  right.remember(['chat'],'chat')
  expect(new OpenChatTabs(app).active).toBe('chat')
})
test('sidebar rename never mutates cache on read or write failure',()=>{
  for(const cause of ['read','write']){
    const {app,right,fail}=disk()
    fail(cause)
    expect(()=>right.renameRight('old.md','new.md',true)).toThrow()
    expect(right.blank(id)?.project).toBe('old.md')
    fail()
    expect(new OpenChatTabs(app).blank(id)?.project).toBe('old.md')
    right.renameRight('old.md','new.md',true)
    expect(new OpenChatTabs(app).blank(id)).toMatchObject({project:'new.md',independent:true})
    right.renameRight('new.md','local.md',false)
    expect(right.blank(id)?.project).toBe('local.md')
    expect(new OpenChatTabs(app).blank(id)?.project).toBe('new.md')
  }
})
