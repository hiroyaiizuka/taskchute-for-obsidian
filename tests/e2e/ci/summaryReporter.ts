import fs from "node:fs"
import path from "node:path"
import { stripVTControlCharacters } from "node:util"
import type { FullResult, Reporter, Suite, TestCase, TestError, TestResult } from "@playwright/test/reporter"
import { REPO_ROOT } from "../obsidian/paths"

/**
 * Turns one run of the suite into what a pull request needs (see
 * .github/workflows/obsidian-e2e.yml), under e2e-results/ci/:
 *
 * - results.json: every test with its spec, title and outcome, for scripts.
 * - failures/<n>-<title>/: the attachments of a failed test (screenshot,
 *   console, error-context.md). Only attachments, never the vault or the home.
 * - obsidian-e2e-failures.html: the same on one page, to open in a browser.
 * - the job summary: counts, and the failed tests by name.
 *
 * The status it writes is the one the workflow goes by. A run that lacks a
 * shard, or in which no test passed, is a failed one.
 */
const OUT_DIR = path.join(REPO_ROOT, "e2e-results", "ci")
/** Keeps the summary to one screen; the artifacts hold every failure. */
const MAX_FAILURES_IN_SUMMARY = 20

type Outcome = "passed" | "failed" | "flaky" | "skipped" | "notRun"

interface TestRecord {
  /** Path from the repository root, as `npm run test:e2e -- <spec>` takes it. */
  spec: string
  line: number
  /** The describe titles and the test's own. */
  titlePath: string[]
  outcome: Outcome
  durationMs: number
  skipReason?: string
  error?: string
  /** Attachments of a failure, relative to this file. */
  files?: string[]
}

function outcomeOf(test: TestCase): Outcome {
  // Playwright calls the test that was running when the run was stopped
  // "skipped". When the time ran out, it has a start and no end: duration -1.
  if (test.results.some(({ status, duration }) => status === "interrupted" || duration < 0)) return "failed"
  switch (test.outcome()) {
    case "expected":
      return "passed"
    case "unexpected":
      return "failed"
    case "flaky":
      return "flaky"
    case "skipped":
      // Playwright also calls a test "skipped" when the run ended before it.
      return test.results.length > 0 && test.expectedStatus === "skipped" ? "skipped" : "notRun"
  }
}

function errorText(error: TestError): string {
  return stripVTControlCharacters(error.message ?? error.value ?? "unknown error")
}

function slug(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 60)
}

const EXTENSIONS: Record<string, string> = { "image/png": ".png", "text/plain": ".txt", "text/markdown": ".md" }

