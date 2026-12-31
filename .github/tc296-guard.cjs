const fs = require("node:fs")
const path = require("node:path")
const { execFileSync } = require("node:child_process")

const allowedFiles = new Set([
  "versions.txt",
  "playwright-summary.json",
  "before-rename.png",
  "after-rename.png",
  "held-replaced.png",
])

function rule(text) {
  const value = text.normalize("NFKC").replace(/\\+/g, "/").replace(/%2f/gi, "/")
  const sensitive = [
    /\/(?:Users|home|root|tmp|private|var|Volumes|opt|mnt|Applications|runner|workspaces)\//i,
    /[a-z]:\/|~\/|file:\/\//i,
    /[\w.+-]+\s*@\s*[\w.-]+\.[a-z]{2,}/i,
    /(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|AKIA|ASIA|AIza|glpat-|npm_)[\w-]{10,}/i,
    /-----BEGIN [^-]*PRIVATE KEY|ssh-(?:rsa|ed25519)\s|Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+/i,
    /(?:token|secret|password|api[_-]?key|authorization)["' ]*[:=]\s*["']?[^\s,}]+/i,
  ]
  return sensitive.findIndex((pattern) => pattern.test(value)) + 1
}

function inspect(text, label) {
  const id = rule(text)
  if (id) {
    const err = new Error(`Sensitive pattern rule ${id} matched in ${label}`)
    err.rule = id
    throw err
  }
}

function main() {
  const dir = process.argv[2]
  if (!dir || !fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) {
    throw new Error("Missing target directory")
  }
  const files = fs.readdirSync(dir)
  if (!files.includes("versions.txt") || !files.includes("playwright-summary.json")) {
    throw new Error("Missing required versions.txt or playwright-summary.json")
  }
  for (const file of files) {
    if (!allowedFiles.has(file)) {
      throw new Error(`Unexpected file in output: ${file}`)
    }
    const full = path.join(dir, file)
    const stat = fs.lstatSync(full)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size < 16 || stat.size > 5_000_000) {
      throw new Error(`Invalid file stat for ${file}`)
    }
    if (file.endsWith(".png")) {
      const bytes = fs.readFileSync(full)
      if (
        bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
        bytes.subarray(-8).toString("hex") !== "49454e44ae426082"
      ) {
        throw new Error(`Invalid PNG header/footer in ${file}`)
      }
      const ocr = execFileSync("tesseract", [full, "stdout", "-l", "eng", "--psm", "11"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      })
      if (!ocr.trim()) {
        throw new Error(`Empty OCR text in ${file}`)
      }
      inspect(ocr, `${file}:ocr`)
      inspect((bytes.toString("latin1").match(/[ -~]{8,}/g) || []).join(" "), `${file}:strings`)
    } else {
      inspect(fs.readFileSync(full, "utf8"), file)
    }
  }
}

try {
  main()
  console.log("Evidence guard passed.")
} catch (error) {
  console.error("Evidence rejected.", error.message || "No upload.")
  process.exitCode = 1
}
