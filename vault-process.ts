import fs from "node:fs"
import path from "node:path"
import type { Page, TestInfo } from "@playwright/test"
import type { ObsidianSession } from "../../obsidian/launch"
import { expect, test } from "../../fixtures"
import { reindexVault } from "../../helpers/vault"

// LEV-665: what `vault.process` really does, before the day state is saved
// through it. It judges nothing: every value is printed (VAULT_PROCESS lines),
// then the counts (VAULT_PROCESS_SUM), and both are attached to the test.

const TIMES = 3
const SMALL = 200
/** A month as it is in use: about 400 KB. */
const MONTH = 400_000
const LARGE = 4_000_000

type Row = Record<string, string | number | boolean | null | string[]>
type Section = "newest" | "throw" | "same" | "together" | "outside" | "empty"
interface Plan {
  section: Section
  times: number
  sizes: number[]
}

/** Everything below runs inside Obsidian; it may use nothing from this file. */
async function measureInPage(plan: Plan): Promise<Row[]> {
  interface Known {
    path: string
    stat: { mtime: number; size: number }
  }
  type Change = (data: string) => string
  interface NodeFs {
    writeFileSync(file: string, data: string): void
    readFileSync(file: string, encoding: "utf8"): string
    renameSync(from: string, to: string): void
    unlinkSync(file: string): void
    existsSync(file: string): boolean
    statSync(file: string): { mtimeMs: number; size: number; ino: number }
  }
  const vault = window.app.vault as unknown as {
    adapter: {
      basePath: string
      write(p: string, data: string): Promise<void>
      process(p: string, fn: Change): Promise<string>
    }
    getAbstractFileByPath(p: string): Known | null
    createFolder(p: string): Promise<unknown>
    create(p: string, data: string): Promise<Known>
    modify(file: Known, data: string): Promise<void>
    read(file: Known): Promise<string>
    delete(file: Known): Promise<void>
    process(file: Known, fn: Change): Promise<string>
    on(name: string, cb: (file: { path: string }) => void): unknown
    offref(ref: unknown): void
  }
  const nodeFs = (window as unknown as { require(name: string): NodeFs }).require("fs")
  const { adapter } = vault
  const FOLDER = "TaskChute/Logs"
  const real = (p: string) => `${adapter.basePath}/${p}`
  const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))
  const body = (tag: string, size: number) => JSON.stringify({ tag, adds: [], pad: "x".repeat(size) })
  const parse = (text: string) => JSON.parse(text) as { tag: string; adds: string[]; pad: string }
  const add = (name: string): Change => (data) => {
    const month = parse(data)
    month.adds.push(name)
    return JSON.stringify(month)
  }
  /** "old+mine", "EMPTY", "NONE" (no file) or "BROKEN:<length>". */
  const name = (text: string | null): string => {
    if (text === null) return "NONE"
    if (text === "") return "EMPTY"
    try {
      const month = parse(text)
      return [month.tag, ...month.adds].join("+")
    } catch {
      return `BROKEN:${text.length}`
    }
  }
  const disk = (p: string) => (nodeFs.existsSync(real(p)) ? nodeFs.readFileSync(real(p), "utf8") : null)
  const statOf = (p: string) => (nodeFs.existsSync(real(p)) ? nodeFs.statSync(real(p)) : null)

  const heard: Array<{ kind: string; path: string }> = []
  const refs = ["create", "modify", "delete"].map((kind) => vault.on(kind, (file) => heard.push({ kind, path: file.path })))
  const news = (p: string) => heard.filter((h) => h.path === p).map((h) => h.kind)

  if (!vault.getAbstractFileByPath(FOLDER)) await vault.createFolder(FOLDER).catch(() => undefined)
  let count = 0
  /** A month file of its own for each measurement, known to the vault and quiet. */
  const make = async (text: string): Promise<Known> => {
    count += 1
    const month = String((count % 12) + 1).padStart(2, "0")
    const file = await vault.create(`${FOLDER}/${3000 + count}-${month}-state.json`, text)
    await sleep(250)
    heard.length = 0
    return file
  }
  const run = async (work: (seen: (data: string) => void) => Promise<unknown>) => {
    const got: string[] = []
    const began = performance.now()
    const end = await Promise.race([
      work((data) => got.push(name(data))).then(
        (value) => ({ end: "resolved", value: typeof value === "string" ? name(value) : String(value) }),
        (error: unknown) => ({ end: "rejected", value: String(error).slice(0, 120) }),
      ),
      sleep(8_000).then(() => ({ end: "hung", value: "" })),
    ])
    return { ...end, got, ms: Math.round((performance.now() - began) * 10) / 10 }
  }
  const via = (kind: string, file: Known, fn: Change) =>
    kind === "adapter" ? adapter.process(file.path, fn) : vault.process(file, fn)

  const rows: Row[] = []

  if (plan.section === "newest") {
    for (const size of plan.sizes) for (const writer of ["fs", "fs-rename", "adapter", "adapter-unawaited"]) for (const from of ["old", "EMPTY"]) for (const delay of [0, 10, 100, 500]) {
      if (writer === "adapter-unawaited" && delay > 0) continue
      for (let i = 0; i < plan.times; i++) {
        // "old" and "new" have the same length: only the content tells them apart.
        const file = await make(from === "old" ? body("old", size) : "")
        const text = body("new", size)
        if (writer === "fs") nodeFs.writeFileSync(real(file.path), text)
        if (writer === "fs-rename") {
          const staged = `${adapter.basePath}/../staged-${count}.json`
          nodeFs.writeFileSync(staged, text)
          nodeFs.renameSync(staged, real(file.path))
        }
        if (writer === "adapter") await adapter.write(file.path, text)
        if (writer === "adapter-unawaited") void adapter.write(file.path, text)
        if (delay > 0) await sleep(delay)
        const vaultKnew = Math.abs(file.stat.mtime - (statOf(file.path)?.mtimeMs ?? 0)) < 1
        const r = await run((seen) => vault.process(file, (data) => { seen(data); return add("mine")(data) }))
        const right = name(disk(file.path))
        await sleep(300)
        rows.push({ writer, from, size, delay, got: r.got, end: r.end, value: r.value, right, later: name(disk(file.path)), vaultKnew, news: news(file.path), ms: r.ms })
      }
    }
  }

  if (plan.section === "throw") {
    for (const size of plan.sizes) for (const kind of ["vault", "adapter"]) for (let i = 0; i < plan.times; i++) {
      const file = await make(body("old", size))
      const before = statOf(file.path)
      const r = await run((seen) => via(kind, file, (data) => { seen(data); throw new Error("refused by the callback") }))
      await sleep(700)
      const after = statOf(file.path)
      const told = news(file.path)
      const next = await run((seen) => via(kind, file, (data) => { seen(data); return add("next")(data) }))
      rows.push({
        via: kind, size, got: r.got, end: r.end, value: r.value, mtimeChanged: before?.mtimeMs !== after?.mtimeMs, inodeChanged: before?.ino !== after?.ino,
        news: told, nextEnd: next.end, nextGot: next.got, final: name(disk(file.path)), ms: r.ms,
      })
    }
  }

  if (plan.section === "same") {
    for (const size of plan.sizes) for (const kind of ["vault", "adapter", "modify", "changed"]) for (let i = 0; i < plan.times; i++) {
      const file = await make(body("old", size))
      const before = statOf(file.path)
      const known = file.stat.mtime
      const r = await run((seen) => {
        if (kind === "modify") return vault.modify(file, body("old", size))
        return via(kind, file, (data) => { seen(data); return kind === "changed" ? add("mine")(data) : data })
      })
      const right = statOf(file.path)?.mtimeMs !== before?.mtimeMs
      await sleep(900)
      const after = statOf(file.path)
      rows.push({
        via: kind, size, got: r.got, end: r.end, value: r.value, mtimeChanged: right, mtimeChangedLater: before?.mtimeMs !== after?.mtimeMs, inodeChanged: before?.ino !== after?.ino,
        vaultMtimeChanged: known !== file.stat.mtime, news: news(file.path), final: name(disk(file.path)), ms: r.ms,
      })
    }
  }

  if (plan.section === "together") {
    const pairs: Record<string, (file: Known, seen: (data: string) => void, size: number) => Array<Promise<unknown>>> = {
      "process+process": (file, seen) => ["a", "b"].map((n) => vault.process(file, (d) => { seen(d); return add(n)(d) })),
      "process+adapter.process": (file, seen) => [vault.process(file, (d) => { seen(d); return add("a")(d) }), adapter.process(file.path, (d) => { seen(d); return add("b")(d) })],
      "ten processes": (file, seen) => Array.from({ length: 10 }, (_, n) => vault.process(file, (d) => { seen(d); return add(String(n))(d) })),
      "process+modify": (file, seen, size) => [vault.process(file, (d) => { seen(d); return add("a")(d) }), vault.modify(file, body("modified", size))],
      "modify+process": (file, seen, size) => [vault.modify(file, body("modified", size)), vault.process(file, (d) => { seen(d); return add("a")(d) })],
      "one throws": (file, seen) => [vault.process(file, (d) => { seen(d); throw new Error("refused by the callback") }).catch(() => "refused"), vault.process(file, (d) => { seen(d); return add("b")(d) })],
    }
    for (const size of plan.sizes) for (const [kind, begin] of Object.entries(pairs)) for (let i = 0; i < plan.times; i++) {
      const file = await make(body("old", size))
      const r = await run((seen) => Promise.all(begin(file, seen, size)))
      const right = name(disk(file.path))
      await sleep(400)
      rows.push({ kind, size, got: r.got, end: r.end, right, later: name(disk(file.path)), news: news(file.path), ms: r.ms })
    }
  }

  if (plan.section === "outside") {
    // Another program writes between the callback and the end of the write.
    for (const size of plan.sizes) for (const writer of ["fs", "fs-rename"]) for (const when of ["in the callback", "microtask", "0", "1", "2", "4", "8", "16"]) for (let i = 0; i < plan.times; i++) {
      const file = await make(body("old", size))
      const text = body("theirs", size)
      let wroteAt = -1
      let failed = ""
      const began = performance.now()
      const write = () => {
        try {
          if (writer === "fs") nodeFs.writeFileSync(real(file.path), text)
          else {
            const staged = `${adapter.basePath}/../staged-${count}.json`
            nodeFs.writeFileSync(staged, text)
            nodeFs.renameSync(staged, real(file.path))
          }
        } catch (error) {
          failed = String(error).slice(0, 80)
        }
        wroteAt = Math.round((performance.now() - began) * 10) / 10
      }
      let first = true
      const r = await run((seen) => vault.process(file, (data) => {
        seen(data)
        if (first) {
          first = false
          if (when === "in the callback") write()
          else if (when === "microtask") queueMicrotask(write)
          else window.setTimeout(write, Number(when))
        }
        return add("mine")(data)
      }))
      const right = name(disk(file.path))
      const beforeEnd = wroteAt >= 0
      await sleep(1_000)
      rows.push({
        writer, when, size, got: r.got, end: r.end, value: r.value, wroteBeforeEnd: beforeEnd, wroteAt, failed, right, later: name(disk(file.path)),
        vaultReads: name(await vault.read(file).catch(() => null)), news: news(file.path), ms: r.ms,
      })
    }
  }

  if (plan.section === "empty") {
    const size = plan.sizes[0]
    const mine: Change = () => body("mine", size)
    const cases: Record<string, () => Promise<{ path: string; work: (seen: (data: string) => void) => Promise<unknown> }>> = {
      "empty file": async () => { const f = await make(""); return { path: f.path, work: (seen) => vault.process(f, (d) => { seen(d); return mine(d) }) } },
      "emptied outside just before": async () => { const f = await make(body("old", size)); nodeFs.writeFileSync(real(f.path), ""); return { path: f.path, work: (seen) => vault.process(f, (d) => { seen(d); return mine(d) }) } },
      "empty file, callback throws": async () => { const f = await make(""); return { path: f.path, work: (seen) => vault.process(f, (d) => { seen(d); throw new Error("refused by the callback") }) } },
      "callback returns nothing": async () => { const f = await make(body("old", size)); return { path: f.path, work: (seen) => vault.process(f, (d) => { seen(d); return "" }) } },
      "removed outside just before": async () => { const f = await make(body("old", size)); nodeFs.unlinkSync(real(f.path)); return { path: f.path, work: (seen) => vault.process(f, (d) => { seen(d); return mine(d) }) } },
      "removed outside 500 ms before": async () => { const f = await make(body("old", size)); nodeFs.unlinkSync(real(f.path)); await sleep(500); return { path: f.path, work: (seen) => vault.process(f, (d) => { seen(d); return mine(d) }) } },
      "deleted by the vault": async () => { const f = await make(body("old", size)); await vault.delete(f); return { path: f.path, work: (seen) => vault.process(f, (d) => { seen(d); return mine(d) }) } },
      "adapter, never there": () => { count += 1; const p = `${FOLDER}/${3000 + count}-01-state.json`; return Promise.resolve({ path: p, work: (seen) => adapter.process(p, (d) => { seen(d); return mine(d) }) }) },
      "create over a file made outside just before": () => {
        count += 1
        const p = `${FOLDER}/${3000 + count}-01-state.json`
        nodeFs.writeFileSync(real(p), body("theirs", size))
        return Promise.resolve({ path: p, work: () => vault.create(p, body("mine", size)).then(() => "created") })
      },
    }
    for (const [kind, prepare] of Object.entries(cases)) for (let i = 0; i < plan.times; i++) {
      const c = await prepare()
      const r = await run(c.work)
      await sleep(400)
      rows.push({ kind, got: r.got, end: r.end, value: r.value, final: name(disk(c.path)), news: news(c.path), ms: r.ms })
    }
  }

  for (const ref of refs) vault.offref(ref)
  return rows
}

