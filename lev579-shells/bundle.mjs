// Usage: node bundle.mjs <repo> <out.cjs>   The PTY code of that checkout, as it is.
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const [repo, outfile] = process.argv.slice(2).map((each) => path.resolve(each))
const here = path.dirname(fileURLToPath(import.meta.url))
const esbuild = createRequire(path.join(repo, 'package.json'))('esbuild')
const { readFileSync } = await import('node:fs')
await esbuild.build({
  stdin: { contents: readFileSync(path.join(here, 'entry.ts'), 'utf8'), resolveDir: repo, sourcefile: 'entry.ts', loader: 'ts' },
  tsconfig: path.join(repo, 'tsconfig.json'),
  alias: { obsidian: path.join(here, 'obsidian-stub.js') },
  bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error',
})
