// in-one-piece.mjs <fakeAgent.ts>: what the fake AI says at one moment leaves it in one write.
import { readFileSync, writeFileSync } from 'node:fs'

const [, , file] = process.argv
const before = 'const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n")'
const after = `let unsaid = ""
const send = (message) => {
  if (!unsaid) setImmediate(() => { process.stdout.write(unsaid); unsaid = "" })
  unsaid += JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n"
}`
const source = readFileSync(file, 'utf8')
if (source.split(before).length !== 2) throw new Error(`${file}: the fake AI writes in another way now`)
writeFileSync(file, source.replace(before, () => after))
