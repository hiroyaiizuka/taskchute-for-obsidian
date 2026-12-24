import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunRecord } from '@/features/ai-task/types'
import { createTerminalViewAdapter, type TerminalViewAdapterLike } from '../TerminalViewAdapter'

/** The shell writes its prompt in pieces: it is ready once it has been quiet for this long. */
const QUIET_MS = 150
/** A shell that writes nothing gets the text anyway. */
const READY_AFTER_MS = 4000

/** A terminal with a plain shell. Its screen stays, hidden, while another tab is open. */
export class TerminalPane {
  /** A command was put on its line, or is about to be, and Enter was not pressed since. */
  holdsCommand = false
  private readonly el: HTMLElement
  private readonly adapter: TerminalViewAdapterLike
  private readonly unwatch: (() => void)[]
  private readonly ready: Promise<void>

  constructor(
    parent: HTMLElement,
    manager: AiTaskManager,
    { id, cols = 80, rows = 24 }: AiRunRecord,
  ) {
    this.el = parent.createDiv({ cls: 'ai-chat__terminal ai-run-pane__body--terminal is-active' })
    this.adapter = createTerminalViewAdapter({ windowsPty: manager.getTerminalWindowsPty() })
    const { adapter } = this
    let isReady = (): void => undefined
    this.ready = new Promise((resolve) => (isReady = resolve))
    let quiet = window.setTimeout(isReady, READY_AFTER_MS)
    adapter.onResize?.((size) => manager.resizeTerminal(id, size.cols, size.rows))
    adapter.open(this.el.createDiv({ cls: 'ai-run-pane__terminal-host' }), cols, rows)
    this.unwatch = [
      manager.onTerminalData(id, (chunk) => {
        adapter.write(chunk)
        window.clearTimeout(quiet)
        quiet = window.setTimeout(isReady, QUIET_MS)
      }),
      adapter.onData((data) => {
        if (data.endsWith('\r')) this.holdsCommand = false
        manager.sendTerminalInput(id, data)
      }),
      () => window.clearTimeout(quiet),
    ]
  }

  show(shown: boolean): void {
    this.el.toggleClass('is-hidden', !shown)
    if (!shown) return
    this.adapter.fit?.()
    this.adapter.focus()
  }

  /** Puts the command on the command line, for the person to run; false when the shell would run it at once. */
  async put(command: string): Promise<boolean> {
    this.holdsCommand = true
    await this.ready
    const put = this.adapter.putText?.(command) ?? false
    this.holdsCommand = put
    if (!this.el.hasClass('is-hidden')) this.adapter.focus()
    return put
  }

  destroy(): void {
    for (const stop of this.unwatch) stop()
    this.adapter.dispose()
    this.el.remove()
  }
}
