const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const names = new Set(['dom-check.txt','versions.txt','events.jsonl','results.json'])
const pictures = ['draft.png','posted.png']
function rule(text) {
  const value = text.normalize('NFKC').replace(/\\+/g,'/').replace(/%2f/ig,'/')
  const sensitive = [
    /\/(?:Users|home|root|tmp|private|var|Volumes|opt|mnt|Applications|runner|workspaces)\//i,
    /[a-z]:\/|~\/|file:\/\//i, /[\w.+-]+\s*@\s*[\w.-]+\.[a-z]{2,}/i,
    /(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|AKIA|ASIA|AIza|glpat-|npm_)[\w-]{10,}/i,
    /-----BEGIN [^-]*PRIVATE KEY|ssh-(?:rsa|ed25519)\s|Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+/i,
    /(?:token|secret|password|api[_-]?key|authorization)["' ]*[:=]\s*["']?[^\s,}]+/i,
  ]
  return sensitive.findIndex(pattern => pattern.test(value)) + 1
}
function safe(text) { return rule(text) === 0 }
function inspect(text) {
  const id = rule(text)
  if (id) throw Object.assign(Error(), { rule: id })
}
function scan(dir, images, screenshots = false) {
  if (!fs.lstatSync(dir).isDirectory()) throw Error()
  const files = fs.readdirSync(dir)
  if (files.some(n => !images && n === 'dom-check.txt')) throw Error()
  if (!files.includes('versions.txt') || !files.includes('events.jsonl')) throw Error()
  for (const file of files) {
    const name = path.join(dir,file)
    const stat = fs.lstatSync(name)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 5000000) throw Error()
    if ((pictures.includes(file) && images) || (screenshots && /^[A-Za-z0-9][A-Za-z0-9_.-]*\.png$/.test(file))) {
      const bytes = fs.readFileSync(name)
      if (bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
          bytes.subarray(-8).toString('hex') !== '49454e44ae426082') throw Error()
      const text = execFileSync('tesseract',[name,'stdout','-l','eng','--psm','11'],{encoding:'utf8',stdio:['ignore','pipe','pipe']})
      if (!text.trim()) throw Error()
      inspect(text)
      inspect((bytes.toString('latin1').match(/[ -~]{8,}/g) || []).join(' '))
    } else {
      if (!names.has(file)) throw Error()
      inspect(fs.readFileSync(name,'utf8'))
    }
  }
  if (images && (!files.includes('dom-check.txt') || pictures.some(p => !files.includes(p)))) throw Error()
}
if (require.main === module) {
  try {
    const images = process.env.TC_GROUP === 'comments-linux' &&
      (process.env.RUN_OUTCOME !== 'failure' || fs.existsSync(path.join(process.argv[2], 'dom-check.txt')))
    const screenshots = /^(full|two-tabs)-(candidate|development)$/.test(process.env.TC_GROUP)
    scan(process.argv[2], images, screenshots)
    if (images) {
      const dom = fs.readFileSync(path.join(process.argv[2], 'dom-check.txt'), 'utf8')
      if (!dom.includes('Finish the outline before lunch') || !dom.includes('not been added yet')) throw Error()
    }
  }
  catch (error) { console.error('Evidence rejected. Rule ' + (error.rule ?? 0) + '. No upload.'); process.exitCode = 1 }
}
module.exports = { safe,scan,rule }
