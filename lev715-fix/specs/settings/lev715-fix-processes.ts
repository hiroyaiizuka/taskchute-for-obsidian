import fs from "node:fs"
import path from "node:path"

/**
 * The live processes of the Obsidian that was started on `configDir`: the ones that name it in their command line, and
 * the ones in the process group of the one that was started. Nobody else's Obsidian is in either.
 */
export function processesOf(configDir: string, group: number | undefined, proc = "/proc"): number[] {
  const flag = `--user-data-dir=${configDir}`
  return fs
    .readdirSync(proc)
    .filter((name) => /^\d+$/.test(name))
    .filter((name) => {
      try {
        const stat = fs.readFileSync(path.join(proc, name, "stat"), "utf8")
        // pid (name) state parent group …, and the name may hold spaces and brackets.
        const [state, , pgrp] = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
        if (state === "Z" || state === "X") return false
        if (group !== undefined && Number(pgrp) === group) return true
        // Chromium's helpers join their arguments with spaces.
        const command = fs.readFileSync(path.join(proc, name, "cmdline"), "utf8")
        return command.split("\0").some((arg) => arg === flag || arg.includes(`${flag} `) || arg.endsWith(flag))
      } catch {
        return false // Gone in the meantime.
      }
    })
    .map(Number)
}