function saveAttachments(attachments: TestResult["attachments"], folder: string): string[] {
  const dir = path.join(OUT_DIR, "failures", folder)
  return attachments.flatMap(({ name, contentType, path: source, body }, index) => {
    const content = body ?? (source && fs.existsSync(source) ? fs.readFileSync(source) : undefined)
    // The fixture attaches an empty screenshot when the window is already gone.
    if (!content?.length) return []
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${index + 1}-${slug(name)}${EXTENSIONS[contentType] ?? ""}`)
    fs.writeFileSync(file, content)
    return [path.relative(OUT_DIR, file)]
  })
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function failuresPage(failures: TestRecord[]): string {
  const sections = failures.map((test) => {
    const files = (test.files ?? []).map((file) => {
      const content = fs.readFileSync(path.join(OUT_DIR, file))
      const name = escapeHtml(path.basename(file))
      return file.endsWith(".png")
        ? `<img alt="${name}" src="data:image/png;base64,${content.toString("base64")}">`
        : `<details><summary>${name}</summary><pre>${escapeHtml(content.toString("utf8"))}</pre></details>`
    })
    return [
      `<h2>${escapeHtml(test.titlePath.join(" › "))}</h2>`,
      `<p>${escapeHtml(test.spec)}:${test.line}</p>`,
      `<pre>${escapeHtml(test.error ?? "")}</pre>`,
      ...files,
    ].join("\n")
  })
  return [
    `<!doctype html><meta charset="utf-8"><title>Obsidian E2E failures</title>`,
    `<style>body{font:14px sans-serif;margin:2em}img{max-width:100%;border:1px solid #999}pre{white-space:pre-wrap;background:#f4f4f4;padding:1em}</style>`,
    sections.join("\n<hr>\n"),
  ].join("\n")
}

/**
 * One line of a Markdown table cell or list item. Written as entities, the
 * characters that make HTML, links, images and code are only characters.
 */
function cell(text: string): string {
  const line = text.split("\n")[0].slice(0, 200)
  return line.replace(/[&<>"|\\`*_~[\]!:#]|(?<=www)\./gi, (char) => `&#${char.charCodeAt(0)};`)
}

/** What failed and what was expected; Playwright's call log stays in the page of failures. */
function shortError(error = ""): string {
  return error.split("\n").filter((line) => line.trim()).slice(0, 4).map(cell).join("<br>")
}

function summary(tests: TestRecord[], failures: TestRecord[], outsideTests: string[], passed: boolean): string {
  const count = (outcome: Outcome) => tests.filter((test) => test.outcome === outcome).length
  const name = (test: TestRecord) => cell(test.titlePath.join(" › "))
  const lines = [
    `## ${passed ? "✅" : "❌"} Obsidian E2E`,
    "",
    "| Passed | Failed | Flaky | Skipped | Did not run |",
    "| --- | --- | --- | --- | --- |",
    `| ${count("passed")} | ${count("failed")} | ${count("flaky")} | ${count("skipped")} | ${count("notRun")} |`,
    "",
  ]
  if (failures.length > 0) {
    lines.push("| Failed test | Error |", "| --- | --- |")
    for (const test of failures.slice(0, MAX_FAILURES_IN_SUMMARY)) {
      lines.push(`| ${name(test)}<br><code>${cell(test.spec)}:${test.line}</code> | ${shortError(test.error)} |`)
    }
    const more = failures.length - MAX_FAILURES_IN_SUMMARY
    if (more > 0) lines.push(`| … and ${more} more | |`)
    lines.push("")
  }
  for (const error of outsideTests) lines.push(`- Outside a test: ${cell(error)}`)
  const skipped = tests.filter((test) => test.outcome === "skipped")
  if (skipped.length > 0) {
    lines.push("", `<details><summary>Skipped (${skipped.length})</summary>`, "")
    for (const test of skipped) lines.push(`- ${name(test)}: ${cell(test.skipReason ?? "no reason given")}`)
    lines.push("", "</details>")
  }
  return `${lines.join("\n")}\n\n`
}

export default class SummaryReporter implements Reporter {
  private suite: Suite | undefined
  private readonly outsideTests: string[] = []

  onBegin(_config: unknown, suite: Suite): void {
    this.suite = suite
  }

  onError(error: TestError): void {
    this.outsideTests.push(errorText(error))
  }

  onEnd(result: FullResult): void {
    fs.rmSync(OUT_DIR, { recursive: true, force: true })
    fs.mkdirSync(OUT_DIR, { recursive: true })

    const failures: TestRecord[] = []
    const tests = (this.suite?.allTests() ?? []).map((test) => {
      const record: TestRecord = {
        spec: path.relative(REPO_ROOT, test.location.file),
        line: test.location.line,
        // The first three are the root, the project and the file.
        titlePath: test.titlePath().slice(3),
        outcome: outcomeOf(test),
        durationMs: Math.max(0, test.results.at(-1)?.duration ?? 0),
        skipReason: test.annotations.find(({ type }) => type === "skip" || type === "fixme")?.description,
      }
      if (record.outcome === "failed" || record.outcome === "flaky") {
        const failed = test.results.find(({ errors }) => errors.length > 0) ?? test.results.at(-1)
        failures.push(record)
        record.error = failed?.errors.map(errorText).join("\n\n") || "Still running when the run was stopped"
        record.files = saveAttachments(failed?.attachments ?? [], `${failures.length}-${slug(test.title)}`)
      }
      return record
    })

    const { SHARDS, SHARDS_FOUND } = process.env
    if (SHARDS_FOUND !== SHARDS) {
      this.outsideTests.push(`Only ${SHARDS_FOUND} of ${SHARDS} shards left results. The others are missing here.`)
    }
    if (!tests.some(({ outcome }) => outcome === "passed" || outcome === "flaky")) {
      this.outsideTests.push("No test passed.")
    }
    const status = result.status === "passed" && this.outsideTests.length > 0 ? "failed" : result.status

    fs.writeFileSync(
      path.join(OUT_DIR, "results.json"),
      JSON.stringify({ commit: process.env.E2E_COMMIT, status, outsideTests: this.outsideTests, tests }, null, 2),
    )
    if (failures.length > 0) {
      fs.writeFileSync(path.join(OUT_DIR, "obsidian-e2e-failures.html"), failuresPage(failures))
    }
    const text = summary(tests, failures, this.outsideTests, status === "passed")
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
    console.log(text)
  }
}
