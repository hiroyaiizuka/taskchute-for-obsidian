/**
 * The terminals outside of the plugin: the broker with its shells, which go on
 * while Obsidian reloads, and xterm, which draws one of them. They follow the
 * parts of the real ones an order of actions can get wrong.
 */
import type { AiTerminalDispatcher, TerminalRunCallbacks, TerminalRunHandle, TerminalRunRequest } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import type { ShellForegroundSample } from '@/features/ai-task/services/terminal-title/foregroundSnapshot'

/** `quick` ends when asked to, `lingers` is killed after the broker's 1.5 s, `fails` runs on. */
export type StopStyle = 'quick' | 'lingers' | 'fails'
export interface ShellStyle {
  stop: StopStyle
  /** Without bracketed paste a line break in a paste runs the line, as in bash 3.2. */
  bracketed: boolean
  /** Until its first prompt. */
  startMs: number
}

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const ASK_CURSOR = '\x1b[6n'
const CURSOR_REPLY = '\x1b[1;1R'
/** Those it does something about. */
const SEQUENCES = new RegExp(String.raw`\x1b\[(?:\?2004[hl]|6n)`, 'gu')
const BROKER_KILL_MS = 1500

export class FakeShell {
  alive = true
  /** Everything it ever wrote. */
  output = ''
  /** What the window was handed of it. */
  delivered = ''
  /** On its command line now. */
  line = ''
  program: { name: string; since: number } | null = null
  stopAsked = false
  /** Lines it ran, with what the person did then. */
  readonly executed: { text: string; during: string }[] = []
  readonly pasted: { text: string; into: string | null }[] = []
  /** Keys that arrived, without what xterm answers by itself. */
  keys = ''
  asked = 0
  answered = 0
  connection: TerminalRunCallbacks | null = null

  constructor(
    private readonly broker: FakeBroker,
    readonly id: string,
    readonly transcriptPath: string,
    readonly style: ShellStyle,
  ) {}

  input(data: string): void {
    if (!this.alive) return
    let left = data
    while (left) {
      if (left.startsWith(CURSOR_REPLY)) {
        this.answered += 1
        left = left.slice(CURSOR_REPLY.length)
      } else if (left.startsWith(PASTE_START)) {
        const end = left.indexOf(PASTE_END)
        this.paste(left.slice(PASTE_START.length, end).replace(/\r/gu, '\n'))
        left = left.slice(end + PASTE_END.length)
      } else {
        // xterm hands over an unmarked paste as one piece, keys one by one.
        if (left === data && left.length > 1) this.pasted.push({ text: left, into: this.program?.name ?? null })
        this.key(left[0])
        left = left.slice(1)
      }
    }
  }

  private paste(text: string): void {
    this.pasted.push({ text, into: this.program?.name ?? null })
    if (!this.program) this.line += text
    this.write(text.replace(/\n/gu, '\r\n'))
  }

  private key(key: string): void {
    this.keys += key
    if (key !== '\r') {
      if (!this.program) this.line += key
      this.write(key)
      return
    }
    this.write('\r\n')
    if (this.program) return
    const { line } = this
    this.line = ''
    if (line.trim()) this.executed.push({ text: line, during: this.broker.during })
    if (this.style.bracketed) this.write('\x1b[?2004l')
    if (line === 'exit') this.end()
    else if (/^(?:sleep|top|make)\b/u.test(line)) {
      this.program = { name: line.split(' ')[0], since: Date.now() }
      // Programs that draw the whole screen ask the terminal where its cursor is.
      if (line === 'top') {
        this.asked += 1
        this.write(ASK_CURSOR)
      }
      if (line === 'make') this.countInTitle()
    } else this.prompt()
  }

  prompt(): void {
    this.program = null
    this.write(`${this.style.bracketed ? '\x1b[?2004h' : ''}$ `)
  }

  write(text: string): void {
    this.output += text
    this.send(({ onData }) => {
      this.delivered += text
      onData(text)
    })
  }

  /** The program counts up in its title, as a long build does. */
  countInTitle(count = 0): void {
    if (!this.alive || this.program?.name !== 'make') return
    this.write(`\x1b]0;make ${count}%\x07`)
    this.broker.later(100, () => this.countInTitle(count + 1))
  }

  end(): void {
    if (!this.alive) return
    this.alive = false
    this.program = null
    const status = this.stopAsked ? 'stopped' : 'succeeded'
    this.send(({ onExit }) => onExit({ status, exitCode: 0, signal: null }))
  }

  stop(): void {
    if (this.stopAsked || !this.alive) return
    this.stopAsked = true
    this.broker.stops.push({ shell: this, program: this.program, during: this.broker.during })
    if (this.style.stop === 'fails') this.send(({ onConnectionLost }) => onConnectionLost?.())
    else this.broker.later(this.style.stop === 'quick' ? 30 : BROKER_KILL_MS, () => this.end())
  }

  /** To the window that is connected now; one that is gone hears nothing. */
  send(tell: (connection: TerminalRunCallbacks) => void): void {
    const { connection } = this
    this.broker.later(5, () => {
      if (connection && connection === this.connection) tell(connection)
    })
  }
}

