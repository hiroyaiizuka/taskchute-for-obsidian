// Records, as it happens, which step each Obsidian error came in, from where,
// and of what kind. It never decides whether a test passes. The evidence is
// public, so only masked text and bare file names are written.
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { ConsoleMessage, Page } from "@playwright/test"

interface Place { file: string; line: number | null; column: number | null }
/** Zero-based, the way DevTools reports it. */
interface Reported { url: string; lineNumber: number; columnNumber: number }
interface Seen {
  api: "console" | "pageerror" | "log"
  message: string
  /** The window's own clock, in ms, where it is known. */
  pageTime: number | null
  location: Reported | null
  /** The calls DevTools listed; without them they are read out of the message. */
  calls?: Reported[]
}

const steps: { name: string; start: number }[] = []
let windows = 0
let written = 0

const iso = (ms: number) => new Date(ms).toISOString()
const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12)

function append(name: string, data: object): void {
  fs.appendFileSync(path.join(process.env.TC_EVIDENCE!, name), JSON.stringify(data) + "\n")
}

function endStep(now: number): void {
  const last = steps.at(-1)
  if (last) append("steps.jsonl", { step: last.name, event: "end", time: iso(now) })
}

export function step(name: string): void {
  const now = Date.now()
  endStep(now)
  steps.push({ name, start: now })
  append("steps.jsonl", { step: name, event: "start", time: iso(now) })
}

export function openingWindow(): void {
  windows++
  step(windows === 1 ? "boot" : "restart:boot")
}

/** A step of starting a window, told apart from the same one after a restart. */
export function startingStep(name: string): void {
  step(windows === 1 ? name : `restart:${name}`)
}

export function closingWindow(): void {
  step(windows === 1 ? "close-first-window" : "cleanup:close-window")
}

/** After the last window closed: what the test's own list held, to check the record against. */
export function finish(sessionErrors: number): void {
  endStep(Date.now())
  fs.writeFileSync(path.join(process.env.TC_EVIDENCE!, "session-errors.txt"), String(sessionErrors))
}

