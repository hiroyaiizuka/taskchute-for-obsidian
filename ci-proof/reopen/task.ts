import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import type { ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import type { World } from '../chatTabs/chatTabsWorld'
import { EarlierChat } from '../earlierChatHarness'
import type { Storage } from './observe'

export function taskIn(world: World) {
  // EarlierChat supplies the timer and task. The list also needs a history provider.
  const history = world.manager!.getSessionHistory()
  world.manager?.dispose()
  const days = new EarlierChat()
  const { app } = days
  function attach() {
    world.manager = app.manager
    jest.spyOn(app.manager, 'getSessionHistory').mockReturnValue(history)
  }
  attach()
  const source = world as unknown as { host(): ChatViewHost }
  const host = source.host.bind(source)
  source.host = () => ({ ...host(), resumeTask: chat => resumeChatTask(app.plugin, chat) })
  return {
    storage: (app as unknown as { device: { stored: Storage } }).device.stored,
    async start() {
      app.aiTask('Report', 'tc-report', days.daily({ scheduled_time: '08:30', ai_task_args: ['--model', 'large'] }))
      await app.openView()
      await days.check()
      expect(days.timers()).toEqual(['Report 16 09:00'])
      return days.live().find(run => run.taskPath.endsWith('Report.md'))!
    },
    async reload() {
      world.closePane()
      await days.reopen(10)
      attach()
      world.openPane()
    },
    end: () => days.end(),
  }
}
