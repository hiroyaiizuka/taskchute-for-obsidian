import type { Page } from "@playwright/test"

// Measuring only. Says on the console (debug, so it is no error) when a process or a socket of the
// vault window starts and what Node.js told of it, to see which of these never arrived.
export async function probeNode(page: Page): Promise<void> {
  if (!process.env.LEV749_EVENTS) return
  await page.evaluate(() => {
    type Emitter = { on(name: string, cb: () => void): void; pid?: number; spawnargs?: string[]; stdout?: Emitter | null; stderr?: Emitter | null }
    type Proto = Record<string, (this: Emitter, ...args: unknown[]) => unknown>
    const load = (window as unknown as { require(id: string): { ChildProcess: { prototype: Proto }; Socket: { prototype: Proto } } }).require
    let n = 0
    const say = (id: string, what: string) => console.debug(`[lev749] ${Date.now()} ${id} ${what}`)
    const follow = (id: string, source: Emitter | null | undefined, names: string[], label = "") => {
      for (const name of names) source?.on(name, () => say(id, `${label}${name}`))
    }
    const child = load("child_process").ChildProcess.prototype
    const { spawn } = child
    child.spawn = function (...args) {
      const result = spawn.apply(this, args)
      const id = `child${++n}`
      say(id, `spawn pid=${this.pid} ${(this.spawnargs ?? []).join(" ").replace(/\s+/g, " ").slice(0, 160)}`)
      follow(id, this, ["exit", "close", "error"])
      follow(id, this.stdout, ["end", "close"], "stdout-")
      follow(id, this.stderr, ["end", "close"], "stderr-")
      return result
    }
    const socket = load("net").Socket.prototype
    const { connect } = socket
    socket.connect = function (...args) {
      const id = `socket${++n}`
      say(id, "connect")
      follow(id, this, ["connect", "end", "close", "error"])
      return connect.apply(this, args)
    }
  })
}