function mask(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>)]+/gi, "<url>")
    .replace(/"[^"]*"|`[^`]*`|“[^”]*”|「[^」]*」|(?<!\w)'.*?'(?!\w)/g, "<quoted>")
    .replace(/\S+@\S+/g, "<address>")
    .replace(/\b[\w-]*(?:token|key|secret|password|authorization)\s*[:=]\s*(?:bearer\s+)?\S+|\bbearer\s+\S+/gi, "<secret>")
    .replace(/(?:[A-Za-z]:)?[^\s<>"'`():,]*[\\/][^\s<>"'`():,]+/g, "<path>")
    .replace(/[A-Za-z0-9_+=-]{20,}/g, "<id>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
}

function fileName(raw: string): string {
  if (raw === "" || raw === "<anonymous>" || /^plugin:[\w-]+$/.test(raw)) return raw
  const tail = (text: string) => (text.split(/[\\/]/).pop() ?? "").replace(/[A-Za-z0-9_+=-]{20,}/g, "<id>")
  try {
    const url = new URL(raw)
    if (url.protocol === "blob:" || url.protocol === "data:") return url.protocol
    const last = tail(decodeURIComponent(url.pathname))
    return /^(https?|wss?):$/.test(url.protocol) || !last ? `${url.host}/${last}` : last
  } catch {
    return tail(raw.split(/[?#]/)[0])
  }
}

function place(at: Reported): Place {
  return { file: fileName(at.url), line: at.lineNumber + 1, column: at.columnNumber + 1 }
}

const STACK_LINE = /^\s+at\s/

function stackCalls(message: string): Place[] {
  return message.split("\n").filter((line) => STACK_LINE.test(line)).map((line) => {
    // "at name (file:1:2)", "at file:1:2", "at eval (eval at name (…), file:1:2)"
    const call = line.trim().replace(/\)$/, "").split(/ \(|, |^at (?:async )?/).pop() ?? ""
    const found = /^(.*):(\d+):(\d+)$/.exec(call)
    return found
      ? { file: fileName(found[1]), line: Number(found[2]), column: Number(found[3]) }
      : { file: fileName(call), line: null, column: null }
  })
}

const SYSTEM_CODES = new Set([...Object.keys(os.constants.errno), "ENOTFOUND", "EAI_AGAIN"])

function kindOf(head: string): string {
  const kinds = [
    /\b([A-Z]\w*(?:Error|Exception)|Error)\s*(?::|$)/.exec(head)?.[1],
    /\bnet::ERR_\w+/.exec(head)?.[0],
    /\bstatus of (\d{3})\b/.exec(head)?.[1].replace(/^/, "HTTP "),
    head.match(/\bE[A-Z][A-Z0-9_]+\b/g)?.find((word) => SYSTEM_CODES.has(word)),
    /Content Security Policy/i.test(head) ? "CSP" : undefined,
  ].filter(Boolean)
  return kinds.join(" + ") || "other"
}

function record(file: string, seen: Seen, extra: object): void {
  const now = Date.now()
  const current = steps.at(-1) ?? { name: "before-boot", start: now }
  const { pageTime, message } = seen
  // The words without the call lines, which are in `source` and differ from build to build.
  const head = message.split("\n").filter((line) => !STACK_LINE.test(line)).join("\n")
  const masked = mask(head)
  const request = /^Failed to load resource|\bnet::ERR_/.test(head)
  const location = seen.location && place(seen.location)
  append(file, {
    ...extra,
    window: windows > 1 ? "restart" : "first",
    step: current.name,
    at: {
      time: iso(now),
      stepMs: now - current.start,
      pageTime: pageTime === null ? null : iso(pageTime),
      pageStep: pageTime === null ? null : steps.filter(({ start }) => start <= pageTime).at(-1)?.name ?? "before-boot",
    },
    api: seen.api,
    source: {
      // A failed request names what was asked for, not a line of code.
      location: location && request ? { ...location, line: null, column: null } : location,
      stack: seen.calls?.map(place) ?? stackCalls(message),
    },
    kind: kindOf(head),
    text: masked.slice(0, 160),
    sha256: digest(head),
    maskedSha256: digest(masked),
  })
}

/** Never throws into the page's listeners: a line that is missing shows up in the count. */
function recordCounted(seen: Seen): void {
  try {
    record("errors.jsonl", seen, { n: written + 1 })
    written++
  } catch {
    // tc263.errors.check.cjs reports the difference.
  }
}

export function recordConsole(message: ConsoleMessage): void {
  const { url, line, column } = message.location()
  recordCounted({
    api: "console",
    message: message.text(),
    pageTime: message.timestamp(),
    location: { url, lineNumber: line, columnNumber: column },
  })
}

export function recordPageError(error: Error): void {
  recordCounted({
    api: "pageerror",
    message: error.stack || `${error.name}: ${error.message}`,
    pageTime: null,
    location: null,
  })
}

/**
 * The same errors as DevTools itself reports them, in a file of their own:
 * Playwright drops an uncaught error's time and the calls behind a plain
 * console.error. It also repeats what the window logged before anyone listened.
 */
export async function watchDevTools(page: Page): Promise<void> {
  const save = (seen: Seen) => {
    try {
      record("devtools.jsonl", seen, {})
    } catch {
      // The counted record does not depend on this one.
    }
  }
  try {
    const devtools = await page.context().newCDPSession(page)
    devtools.on("Runtime.consoleAPICalled", ({ type, args, stackTrace, timestamp }) => {
      if (type !== "error") return
      const message = args.map((arg) => String(arg.value ?? arg.description ?? arg.unserializableValue ?? "")).join(" ")
      const calls = stackTrace?.callFrames
      save({ api: "console", message, pageTime: timestamp, location: calls?.[0] ?? null, calls })
    })
    devtools.on("Runtime.exceptionThrown", ({ timestamp, exceptionDetails: { exception, text, stackTrace, ...at } }) => {
      const message = exception?.description ?? `${text} ${String(exception?.value ?? "")}`
      const calls = stackTrace?.callFrames
      const thrownAt = { url: at.url ?? "", lineNumber: at.lineNumber, columnNumber: at.columnNumber }
      save({ api: "pageerror", message, pageTime: timestamp, location: calls?.[0] ?? thrownAt, calls })
    })
    devtools.on("Log.entryAdded", ({ entry }) => {
      if (entry.level !== "error") return
      const location = { url: entry.url ?? "", lineNumber: entry.lineNumber ?? 0, columnNumber: 0 }
      save({ api: "log", message: entry.text, pageTime: entry.timestamp, location, calls: entry.stackTrace?.callFrames })
    })
    await devtools.send("Runtime.enable")
    await devtools.send("Log.enable")
    append("devtools.jsonl", { watching: true, time: iso(Date.now()) })
  } catch {
    append("devtools.jsonl", { watching: false, time: iso(Date.now()) })
  }
}
