import fs from "node:fs"
import path from "node:path"
import { test, type Page } from "@playwright/test"

// Reproduction only (branch ci/lev-repro-428map, not for a release).

const PROOF = process.env.REPRO_PROOF ?? path.join(process.cwd(), "e2e-results", "repro")

export interface Outcome {
  /** "bug": what the test is about happened. "ok": it did not. */
  result: "bug" | "ok"
  /** The order a person already gets right: "ok" shows that the test itself works. */
  isControl?: true
  [detail: string]: unknown
}

/** One line for each time a test got to its end, so that a test that broke on the way counts as nothing. */
export function record(outcome: Outcome): void {
  const { title, repeatEachIndex } = test.info()
  fs.mkdirSync(PROOF, { recursive: true })
  const line = JSON.stringify({ version: process.env.REPRO_VERSION ?? "", test: title, round: repeatEachIndex + 1, ...outcome })
  fs.appendFileSync(path.join(PROOF, "outcomes.jsonl"), `${line}\n`)
}

/** Pictures of the first round only. */
export async function picture(page: Page, name: string): Promise<void> {
  if (test.info().repeatEachIndex > 0) return
  fs.mkdirSync(PROOF, { recursive: true })
  await page.screenshot({ path: path.join(PROOF, `${name}.png`) })
}
