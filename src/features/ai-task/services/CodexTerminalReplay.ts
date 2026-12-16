import type { AiGraceTimer } from './dispatchers/Dispatcher'

/**
 * Fold only discarded output into a bounded DEC mode prefix. Keep an unfinished
 * CSI across the cut, including cuts made by a second buffer in the renderer.
 * The broker runs a plain JavaScript copy (broker-source/CodexModesSource.ts).
 */
export function advanceCodexModes(prefix: string, discarded: string): string {
  const text = prefix + discarded
  const active = new Map<string, string>()
  // eslint-disable-next-line no-control-regex -- parse DEC private mode commands
  const commands = /\x1bc|\x1b\[\?([0-9;]+)([hl])/g
  let match: RegExpExecArray | null
  while ((match = commands.exec(text))) {
    if (!match[1]) {
      active.clear()
      continue
    }
    for (const mode of match[1].split(';')) {
      if (!/^(1049|100[023467]|2004)$/.test(mode)) continue
      const enabled = match[2] === 'h'
      if (mode === '1049' && !enabled) active.clear()
      if (enabled || mode === '1007') active.set(mode, '\x1b[?' + mode + match[2])
      else active.delete(mode)
    }
  }
  // eslint-disable-next-line no-control-regex -- preserve a split escape sequence
  const pending = /\x1b(?:\[[?0-9;:]{0,64})?$/.exec(text)
  return Array.from(active.values()).join('') + (pending ? pending[0] : '')
}

export function codexReplayPrefix(prefix: string | undefined, tail: string): string {
  // An empty prefix still needs the reset when the tail itself starts Codex.
  if (prefix === undefined) return ''
  const final = advanceCodexModes(prefix, tail)
  if (!final.includes('\x1b[?1049h') || !final.includes('\x1b[?1003h')) return ''
  // Before the first asynchronous write, a fit may shrink an empty alternate
  // buffer. xterm 6 leaves its old capacity in that case. Recreate it at the
  // fitted height before replay so region scrolls cannot create phantom rows.
  return '\x1b[?47h\x1b[?47l' + prefix
}

/** Only the PTY changes size. The xterm grid and saved dimensions stay real. */
export function requestCodexRedraw(
  clock: AiGraceTimer,
  cols: number,
  rows: number,
  resize: (cols: number, rows: number) => void,
  currentGrid: () => [number, number],
  complete: () => void,
) {
  const temporary = rows > 1 ? rows - 1 : rows + 1
  const deadlineMs = 1000
  let phase: 'first' | 'waiting' | 'retry' | 'done' = 'first'
  let frame = ''
  let timer = clock.setTimeout(() => {
    // Keep a frame Codex began before the deadline: if it pauses mid-frame,
    // finishing that frame is what shows it has resumed.
    phase = 'waiting'
    resize(...currentGrid())
  }, deadlineMs)

  function finish(): void {
    if (phase === 'done') return
    const restore = phase !== 'waiting'
    phase = 'done'
    clock.clearTimeout(timer)
    complete()
    if (restore) resize(...currentGrid())
  }
  resize(cols, temporary)
  return {
    finish,
    get waitingForFrame() { return phase === 'waiting' },
    observe(chunk: string) {
      frame = (frame + chunk).slice(-256 * 1024)
      if (frame.includes('\x1b[?1049l')) return finish()
      const start = '\x1b[?2026h'
      const end = '\x1b[?2026l'
      let index: number
      while ((index = frame.indexOf(end)) >= 0) {
        const paint = frame.slice(0, index)
        frame = frame.slice(index + end.length)
        const begin = paint.lastIndexOf(start)
        if (begin < 0) continue
        if (phase === 'waiting') {
          // A paused Codex may miss a resize and its reversal. Only the
          // grid at resume tells us whether the size still forces a paint.
          const [width, height] = currentGrid()
          if (width !== cols || height !== rows) return finish()
          // A complete synchronized update (even cursor-only) shows the UI
          // loop is running again. Title updates do not. Discard old frames
          // so only a subsequent repaint can acknowledge this single retry.
          phase = 'retry'
          frame = ''
          timer = clock.setTimeout(finish, deadlineMs)
          resize(cols, temporary)
          return
        }
        // Shrinking while scrolled back can clear from row 4, scroll a
        // region, then draw from row 1. Require both clear and top-row data.
        const body = paint.slice(begin)
        // eslint-disable-next-line no-control-regex -- a cursor move to row 1, not 1;3r or 1;32m
        if (!body.includes('\x1b[J') || !/\x1b\[1;\d+H/.test(body)) continue
        let lastRow = 0
        for (const cursor of body.matchAll(/\[(\d+);\d+H/g)) {
          lastRow = Math.max(lastRow, Number(cursor[1]))
        }
        if (lastRow === temporary) return finish()
      }
      if (!frame.includes(start)) frame = frame.slice(-start.length)
    },
  }
}
