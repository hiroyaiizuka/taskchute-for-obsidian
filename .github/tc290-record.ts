// Copied into the disposable product tree as tests/e2e/obsidian/record.ts.
// The output is a public artifact: every message is masked before it is written.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { ConsoleMessage, Page } from "@playwright/test"

type Window = "first" | "restart"
interface Frame { fn: string | null; file: string | null; line: number; column: number }
interface Step { event: "start" | "end"; case: string; window: Window; step: string; ms: number }

const dir = process.env.TC290_DIR!
const stepsFile = path.join(dir, "steps.jsonl")
const errorsFile = path.join(dir, "errors.jsonl")
const at = { case: "none", window: "first" as Window }

const append = (file: string, data: object) => fs.appendFileSync(file, JSON.stringify(data) + "\n")
const lines = <T>(file: string): T[] =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as T) : []

/** steps.jsonl is the only state: the page appends to it too, from inside one evaluate(). */
const steps = () => lines<Step>(stepsFile).filter(s => s.case === at.case)

export function begin(name: string): void {
  at.case = name
  at.window = "first"
}

export function enter(window: Window): void {
  at.window = window
}

export const position = () => ({ file: stepsFile, ...at })

export function mark(step: string | null): void {
  const ms = Date.now()
  const time = new Date(ms).toISOString()
  const last = steps().filter(s => s.event === "start" || s.event === "end").at(-1)
  if (last?.event === "start") append(stepsFile, { ...last, event: "end", time, ms })
  if (step) append(stepsFile, { event: "start", ...at, step, time, ms })
}

function stepAt(ms: number): Step | undefined {
  const starts = steps().filter(s => s.event === "start")
  return starts.filter(s => s.ms <= ms).at(-1) ?? starts[0]
}

const sha12 = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12)
const maskIds = (text: string) =>
  text.replace(/(?=[\w+=-]*\d)(?=[\w+=-]*[A-Za-z])[\w+=-]{12,}|[\w+=-]{24,}/g, "<id>")

