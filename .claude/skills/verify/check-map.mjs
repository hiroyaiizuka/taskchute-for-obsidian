#!/usr/bin/env node
// Compares the feature map with the repository (see SKILL.md, "Helper").
//   node .claude/skills/verify/check-map.mjs [--commands | --gaps] [--root <dir>]
// --root names a folder with another copy of `features/`, for trying a broken map.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "../../..")
const args = process.argv.slice(2)
const root = args.includes("--root") ? path.resolve(args[args.indexOf("--root") + 1]) : here
const features = path.join(root, "features")
const read = (name) => fs.readFileSync(path.join(features, name), "utf8")

const HEADINGS = ["Sub-features", "How to get to it (user POV)", "Driving it with Playwright", "Gotchas"]
// The one form a command may take. Playwright reads the title as a regular expression.
const COMMAND = /^npm run test:e2e -- (specs\/\S+\.spec\.ts)(?: -g "([^"$`\\]+)")?$/
const GAP = /^- \*\*Not covered yet: (.+)$/gm

const index = read("README.md")
const files = fs.readdirSync(features).filter((name) => name.endsWith(".md") && name !== "README.md").sort()
const commandsOf = (name) => [...read(name).matchAll(/`(npm run test:e2e[^`]*)`/g)].map((match) => match[1])

if (args.includes("--commands")) {
  for (const name of files) for (const command of commandsOf(name)) console.log(`${name.slice(0, -3)}\t${command}`)
  process.exit(0)
}
if (args.includes("--gaps")) {
  for (const name of files) for (const [, gap] of read(name).matchAll(GAP)) console.log(`${name}: ${gap.replace("**", "")}`)
  process.exit(0)
}

const problems = []

const linked = [...index.matchAll(/^- \[[^\]]+\]\(\.\/([^)]+)\)$/gm)].map((match) => match[1])
for (const name of files) {
  const count = linked.filter((other) => other === name).length
  if (count !== 1) problems.push(`README.md lists ${name} ${count} times`)
}
for (const name of linked) if (!files.includes(name)) problems.push(`README.md lists ${name}, which does not exist`)

// Playwright lists the tests without starting Obsidian, titles built in loops included.
const playwright = path.join(repo, "node_modules", "@playwright", "test", "cli.js")
const { status, stdout, stderr } = spawnSync(
  process.execPath,
  [playwright, "test", "-c", "tests/e2e", "--list", "--reporter=json"],
  { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
if (status !== 0) {
  console.error([...problems, "Playwright could not list the specs:", stderr, stdout.slice(0, 2000)].join("\n"))
  process.exit(1)
}
const titles = new Map()
const collect = (suite, parents) => {
  for (const spec of suite.specs ?? []) {
    const file = `specs/${spec.file}`
    titles.set(file, [...(titles.get(file) ?? []), [...parents, spec.title].join(" ")])
  }
  for (const child of suite.suites ?? []) collect(child, [...parents, child.title])
}
// The outermost suite is the file. Its name stays out, so a title cannot match by its path.
for (const suite of JSON.parse(stdout).suites) collect(suite, [])

for (const file of [path.join(here, "SKILL.md"), ...["README.md", ...files].map((name) => path.join(features, name))]) {
  const text = fs.readFileSync(file, "utf8")
  const links = [...text.matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g)].map((match) => match[1])
  for (const link of links) if (!fs.existsSync(path.resolve(file, "..", link))) problems.push(`${path.basename(file)}: broken link ${link}`)
  for (const [spec] of text.matchAll(/specs\/[\w./-]+\.spec\.ts/g)) if (!titles.has(spec)) problems.push(`${path.basename(file)}: no such spec: ${spec}`)
}

const used = new Set([...index.matchAll(/`(specs\/\S+\.spec\.ts)`/g)].map((match) => match[1]))
for (const name of files) {
  const text = read(name)
  const headings = [...text.matchAll(/^## (.+)$/gm)].map((match) => match[1])
  if (headings.join() !== HEADINGS.join()) problems.push(`${name}: the sections must be ${HEADINGS.join(", ")}`)
  const driving = text.split("## Driving it with Playwright\n")[1]?.split("\n## ")[0] ?? ""
  for (const [bullet] of driving.matchAll(/^- (?!\*\*Not covered yet: ).*$/gm)) {
    if (!bullet.includes("`npm run test:e2e ")) problems.push(`${name}: no command in "${bullet.slice(0, 60)}"`)
  }
  const commands = commandsOf(name)
  if (commands.length === 0 && text.match(GAP) === null) problems.push(`${name}: neither a command nor "Not covered yet"`)
  for (const command of commands) {
    const [, file, title] = COMMAND.exec(command) ?? []
    if (!file) {
      problems.push(`${name}: not a command this map allows: ${command}`)
      continue
    }
    used.add(file)
    if (title && titles.has(file) && !titles.get(file).some((full) => new RegExp(title, "i").test(full))) {
      problems.push(`${name}: no test in ${file} matches "${title}"`)
    }
  }
}
for (const file of titles.keys()) if (!used.has(file)) problems.push(`no feature file runs ${file}`)

for (const problem of problems) console.error(problem)
console.log(`${files.length} feature files, ${titles.size} specs, ${problems.length} problems`)
process.exit(problems.length === 0 ? 0 : 1)
