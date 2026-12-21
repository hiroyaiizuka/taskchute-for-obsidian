import type { AiRunRecord } from '../types'

type Grid = { cols: number; rows: number }

// Panes can have different manager facades. The live record is shared and
// distinguishes a restarted session from an old one with the same ID.
const displays = new WeakMap<AiRunRecord, Set<TerminalPresentation>>()
const hosts = new WeakMap<HTMLElement, TerminalPresentation>()

export function activateTerminalPresentations(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('.ai-run-pane__body.is-active .ai-run-pane__terminal-host').forEach(host => {
    if (!host.closest('.is-collapsed, .is-hidden, [hidden]')) hosts.get(host)?.activate()
  })
}

/** All displays receive output. Only the last active display answers live
 * queries and sizes the PTY. Insertion order remembers who to restore. */
export class TerminalPresentation {
  private readonly peers: Set<TerminalPresentation>
  private grid: Grid

  constructor(
    record: AiRunRecord | undefined,
    private readonly host: HTMLElement,
    initial: Grid,
    private readonly resize: (size: Grid) => void,
  ) {
    this.grid = initial
    this.peers = (record && displays.get(record)) ?? new Set()
    if (record) displays.set(record, this.peers)
    hosts.set(host, this)
    const previous = this.owner()
    this.peers.add(this)
    if (previous && !this.inActiveLeaf() && previous.inActiveLeaf()) {
      this.peers.delete(previous)
      this.peers.add(previous)
    }
    host.addEventListener('focusin', this.activate)
    host.addEventListener('pointerdown', this.activate, true)
    host.addEventListener('paste', this.activate, true)
  }

  private inActiveLeaf(): boolean {
    return !!this.host.closest('.workspace-leaf.mod-active')
  }

  private owner(): TerminalPresentation | undefined {
    let last: TerminalPresentation | undefined
    for (const peer of this.peers) last = peer
    return last
  }

  isOwner(): boolean {
    return this.owner() === this
  }

  canFocus(): boolean {
    return this.isOwner() || this.inActiveLeaf() || !this.owner()?.inActiveLeaf()
  }

  activate = (): void => {
    if (this.isOwner() || !this.peers.delete(this)) return
    this.peers.add(this)
    this.resize(this.grid)
  }

  fit(size: Grid): void {
    this.grid = size
    if (this.isOwner()) this.resize(size)
  }

  dispose(): void {
    hosts.delete(this.host)
    this.host.removeEventListener('focusin', this.activate)
    this.host.removeEventListener('pointerdown', this.activate, true)
    this.host.removeEventListener('paste', this.activate, true)
    const active = this.isOwner()
    this.peers.delete(this)
    const previous = this.owner()
    if (active && previous) previous.resize(previous.grid)
  }
}