export function mask(raw: string): string {
  const message = raw.replace(/\x1b\[[0-9;]*m/g, "").split(/\n\s+at /)[0]
  return maskIds(message
    .replace(/\b[a-z][\w+.-]*:\/\/[^\s'"`)]+/gi, "<url>")
    .replace(/(?<!\w)(['"`])[\s\S]*?\1(?!\w)/g, "<q>")
    .replace(/[^\s'"`:()]*[\\/][^\s'"`:()]*/g, "<path>")
    .replace(/[^\s@]+@[^\s@]+/g, "<mail>")
    .replace(/(\w*(?:key|token|secret|password|authorization)\s*[=:]\s*(?:bearer\s+)?|\bbearer\s+)\S+/gi, "$1<secret>"))
    .replace(/\d+/g, "<n>").replace(/\s+/g, " ").trim().slice(0, 160)
}

/** The last part of a path or URL, without its query. */
function baseName(url: string): string | null {
  if (!url) return null
  if (/^(plugin|node):[\w./-]+$/.test(url)) return url
  const name = url.replace(/[?#].*$/, "").split(/[\\/]/).at(-1) ?? ""
  if (!name) return "<root>"
  return /^[\w.@-]+$/.test(name) ? maskIds(name) : "<name>"
}

function remote(url: string) {
  try {
    const { protocol, hostname } = new URL(url)
    return { scheme: protocol, host: hostname, last: /^(data|blob):/.test(protocol) ? null : baseName(url) }
  } catch {
    return { scheme: null, host: null, last: null }
  }
}

function frames(stack: string): Frame[] {
  return stack.split("\n").flatMap(line => {
    const m = line.match(/^\s*at (?:(.*) \()?(.*?):(\d+):(\d+)\)?$/)
    return m ? [{ fn: m[1] ? mask(m[1]) : null, file: baseName(m[2]), line: Number(m[3]), column: Number(m[4]) }] : []
  })
}

function kindOf(text: string): string {
  const http = text.match(/status of (\d{3})/)
  return text.match(/net::ERR_\w+/)?.[0]
    ?? (http ? `HTTP ${http[1]}` : undefined)
    ?? (/Content Security Policy/i.test(text) ? "CSP" : undefined)
    ?? (/CORS policy/i.test(text) ? "CORS" : undefined)
    ?? text.match(/\bE(?:NOENT|EXIST|ACCES|PERM|BUSY|NOTDIR|ISDIR|MFILE|NOTEMPTY|INVAL|PIPE|IO|ROFS|XDEV|CONN\w+|TIMEDOUT|ADDRINUSE|ADDRNOTAVAIL|NOTFOUND|AI_AGAIN|NOTSUP)\b/)?.[0]
    ?? text.match(/\b[A-Z]\w*(?:Error|Exception)\b/)?.[0]
    ?? text.match(/^(?:Uncaught (?:\(in promise\) )?)?(Error)\b/)?.[1]
    ?? "other"
}

/** Names of app and vault files in the message; a path's folders never leave the runner. */
function fileNames(text: string): string[] {
  const found = text.split(/\n\s+at /)[0].match(/[^\s'"`()]*[\\/][^\s'"`()]*/g) ?? []
  const names = found.map(baseName).filter((n): n is string => /\.(json|js|css|md|sock|html|woff2?|png|svg|wasm|map|ldb|log)$/.test(n ?? ""))
  return [...new Set(names)].slice(0, 5)
}

// A stack can carry a port or a temporary path, so the message alone gets a hash too.
const describe = (text: string) => ({
  kind: kindOf(text), text: mask(text), sha12: sha12(text), messageSha12: sha12(text.split(/\n\s+at /)[0]), names: fileNames(text),
})

function write(api: "console" | "pageerror", window: Window, text: string, forKind: string, page: number | null, source: object) {
  const received = Date.now()
  const seen = stepAt(received)
  const step = page === null ? seen : stepAt(page)
  append(errorsFile, {
    n: lines(errorsFile).length + 1, case: at.case, window, step: step?.step ?? null,
    at: {
      time: new Date(page ?? received).toISOString(), page, received,
      sinceStepMs: step ? (page ?? received) - step.ms : null, stepWhenReceived: seen?.step ?? null,
    },
    api, source, ...describe(text), kind: kindOf(forKind),
  })
}

/** A recorder fault must not end the test; the missing line then shows as a count mismatch. */
function guarded(work: () => void): void {
  try {
    work()
  } catch (error) {
    note("record-failed", error)
  }
}

export function note(event: string, error: unknown): void {
  const { message = "", stack = "" } = (error ?? {}) as { message?: string; stack?: string }
  append(stepsFile, { event, ...at, ms: Date.now(), ...describe(message), frames: frames(stack) })
}

const locations = new WeakMap<Error, Frame>()
const place = (l: { url: string; line: number; column: number }): Frame =>
  ({ fn: null, file: baseName(l.url), line: l.line + 1, column: l.column + 1 })

/** Lines and columns are 1-based throughout, as in a stack. */
export function watch(page: Page): void {
  const { window } = at
  page.context().on("weberror", e => guarded(() => { locations.set(e.error(), place(e.location())) }))
  page.on("console", (message: ConsoleMessage) => {
    if (message.type() !== "error") return
    guarded(() => {
      const text = message.text()
      const location = message.location()
      const network = /Failed to load resource|net::ERR_|CORS policy/.test(text)
      write("console", window, text, text, message.timestamp(), {
        location: network ? null : place(location), network: network ? remote(location.url) : null, frames: frames(text),
      })
    })
  })
  page.on("pageerror", error => guarded(() => {
    write("pageerror", window, error.message, `${error.name}: ${error.message}`, null,
      { location: locations.get(error) ?? null, network: null, frames: frames(error.stack ?? "") })
  }))
}

interface CallFrame { functionName: string; url: string; lineNumber: number; columnNumber: number }
interface Trace { callFrames: CallFrame[]; parent?: Trace }
const calls = (trace?: Trace): Frame[] => !trace ? [] : [
  ...trace.callFrames.map(f => ({ ...place({ url: f.url, line: f.lineNumber, column: f.columnNumber }), fn: mask(f.functionName) || null })),
  ...calls(trace.parent),
]

/**
 * A second reading of the same errors from the protocol, for what Playwright drops: who called
 * console.error, who asked for a failed resource, when an exception was thrown, and what was
 * logged before the reload that turns the plugin on. Never counted against session.errors.
 */
export async function watchProtocol(page: Page): Promise<void> {
  const { window } = at
  const attached = Date.now()
  const save = (event: string, ms: number, text: string, more: object) => guarded(() => {
    append(path.join(dir, "protocol.jsonl"), { event, case: at.case, window, ms, step: stepAt(ms)?.step ?? null,
      beforeAttach: ms < attached, ...describe(text), ...more })
  })
  try {
    const cdp = await page.context().newCDPSession(page)
    const requests = new Map<string, object>()
    cdp.on("Network.requestWillBeSent", e => {
      requests.set(e.requestId, { type: e.type, by: e.initiator.type, frames: calls(e.initiator.stack) })
    })
    cdp.on("Runtime.consoleAPICalled", e => {
      if (e.type !== "error" && e.type !== "assert") return
      save("console", e.timestamp, e.args.map(a => String(a.value ?? a.description ?? a.type)).join(" "), { call: calls(e.stackTrace) })
    })
    cdp.on("Runtime.exceptionThrown", ({ timestamp, exceptionDetails: d }) => {
      const text = d.exception?.description ?? `${d.text} ${String(d.exception?.value ?? "")}`
      save("exception", timestamp, text, { frames: frames(text), call: calls(d.stackTrace) })
    })
    cdp.on("Log.entryAdded", ({ entry }) => {
      if (entry.level !== "error") return
      save("log", entry.timestamp, entry.text, { source: entry.source, network: remote(entry.url ?? ""),
        request: requests.get(entry.networkRequestId ?? "") ?? null, call: calls(entry.stackTrace) })
    })
    await Promise.all([cdp.send("Network.enable"), cdp.send("Runtime.enable"), cdp.send("Log.enable")])
  } catch (error) {
    note("protocol-failed", error)
  }
}

export function settle(session: number): void {
  const recorded = lines<{ case: string }>(errorsFile).filter(e => e.case === at.case).length
  append(stepsFile, { event: "counts", ...at, ms: Date.now(), session, recorded, ok: session === recorded })
  if (session !== recorded) {
    fs.appendFileSync(path.join(dir, "result.txt"), `case=${at.case} 記録不備 session=${session} recorded=${recorded}\n`)
  }
}
