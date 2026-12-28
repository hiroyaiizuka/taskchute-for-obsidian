import { Platform, setIcon } from 'obsidian'
import type { TaskInstance } from '@/types'
import type { ScopedTranslator } from '@/i18n'

export interface TaskItemActionHost {
  tv: ScopedTranslator<'taskChuteView'>
  app: {
    workspace: {
      openLinkText: (path: string, sourcePath: string, newLeaf?: boolean) => Promise<void> | void
    }
  }
  registerManagedDomEvent: (target: Document | HTMLElement, event: string, handler: EventListener) => void
  showTaskCompletionModal: (inst: TaskInstance) => Promise<void> | void
  hasCommentData: (inst: TaskInstance) => Promise<boolean>
  showRoutineEditModal: (task: TaskInstance['task'], element: HTMLElement) => void
  toggleRoutine: (task: TaskInstance['task'], element?: HTMLElement) => Promise<void> | void
  showTaskSettingsTooltip: (inst: TaskInstance, element: HTMLElement) => void
  showProjectModal?: (inst: TaskInstance) => Promise<void> | void
  showUnifiedProjectModal?: (inst: TaskInstance) => Promise<void> | void
  openProjectInSplit?: (projectPath: string) => Promise<void> | void
  /** For a running task that takes comments: how many it has and whether its panel is open. */
  getRunningComments?: (inst: TaskInstance) => { count: number; open: boolean } | null
  toggleRunningComments?: (inst: TaskInstance) => void
}

export class TaskItemActionController {
  constructor(private readonly host: TaskItemActionHost) {}

  /**
   * Register both click and touchend events for mobile compatibility.
   * On mobile, touchend fires before click, allowing immediate response.
   * Only triggers on actual taps (not scrolls) by checking touch movement distance.
   */
  private registerTapEvent(element: HTMLElement, handler: (event: Event) => void): void {
    // Always register click for desktop
    this.host.registerManagedDomEvent(element, 'click', handler)

    // On mobile, also register touch events for immediate response
    if (Platform?.isMobile) {
      const TAP_THRESHOLD = 10 // Max pixels of movement to still count as a tap
      let touchStartX = 0
      let touchStartY = 0

      this.host.registerManagedDomEvent(element, 'touchstart', (event) => {
        if (event instanceof TouchEvent && event.touches.length > 0) {
          touchStartX = event.touches[0].clientX
          touchStartY = event.touches[0].clientY
          // Stop propagation to prevent parent elements from receiving touch events
          event.stopPropagation()
        }
      })

      this.host.registerManagedDomEvent(element, 'touchend', (event) => {
        if (!(event instanceof TouchEvent)) return

        // Stop propagation first
        event.stopPropagation()

        // Check if touch moved too much (indicates scroll, not tap)
        if (event.changedTouches.length > 0) {
          const touch = event.changedTouches[0]
          const deltaX = Math.abs(touch.clientX - touchStartX)
          const deltaY = Math.abs(touch.clientY - touchStartY)

          if (deltaX > TAP_THRESHOLD || deltaY > TAP_THRESHOLD) {
            // This was a scroll, not a tap - ignore
            return
          }
        }

        event.preventDefault() // Prevent click from firing
        handler(event)
      })
    }
  }

  renderProject(container: HTMLElement, inst: TaskInstance): void {
    const wrapper = container.createSpan( { cls: 'taskchute-project-display' })
    const projectTitle = inst.task.projectTitle || ''
    const normalized = projectTitle.replace(/^Project\s*-\s*/u, '')
    const displayTitle = normalized.trim().length > 0 ? normalized : projectTitle || this.host.tv('project.none', 'No project')

    if (inst.task.projectPath && projectTitle) {
      const projectButton = wrapper.createSpan( {
        cls: 'taskchute-project-button',
        attr: {
          role: 'button',
          title: this.host.tv('project.tooltipAssigned', 'Project: {title}', { title: displayTitle }),
          'aria-label': this.host.tv('project.tooltipAssigned', 'Project: {title}', { title: displayTitle }),
        },
      })
      projectButton.createSpan( { cls: 'taskchute-project-icon', text: '📁' })
      projectButton.createSpan( { cls: 'taskchute-project-name', text: displayTitle })
      this.registerTapEvent(projectButton, (event) => {
        event.stopPropagation()
        if (typeof this.host.showUnifiedProjectModal === 'function') {
          void this.host.showUnifiedProjectModal(inst)
        } else if (typeof this.host.showProjectModal === 'function') {
          void this.host.showProjectModal(inst)
        }
      })

      const externalLink = wrapper.createSpan( {
        cls: 'taskchute-external-link',
        text: '🔗',
        attr: {
          title: this.host.tv('project.openNote', 'Open project note'),
        },
      })
      this.registerTapEvent(externalLink, (event) => {
        event.stopPropagation()
        const path = inst.task.projectPath ?? ''
        if (!path) return
        if (typeof this.host.openProjectInSplit === 'function') {
          void this.host.openProjectInSplit(path)
        } else {
          void this.host.app.workspace.openLinkText(path, '', false)
        }
      })
    } else {
      const label = this.host.tv('project.clickToSet', 'Set project')
      const placeholder = wrapper.createSpan( {
        cls: 'taskchute-project-placeholder',
        text: label,
        attr: { title: label },
      })
      this.registerTapEvent(placeholder, (event) => {
        event.stopPropagation()
        if (typeof this.host.showProjectModal === 'function') {
          void this.host.showProjectModal(inst)
        } else if (typeof this.host.showUnifiedProjectModal === 'function') {
          void this.host.showUnifiedProjectModal(inst)
        }
      })
    }
  }

