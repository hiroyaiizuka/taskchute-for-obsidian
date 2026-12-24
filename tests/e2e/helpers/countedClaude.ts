import fs from "node:fs"
import path from "node:path"
import { writeNodeCli } from "./aiTask"

export interface CountedClaude {
  cli: string
  /** How often it was started to work. */
  starts(): number
  /** What was typed to the first one started, the second, and so on. */
  typedTo(start: number): string
}

/** A stand-in for the Claude Code CLI that works until it is killed. */
export function writeCountedClaude(home: string): CountedClaude {
  const log = path.join(home, "claude-starts.log")
  const cli = writeNodeCli(path.join(home, "bin"), "claude-counted", [
    'if (process.argv.includes("--version")) { console.log("2.9.0"); process.exit(0) }',
    'const fs = require("node:fs")',
    `const log = ${JSON.stringify(log)}`,
    'fs.appendFileSync(log, "start\\n")',
    'const typed = log + "." + (fs.readFileSync(log, "utf8").split("\\n").length - 1)',
    "if (process.stdin.isTTY) process.stdin.setRawMode(true)",
    'process.stdin.on("data", (keys) => fs.appendFileSync(typed, keys))',
    'console.log("Fake AI ready")',
    "setTimeout(() => {}, 600_000)",
  ].join("\n"))
  const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "")
  return { cli, starts: () => read(log).split("\n").length - 1, typedTo: (start) => read(`${log}.${start}`) }
}