/** Another process writes: the test runner itself, not Obsidian's own window. */
async function measureFromRunner(page: Page, vaultDir: string): Promise<Row[]> {
  const rows: Row[] = []
  for (const delay of [0, 10, 100, 500]) for (let i = 0; i < TIMES; i++) {
    const vaultPath = `TaskChute/Logs/${4000 + rows.length}-01-state.json`
    const month = (tag: string) => JSON.stringify({ tag, adds: [], pad: "x".repeat(MONTH) })
    await page.evaluate(async ([p, text]) => {
      const vault = window.app.vault as unknown as { create(p: string, data: string): Promise<unknown> }
      await vault.create(p, text)
      await new Promise((resolve) => setTimeout(resolve, 250))
    }, [vaultPath, month("old")] as const)
    const file = path.join(vaultDir, ...vaultPath.split("/"))
    fs.writeFileSync(file, month("new"))
    const wroteAt = Date.now()
    const seen = await page.evaluate(async ([p, wait]) => {
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(p: string): unknown
        process(file: unknown, fn: (data: string) => string): Promise<string>
      }
      const got: string[] = []
      const at = Date.now()
      let end = "resolved"
      await vault.process(vault.getAbstractFileByPath(p), (data) => {
        const text = JSON.parse(data) as { tag: string; adds: string[] }
        got.push(text.tag)
        text.adds.push("mine")
        return JSON.stringify(text)
      }).catch((error: unknown) => { end = String(error).slice(0, 120) })
      return { got, at, end }
    }, [vaultPath, delay] as const)
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { tag: string; adds: string[] }
    rows.push({ writer: "test runner", from: "old", size: MONTH, delay, sinceWrite: seen.at - wroteAt, got: seen.got, end: seen.end, right: [saved.tag, ...saved.adds].join("+") })
  }
  return rows
}

