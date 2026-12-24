import fs from "node:fs"
import path from "node:path"
import { writeNodeCli } from "./aiTask"

/** A stand-in for the Claude Code CLI that works until it is killed, and how often it was started to work. */
export function writeCountedClaude(home: string): { cli: string; starts(): number } {
  const log = path.join(home, "claude-starts.log")
  const cli = writeNodeCli(path.join(home, "bin"), "claude-counted", [
    'if (process.argv.includes("--version")) { console.log("2.9.0"); process.exit(0) }',
    `require("node:fs").appendFileSync(${JSON.stringify(log)}, "start\\n")`,
    'console.log("Fake AI ready")',
    "setTimeout(() => {}, 600_000)",
  ].join("\n"))
  return { cli, starts: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").length - 1 : 0) }
}
