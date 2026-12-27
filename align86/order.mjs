// Throwaway: which files the third part ran up to the row test, and whether a listing keeps that order.
// node order.mjs files <e2e.log>            prints the files
// node order.mjs same <e2e.log> <list.txt>  compares the tests one by one
import fs from "node:fs"

const [, , what, log, list] = process.argv
const clean = (line) => {
  const [, file, at, title] = line.match(/(?:^|[\s/])((?:[\w-]+\/)?[\w-]+\.spec\.ts):(\d+):\d+ › (.*)$/)
  return `${file.replace(/^specs\//, "")}:${at} › ${title.replace(/ \([0-9.]+m?s\)$/, "").trim()}`
}
const ran = fs
  .readFileSync(log, "utf8")
  .split("\n")
  .filter((l) => /^\s+[✓✘-]\s+\d+ .*\.spec\.ts:/.test(l))
  .map(clean)
const last = ran.findIndex((l) => l.startsWith("today/align-task-rows.spec.ts") && l.includes("with a mouse"))
const upTo = ran.slice(0, last + 1)
if (what === "files") {
  console.log([...new Set(upTo.map((l) => `specs/${l.split(":")[0]}`))].join("\n"))
} else {
  const listed = fs
    .readFileSync(list, "utf8")
    .split("\n")
    .filter((l) => /\.spec\.ts:\d+/.test(l))
    .map(clean)
  const off = upTo.findIndex((l, i) => l !== listed[i])
  console.log(`ran up to the row test: ${upTo.length}, listed: ${listed.length}, ${off < 0 && upTo.length === listed.length ? "the same tests in the same order" : `differ at ${off}: ${upTo[off]} / ${listed[off]}`}`)
}
