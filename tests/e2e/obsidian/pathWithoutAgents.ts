import fs from "node:fs"
import path from "node:path"

const AGENT_COMMANDS = new Set(["claude", "claude-agent-acp", "codex", "codex-acp", "cursor-agent", "agy"])
const isWindows = process.platform === "win32"

function commandsIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

/**
 * `value` without the AI programs installed on this machine: the plugin looks
 * at PATH first, so a test would talk to them and not to its stand-in. A folder
 * that holds one is replaced by links to the rest of it, such as its Node.js.
 *
 * Not hidden: programs the plugin finds without this PATH (/usr/local/bin and
 * /opt/homebrew/bin, what the login shell adds, npm's folder on Windows), and
 * on Windows those beside node.exe.
 */
export function pathWithoutAgents(value: string, linksDir: string): string {
  return value
    .split(path.delimiter)
    .flatMap((dir, index) => {
      const names = dir ? commandsIn(dir) : []
      const isAgent = (name: string) => AGENT_COMMANDS.has(isWindows ? name.toLowerCase().replace(/\.(cmd|ps1|exe)$/, "") : name)
      if (!names.some(isAgent)) return [dir]
      // Links need a permission on Windows, where npm keeps its programs apart from node.exe.
      if (isWindows) return names.some((name) => name.toLowerCase() === "node.exe") ? [dir] : []
      const links = path.join(linksDir, String(index))
      fs.mkdirSync(links, { recursive: true })
      for (const name of names) if (!isAgent(name)) fs.symlinkSync(path.join(dir, name), path.join(links, name))
      return [links]
    })
    .join(path.delimiter)
}