  renderCommentButton(taskItem: HTMLElement, inst: TaskInstance): void {
    const running = this.host.getRunningComments?.(inst)
    if (running) {
      this.renderRunningCommentButton(taskItem, inst, running)
      return
    }
    const button = taskItem.createEl('button', {
      cls: 'comment-button',
      text: '💬',
      attr: { 'data-task-state': inst.state },
    })

    if (inst.state !== 'done') {
      button.classList.add('disabled')
      button.setAttribute('disabled', 'true')
    } else {
      // Start as the empty 💬 -- what most done rows turn out to be -- so the
      // lookup below does not fade every row's 💬 out on each render (LEV-394).
      button.classList.add('no-comment')
    }

    this.registerTapEvent(button, (event) => {
      void (async () => {
        event.stopPropagation()
        if (inst.state !== 'done') return
        await this.host.showTaskCompletionModal(inst)
      })()
    })

    void this.host.hasCommentData(inst).then((hasComment) => {
      if (hasComment) {
        button.classList.remove('no-comment')
        button.classList.add('active')
      } else {
        button.classList.remove('active')
      }
    })
  }

  /**
   * A running task's 💬, which opens its comments. Until the first comment it
   * is an empty 💬 like a done task's (`no-comment`): with a mouse it waits
   * for the pointer, so a shown 💬 means the task has comments.
   */
  private renderRunningCommentButton(
    taskItem: HTMLElement,
    inst: TaskInstance,
    state: { count: number; open: boolean },
  ): void {
    const button = taskItem.createEl('button', {
      cls: 'comment-button comment-button--running',
      attr: {
        'data-task-state': inst.state,
        'aria-expanded': String(state.open),
        title: this.host.tv('comments.buttonTitle', 'Comments'),
      },
    })
    button.createSpan({ text: '💬' })
    if (state.count > 0) button.classList.add('active')
    else if (!state.open) button.classList.add('no-comment')
    if (state.open) button.classList.add('is-open')
    this.registerTapEvent(button, (event) => {
      event.stopPropagation()
      this.host.toggleRunningComments?.(inst)
    })
  }

  renderRoutineButton(taskItem: HTMLElement, inst: TaskInstance): void {
    const isRoutineEnabled = inst.task.isRoutine && inst.task.routine_enabled !== false
    const button = taskItem.createEl('button', {
      cls: `routine-button ${isRoutineEnabled ? 'active' : ''}`,
      text: '🔄',
      attr: {
        title: inst.task.isRoutine
          ? this.host.tv('tooltips.routineAssigned', 'Routine task')
          : this.host.tv('tooltips.routineSet', 'Set as routine'),
      },
    })

    this.registerTapEvent(button, (event) => {
      event.stopPropagation()
      if (inst.task.isRoutine) {
        // Delay modal opening to ensure touch events are fully processed
        // This prevents touch events from propagating to modal content
        window.setTimeout(() => {
          this.host.showRoutineEditModal(inst.task, button)
        }, 50)
      } else {
        void this.host.toggleRoutine(inst.task, button)
      }
    })
  }

  renderSettingsButton(taskItem: HTMLElement, inst: TaskInstance): void {
    const label = this.host.tv('forms.taskSettings', 'Task settings')
    const button = taskItem.createEl('button', {
      cls: 'settings-task-button',
      attr: { title: label, 'aria-label': label, 'aria-haspopup': 'menu' },
    })
    setIcon(button, 'more-horizontal')

    this.registerTapEvent(button, (event) => {
      event.stopPropagation()
      this.host.showTaskSettingsTooltip(inst, button)
    })
  }

}

export default TaskItemActionController
