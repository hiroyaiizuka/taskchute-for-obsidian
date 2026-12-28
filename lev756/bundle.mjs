// node bundle.mjs <checkout>
//
// Bundles the check as esbuild.config.mjs bundles the product: the same target,
// format, minifying and externals. What the product takes from Obsidian (the
// base of the Markdown parser, @lezer/common, among it) the check takes from
// there too. Fails when that list in the product is no longer the one below.
import fs from "node:fs"
import { builtinModules, createRequire } from "node:module"
import path from "node:path"

const EXTERNAL = [
  "obsidian",
  "electron",
  "@codemirror/autocomplete",
  "@codemirror/collab",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
  "@lezer/common",
  "@lezer/highlight",
  "@lezer/lr",
]

const root = path.resolve(process.argv[2])
const config = fs.readFileSync(path.join(root, "esbuild.config.mjs"), "utf8")
const lists = [...config.matchAll(/\bexternal:\s*\[([^\]]*)\]/g)].map(([, list]) => list.split(",").map((each) => each.trim()).filter(Boolean))
const expected = [...EXTERNAL.map((each) => JSON.stringify(each)), "...nodeBuiltinModules"]
if (lists.length !== 1 || JSON.stringify(lists[0]) !== JSON.stringify(expected)) {
  throw new Error(`The externals of esbuild.config.mjs changed: ${JSON.stringify(lists)}`)
}
for (const setting of ['format: "cjs"', 'target: "es2018"', "minify: prod"]) {
  if (!config.includes(setting)) throw new Error(`esbuild.config.mjs no longer has ${setting}`)
}

const { build } = createRequire(path.join(root, "package.json"))("esbuild")
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: ["lev756-probe/main.ts"],
  outfile: "lev756-probe/dist/main.js",
  bundle: true,
  external: [...EXTERNAL, ...builtinModules],
  format: "cjs",
  target: "es2018",
  minify: true,
  metafile: true,
})
fs.writeFileSync(path.join(root, "lev756-probe/meta.json"), JSON.stringify(metafile))

const [output] = Object.values(metafile.outputs)
const bytesOf = (name) =>
  Object.entries(output.inputs).reduce((sum, [file, { bytesInOutput }]) => sum + (file.includes(`node_modules/${name}/`) ? bytesInOutput : 0), 0)
const required = [...new Set(output.imports.filter((each) => each.external).map((each) => each.path))]
const parser = bytesOf("@lezer/markdown") + bytesOf("@codemirror/lang-markdown")
if (bytesOf("@lezer/markdown") === 0) throw new Error("The Markdown parser is not in the bundle")
if (bytesOf("@lezer/common") > 0 || !required.includes("@lezer/common")) throw new Error("@lezer/common does not come from Obsidian")
console.log(`BUNDLE ${output.bytes} bytes, the Markdown parser ${parser} of them; from Obsidian: ${required.join(", ")}`)