/** Has a clock of its own, as the broker is a process of its own: a reload stops none of its timers. */
export class FakeBroker {
  readonly shells: FakeShell[] = []
  readonly stops: { shell: FakeShell; program: FakeShell['program']; during: string }[] = []
  /** What the person did last. */
  during = ''
  nextStyle: Partial<ShellStyle> = {}
  private due: { at: number; run: () => void }[] = []

  get alive(): FakeShell[] {
    return this.shells.filter(({ alive }) => alive)
  }

  later(ms: number, run: () => void): void {
    this.due.push({ at: Date.now() + ms, run })
  }

  tick(): void {
    const now = Date.now()
    const ready = this.due.filter(({ at }) => at <= now)
    if (ready.length === 0) return
    this.due = this.due.filter(({ at }) => at > now)
    for (const { run } of ready.sort((left, right) => left.at - right.at)) run()
  }

  /** The side of it one window holds. */
  connect(): AiTerminalDispatcher {
    const handle = (shell: FakeShell): TerminalRunHandle => ({
      sessionId: shell.id,
      write: (data) => this.later(0, () => shell.input(data)),
      resize: () => undefined,
      stop: () => shell.stop(),
      forceKill: () => {
        if (shell.style.stop !== 'fails') shell.end()
      },
    })
    return {
      isPersistent: true,
      start: (request: TerminalRunRequest, callbacks) => {
        const style: ShellStyle = { stop: 'quick', bracketed: true, startMs: 40, ...this.nextStyle }
        this.nextStyle = {}
        const shell = new FakeShell(this, request.sessionId ?? '', request.transcriptPath, style)
        shell.connection = callbacks
        this.shells.push(shell)
        shell.send(({ onAttached }) => onAttached?.(1000 + this.shells.length, shell.transcriptPath))
        this.later(style.startMs, () => shell.alive && shell.prompt())
        return handle(shell)
      },
      attach: (sessionId, callbacks) => {
        const shell = this.shells.find(({ id }) => id === sessionId)
        this.later(20, () => {
          if (!shell?.alive) {
            callbacks.onUnavailable?.()
            return
          }
          shell.connection = callbacks
          shell.delivered = shell.output
          callbacks.onData(shell.output)
          callbacks.onAttached?.(1000, shell.transcriptPath)
        })
        return shell ? handle(shell) : { write: () => undefined, stop: () => undefined }
      },
      detach: () => {
        for (const shell of this.shells) shell.connection = null
      },
      shutdown: () =>
        new Promise((resolve) => {
          for (const shell of this.alive) {
            this.stops.push({ shell, program: shell.program, during: this.during })
            shell.stopAsked = true
          }
          this.later(100, () => {
            for (const shell of this.alive) shell.end()
            resolve()
          })
        }),
    }
  }

  /** What `ps` says of each. */
  probe = (transcriptPaths: readonly string[]): Promise<Map<string, ShellForegroundSample | null>> =>
    Promise.resolve(
      new Map(
        transcriptPaths.map((path) => {
          const shell = this.shells.find(({ transcriptPath }) => transcriptPath === path)
          return [path, shell?.alive ? { program: shell.program && { pid: 1, name: shell.program.name } } : null]
        }),
      ),
    )
}

const drawn = new WeakMap<Element, FakeXterm>()

/** The xterm that draws in the element. */
export function xtermIn(host: Element | null | undefined): FakeXterm | undefined {
  return host ? drawn.get(host) : undefined
}

export class FakeXterm {
  readonly modes = { bracketedPasteMode: false }
  readonly buffer = { active: { length: 0, getLine: (): undefined => undefined } }
  /** All it was told to draw. */
  received = ''
  private readonly listeners: ((data: string) => void)[] = []
  private disposed = false

  open(host: HTMLElement): void {
    drawn.set(host, this)
  }

  onData(listener: (data: string) => void): { dispose(): void } {
    this.listeners.push(listener)
    return { dispose: () => undefined }
  }

  /** It reads what it is given a moment later, and answers what is asked in it. */
  write(data: string, done?: () => void): void {
    this.received += data
    window.setTimeout(() => {
      done?.()
      if (this.disposed) return
      for (const [sequence] of data.matchAll(SEQUENCES)) {
        if (sequence === ASK_CURSOR) this.type(CURSOR_REPLY)
        else this.modes.bracketedPasteMode = sequence.endsWith('h')
      }
    }, 0)
  }

  paste(text: string): void {
    const plain = text.replace(/\r?\n/gu, '\r')
    this.type(this.modes.bracketedPasteMode ? `${PASTE_START}${plain}${PASTE_END}` : plain)
  }

  type(data: string): void {
    for (const listener of this.listeners) listener(data)
  }

  dispose(): void {
    this.disposed = true
  }

  onResize = (): { dispose(): void } => ({ dispose: () => undefined })
  registerLinkProvider = (): { dispose(): void } => ({ dispose: () => undefined })
  loadAddon = (): void => undefined
  attachCustomKeyEventHandler = (): void => undefined
  focus = (): void => undefined
  hasSelection = (): boolean => false
}

export class FakeFitAddon {
  activate = (): void => undefined
  fit = (): void => undefined
  proposeDimensions = (): undefined => undefined
  dispose = (): void => undefined
}
