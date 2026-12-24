import { Menu, type App } from 'obsidian'
import type { TaskInstance } from '@/types'
import type { ScopedTranslator } from '@/i18n'
import type { DeleteChoice } from '../task/deleteChoice'

type AsyncValue<T> = Promise<T> | T

export interface TaskContextMenuHost {
  tv: ScopedTranslator<'taskChuteView'>
  app: App
  startInstance: (inst: TaskInstance) => AsyncValue<void>
  stopInstance: (inst: TaskInstance) => AsyncValue<void>
  resetTaskToIdle: (inst: TaskInstance) => AsyncValue<void>
  duplicateInstance: (inst: TaskInstance) => AsyncValue<TaskInstance | void>
  deleteRoutineTask: (inst: TaskInstance, choice: DeleteChoice) => AsyncValue<void>
  deleteNonRoutineTask: (inst: TaskInstance, choice: DeleteChoice) => AsyncValue<void>
  showDeleteConfirmDialog: (inst: TaskInstance) => Promise<DeleteChoice | null>
  hasExecutionHistory: (path: string) => AsyncValue<boolean>
}

export default class TaskContextMenuController {
  constructor(private readonly host: TaskContextMenuHost) {}

  show(event: MouseEvent, inst: TaskInstance): void {
    const menu = new Menu()

    if (inst.state === 'idle') {
      this.addAsyncItem(menu, this.host.tv('buttons.start', 'Start'), async () => {
        await this.host.startInstance(inst)
      }, 'play')
    }

    if (inst.state === 'running') {
      this.addAsyncItem(menu, this.host.tv('buttons.stop', 'Stop'), async () => {
        await this.host.stopInstance(inst)
      }, 'pause')
    }

    if (inst.state !== 'idle') {
      this.addAsyncItem(
        menu,
        this.host.tv('buttons.resetToNotStarted', 'Reset to not started'),
        async () => {
          await this.host.resetTaskToIdle(inst)
        },
        'rotate-ccw',
      )
    }

    this.addAsyncItem(menu, this.host.tv('buttons.duplicateTask', 'Duplicate task'), async () => {
      await this.host.duplicateInstance(inst)
    }, 'copy')

    this.addAsyncItem(menu, this.host.tv('buttons.deleteTask', 'Delete task'), async () => {
      const choice = await this.host.showDeleteConfirmDialog(inst)
      if (!choice) return
      const path = inst.task.path ?? ''
      const hasHistory = path ? await this.host.hasExecutionHistory(path) : false
      if (inst.task.isRoutine || hasHistory) {
        await this.host.deleteRoutineTask(inst, choice)
      } else {
        await this.host.deleteNonRoutineTask(inst, choice)
      }
    }, 'trash-2')

    menu.showAtMouseEvent(event)
  }

  private addAsyncItem(
    menu: Menu,
    title: string,
    handler: () => AsyncValue<void>,
    icon?: string,
  ): void {
    menu.addItem((item) => {
      item.setTitle(title)
      if (icon) {
        item.setIcon(icon)
      }
      item.onClick(() => {
        void Promise.resolve(handler()).catch((error) => {
          console.error('[TaskContextMenu]', 'action failed', error)
        })
      })
    })
  }
}
