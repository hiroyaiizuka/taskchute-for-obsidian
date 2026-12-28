import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunRecord } from '@/features/ai-task/types'
import { createTerminalViewAdapter, type TerminalViewAdapterLike } from '../TerminalViewAdapter'

/** The shell writes its prompt in pieces: it is ready once it has been quiet for this long. */
const QUIET_MS = 150
/** A shell that writes nothing gets the text anyway. */
const READY_AFTER_MS = 4000
const CTRL_C = '\x03'
const CTRL_U = '\x15'
/** Clears the screen, and leaves the line as it is. */
const CTRL_L = '\x0c'
/** What xterm itself sends: answers to what a program asks for, and that the terminal was entered or left. */
const ANSWER = /^\p{Cc}(?:\[(?:[?>]?[\d;]*[cnRt]|[?\d;]*\$y|[IO])|[P\]][\s\S]*\p{Cc}\\)$/u
/** One line, typed or pasted, with the cursor behind it. */
const ONE_LINE = /^(?:\p{Cc}\[200~)?[^\p{Cc}]*(?:\p{Cc}\[201~)?$/u

/** A terminal with a plain shell. Its screen stays, hidden, while another tab is open. */
export class TerminalPane {
  /** Something was typed or put on its line, or is about to be, and it was neither run nor taken away since. */
  holdsCommand = false
  /** Ctrl+U takes only one line away, and some shells only what is before the cursor. */
  private isErasable = true
  private readonly el: HTMLElement
  private readonly host: HTMLElement
  private readonly adapter: TerminalViewAdapterLike
  private readonly unwatch: (() => void)[]
  private readonly ready: Promise<void>

  constructor(
    parent: HTMLElement,
    manager: AiTaskManager,
    { id, cols = 80, rows = 24, transcriptPath }: AiRunRecord,
  ) {
    this.el = parent.createDiv({ cls: 'ai-chat__terminal ai-run-pane__body--terminal is-active' })
    this.adapter = createTerminalViewAdapter({ windowsPty: manager.getTerminalWindowsPty() })
    const { adapter } = this
    let isReady = (): void => undefined
    this.ready = new Promise((resolve) => (isReady = resolve))
    let quiet = window.setTimeout(isReady, READY_AFTER_MS)
    adapter.onResize?.((size) => manager.resizeTerminal(id, size.cols, size.rows))
    this.host = this.el.createDiv({ cls: 'ai-run-pane__terminal-host' })
    adapter.open(this.host, cols, rows)
    // What was written before comes first. Its programs were answered when they
    // asked, or are gone: another answer would be typed into the shell (LEV-690).
    let isKeptNext = true
    let isDrawingKept = false
    this.unwatch = [
      manager.onTerminalData(id, (chunk) => {
        if (isKeptNext) {
          isKeptNext = false
          isDrawingKept = true
          adapter.write(chunk, () => (isDrawingKept = false))
        } else adapter.write(chunk)
        window.clearTimeout(quiet)
        quiet = window.setTimeout(isReady, QUIET_MS)
      }),
      adapter.onData((data) => {
        this.follow(data)
        if (!isDrawingKept || !ANSWER.test(data)) manager.sendTerminalInput(id, data)
      }),
      () => window.clearTimeout(quiet),
    ]
    // After a restart it comes later, from the broker, and the path with it.
    isKeptNext = transcriptPath === undefined
  }

  moveTo(parent: HTMLElement): void {
    const previous = this.el.ownerDocument
    parent.appendChild(this.el)
    if (previous !== this.el.ownerDocument) this.adapter.moveToWindow?.(this.host)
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

  private follow(data: string): void {
    if (data === CTRL_L || ANSWER.test(data)) return
    const isEmpty = data.endsWith('\r') || data === CTRL_C || (data === CTRL_U && this.isErasable)
    this.holdsCommand = !isEmpty
    this.isErasable = isEmpty || (this.isErasable && ONE_LINE.test(data))
  }

  destroy(): void {
    for (const stop of this.unwatch) stop()
    this.adapter.dispose()
    this.el.remove()
  }
}
