import fs from "node:fs"
import type { Reporter, TestCase, TestResult, TestStep } from "@playwright/test/reporter"

// Measuring only: when each step of a test began and ended, next to the events of recorder.ts.
export default class StepReporter implements Reporter {
  private write(line: Record<string, unknown>): void {
    const file = process.env.LEV749_EVENTS
    if (file) fs.appendFileSync(file, `${JSON.stringify({ cell: process.env.LEV749_CELL, ...line })}\n`)
  }

  onStepEnd(_test: TestCase, _result: TestResult, step: TestStep): void {
    this.write({
      at: step.startTime.getTime(), kind: "step", ms: step.duration, title: step.title,
      line: step.location?.line, file: step.location?.file.split("/").pop(),
    })
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    this.write({
      at: Date.now(), kind: "result", status: result.status, title: test.title, line: test.location.line,
      repeat: test.repeatEachIndex, began: result.startTime.getTime(), errors: result.errors.map((e) => e.message?.slice(0, 600)),
    })
  }
}
