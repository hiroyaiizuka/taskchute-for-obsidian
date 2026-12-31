const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { execFileSync } = require("node:child_process")

const [output, ...specs] = process.argv.slice(2)
const { HOME, TC303_MODE: mode, TC303_ASSETS: frames } = process.env
const base = mode === "base"
const report = JSON.parse(fs.readFileSync(path.join(HOME, "results.json"), "utf8"))
const counts = new Map(specs.map(file => [file, 0]))

function checkSuite(suite) {
  for (const spec of suite.specs) {
    const file = `specs/${spec.file}`
    assert(counts.has(file))
    for (const test of spec.tests) {
      assert.equal(test.status, "expected")
      assert.equal(test.results.length, 1)
      const [result] = test.results
      assert.equal(result.status, base ? "failed" : "passed")
      if (base) assert.match(result.error.message, /TC303 draft after the failed save/)
      counts.set(file, counts.get(file) + 1)
    }
  }
  for (const child of suite.suites ?? []) checkSuite(child)
}

assert.equal(report.errors.length, 0)
for (const suite of report.suites) checkSuite(suite)
assert.equal(counts.get("specs/today/tc303-comment-failure.spec.ts"), 2)
for (const count of counts.values()) assert(count > 0)

function inspect(text) {
  const value = text.normalize("NFKC").replace(/\\+/g, "/").replace(/%2f/gi, "/")
  const sensitive = [
    /\/(?:Users|home|root|tmp|private|var|Volumes|opt|mnt|Applications|runner|workspaces)\//i,
    /[a-z]:\/|~\/|file:\/\//i,
    /[\w.+-]+\s*@\s*[\w.-]+\.[a-z]{2,}/i,
    /(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|AKIA|ASIA|AIza|glpat-|npm_)[\w-]{10,}/i,
    /-----BEGIN [^-]*PRIVATE KEY|ssh-(?:rsa|ed25519)\s|Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+/i,
    /(?:token|secret|password|api[_-]?key|authorization)["' ]*[:=]\s*["']?[^\s,}]+/i,
  ]
  if (sensitive.some(pattern => pattern.test(value))) throw new Error("Sensitive evidence rejected")
}

fs.mkdirSync(output)
const versions = fs.readFileSync(path.join(HOME, "versions.txt"), "utf8")
inspect(versions)
fs.writeFileSync(path.join(output, "versions.txt"), versions)
const summary = {
  mode,
  outcome: base ? "expected failure: no notice and empty input after both routes" : "passed",
  files: Object.fromEntries(counts),
}
fs.writeFileSync(path.join(output, "summary.json"), JSON.stringify(summary, null, 2) + "\n")
console.log(summary)

for (const route of ["reload", "change-day"]) {
  const steps = ["01-empty", "01-typing", "02-typed", "03-failed", "05-returned"]
  if (route === "change-day") steps.push("04-tomorrow")
  if (!base) steps.push("06-retry", "07-saved", "08-reread")
  for (const step of steps) {
    const name = `${route}-${step}.png`
    const file = path.join(frames, name)
    const stat = fs.lstatSync(file)
    assert(stat.isFile() && stat.nlink === 1 && stat.size > 16 && stat.size < 5_000_000)
    const png = fs.readFileSync(file)
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
    assert.equal(png.subarray(-8).toString("hex"), "49454e44ae426082")
    const ocr = execFileSync("tesseract", [file, "stdout", "-l", "eng", "--psm", "11"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    })
    assert(ocr.trim().length > 0)
    inspect(ocr)
    inspect((png.toString("latin1").match(/[ -~]{8,}/g) ?? []).join(" "))
    fs.writeFileSync(path.join(output, name), png)
  }
}
