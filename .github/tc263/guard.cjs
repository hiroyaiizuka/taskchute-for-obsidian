const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const names = new Set(['summary.md','dom-check.txt','versions.txt','build.txt','selection.json','events.jsonl','result.json','rename.jsonl'])
const pictures = ['settings.png','hidden.png','shown.png']
function safe(text) {
  const value = text.normalize('NFKC').replace(/\\+/g,'/').replace(/%2f/ig,'/')
  const sensitive = [
    /\/(?:Users|home|root|tmp|private|var|Volumes|opt|mnt|Applications|runner|workspaces)\//i,
    /[a-z]:\/|~\/|file:\/\//i, /[\w.+-]+\s*@\s*[\w.-]+\.[a-z]{2,}/i,
    /(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|AKIA|ASIA|AIza|glpat-|npm_)[\w-]{10,}/i,
    /-----BEGIN [^-]*PRIVATE KEY|ssh-(?:rsa|ed25519)\s|Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+/i,
    /(?:token|secret|password|api[_-]?key|authorization)["' ]*[:=]\s*["']?[^\s,}]+/i,
  ]
  return !sensitive.some(pattern => pattern.test(value))
}
function scan(dir, images) {
  if (!fs.lstatSync(dir).isDirectory()) throw Error()
  const files = fs.readdirSync(dir)
  if (files.some(n => !images && n === 'dom-check.txt')) throw Error()
  if (!files.includes('versions.txt') || !files.includes('selection.json')) throw Error()
  for (const file of files) {
    const name = path.join(dir,file)
    const stat = fs.lstatSync(name)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 5000000) throw Error()
    if (pictures.includes(file) && images) {
      const bytes = fs.readFileSync(name)
      if (bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
          bytes.subarray(-8).toString('hex') !== '49454e44ae426082') throw Error()
      const text = execFileSync('tesseract',[name,'stdout','-l','eng','--psm','11'],{encoding:'utf8',stdio:['ignore','pipe','pipe']})
      if (!text.trim() || !safe(text) || !safe((bytes.toString('latin1').match(/[ -~]{8,}/g) || []).join(' '))) throw Error()
    } else if (!names.has(file) || !safe(fs.readFileSync(name,'utf8'))) throw Error()
  }
  if (images && (!files.includes('dom-check.txt') || pictures.some(p => !files.includes(p)))) throw Error()
}
if (require.main === module) {
  try {
    if (process.argv[2] === '--dom') {
      const text = fs.readFileSync(process.argv[3], 'utf8')
      if (!safe(text) || !['Show the comment button on projects','Show comments in the task list','Comments for the day'].every(t => text.includes(t))) throw Error()
    } else scan(process.argv[2],process.env.GROUP === 'images')
  }
  catch { console.error('Evidence rejected. No upload.'); process.exitCode = 1 }
}
module.exports = { safe,scan }
