import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

// Jest normally substitutes a recording stub for xterm. Build the real package
// with the release config in a scratch project so the test exercises both the
// entry point selection and minification without overwriting the plugin.
function buildTerminal(dir: string): typeof import('@xterm/xterm') {
  mkdirSync(path.join(dir, 'src'))
  writeFileSync(path.join(dir, 'src/main.ts'), 'export { Terminal } from "@xterm/xterm"')
  writeFileSync(path.join(dir, 'build-number.json'), '{"number":1}')
  execFileSync(process.execPath, [path.join(ROOT, 'esbuild.config.mjs'), 'production'], {
    cwd: dir,
    env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') },
    stdio: 'pipe',
  })
  return jest.requireActual(path.join(dir, 'main.js'))
}

test('the production terminal answers Codex mode queries and parses the next write', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'taskchute-xterm-'))
  // No renderer is needed to exercise the parser and its screen buffer.
  const canvas = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  jest.useFakeTimers()
  try {
    const { Terminal } = buildTerminal(dir)
    const terminal = new Terminal()
    try {
      const replies: string[] = []
      terminal.onData(data => replies.push(data))
      // ANSI and DEC mode requests (DECRQM) emitted at startup by Codex 0.177.4.
      terminal.write('\x1b[8$p\x1b[?1007$p')
      terminal.write('Ready')
      jest.runOnlyPendingTimers()
      expect(replies).toEqual(['\x1b[8;0$y', '\x1b[?1007;0$y'])
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('Ready')
    } finally {
      terminal.dispose()
    }
  } finally {
    jest.useRealTimers()
    canvas.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)