/** How often each outcome came, without the times and the news. */
function tally(section: string, rows: Row[]): string[] {
  const keys = ["writer", "from", "via", "kind", "when", "size", "delay"]
  const results = ["got", "end", "value", "right", "later", "final", "mtimeChanged", "mtimeChangedLater", "inodeChanged", "vaultMtimeChanged", "wroteBeforeEnd", "vaultReads", "nextEnd", "news"]
  const pick = (row: Row, names: string[]) => names.filter((n) => n in row).map((n) => `${n}=${JSON.stringify(row[n])}`).join(" ")
  const counts = new Map<string, number>()
  for (const row of rows) {
    const line = `${section} | ${pick(row, keys)} | ${pick(row, results)}`
    counts.set(line, (counts.get(line) ?? 0) + 1)
  }
  return Array.from(counts, ([line, n]) => `${line} | x${n}`)
}

async function report(session: ObsidianSession, testInfo: TestInfo, section: string, rows: Row[]) {
  const agent = await session.page.evaluate(() => navigator.userAgent)
  const obsidian = /obsidian\/(\S+)/i.exec(agent)?.[1] ?? "?"
  // The measurements make Obsidian log errors of their own; they are values too.
  const errors = session.errors.splice(0)
  const lines = [
    ...rows.map((row) => `VAULT_PROCESS ${JSON.stringify({ os: process.platform, obsidian, section, ...row })}`),
    ...errors.map((error) => `VAULT_PROCESS_ERROR ${JSON.stringify({ os: process.platform, section, error })}`),
    ...tally(section, rows).map((line) => `VAULT_PROCESS_SUM ${process.platform} ${obsidian} | ${line}`),
  ]
  console.log(lines.join("\n"))
  await testInfo.attach(`vault-process-${section}`, { body: lines.join("\n"), contentType: "text/plain" })
  expect(rows.length, "measurements taken").toBeGreaterThan(0)
}

