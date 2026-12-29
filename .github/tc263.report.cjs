const fs = require("node:fs")
const path = require("node:path")
const classify = require("./tc263.classify.cjs")
module.exports = class {
  rows = []
  errors = 0
  steps = []
  onStepEnd(test, result, step) {
    const loc = step.location
    if (step.category !== "pw:api" || !loc?.file.endsWith("/project-comments.spec.ts")) return
    this.steps.push({line:loc.line, at:step.startTime.getTime(), duration:step.duration, failed:!!step.error,
      error:step.error && classify(step.error)})
  }
  onError() { this.errors++ }
  onTestEnd(test,result) {
    const row = {
      line:test.location.line, worker:result.workerIndex, status:result.status, retry:result.retry,
      errors:result.errors.map(e=>({
        ...classify(e),
        illegal:(e.message?.match(/illegal access/gi) || []).length,
        fixture:e.message?.includes("console errors / uncaught exceptions in Obsidian") || false,
        line:e.location?.line,
      })),
    }
    if (result.status !== "passed") row.diagnostic = this.steps.filter(step => step.failed)
    this.rows.push(row)
  }
  onEnd(result) {
    fs.writeFileSync(path.join(process.env.TC_EVIDENCE,"results.json"),
      JSON.stringify({status:result.status,errors:this.errors,rows:this.rows,steps:this.steps},null,2))
  }
}