test.describe("Measure what vault.process does", () => {
  test.setTimeout(300_000)

  const plans: Array<[title: string, plan: Plan]> = [
    ["which content the callback gets after another write", { section: "newest", times: TIMES, sizes: [SMALL, MONTH] }],
    ["what stays when the callback throws", { section: "throw", times: TIMES, sizes: [SMALL, MONTH] }],
    ["what happens when the callback returns the same text", { section: "same", times: TIMES, sizes: [SMALL, MONTH] }],
    ["whether two at once keep both changes", { section: "together", times: TIMES, sizes: [SMALL, MONTH] }],
    ["which side stays when another program writes in between", { section: "outside", times: TIMES, sizes: [MONTH, LARGE] }],
    ["what it does with an empty or missing file", { section: "empty", times: TIMES, sizes: [SMALL] }],
  ]
  for (const [title, plan] of plans) {
    test(title, async ({ obsidian }, testInfo) => {
      await reindexVault(obsidian.page)
      // The list merges day state files it sees change; these are none of its own.
      await obsidian.page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
      const rows = await obsidian.page.evaluate(measureInPage, plan)
      if (plan.section === "newest") rows.push(...(await measureFromRunner(obsidian.page, obsidian.vaultDir)))
      await report(obsidian, testInfo, plan.section, rows)
    })
  }
})
