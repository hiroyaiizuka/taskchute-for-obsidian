// Takes one rule of the new look out of styles.css, to see the tests catch it.
// usage: node fault.mjs <badges|clip|finger|columns> <styles.css>
import fs from "node:fs"

const RULES = {
  // The badges follow the name again instead of sitting at the end of its column.
  badges: /\n {2}\.task-item \.task-name-badges \{\n {4}margin-left: auto;\n {2}\}\n/g,
  // The badges that do not fit are drawn over the clock again.
  clip: /\n {6}overflow-x: clip;(?=\n {4}\}\n)/g,
  // A finger gets one line from 441px to 520px.
  finger: /\n {2}@media \(pointer: coarse\) \{\n {4}@container taskchute-list \(min-width: 441px\) and \(max-width: 520px\) \{[\s\S]*?\n {4}\}\n {2}\}\n/g,
  // Every row is a line of its own again.
  columns: /@supports \(grid-template-columns: subgrid\) \{/g,
}
const [name, file] = process.argv.slice(2)
const rule = RULES[name]
if (!rule) throw new Error(`unknown fault: ${name}`)
const css = fs.readFileSync(file, "utf8")
const found = css.match(rule)?.length ?? 0
if (found !== 1) throw new Error(`expected the rule once, found it ${found} times`)
fs.writeFileSync(file, css.replace(rule, name === "columns" ? "@supports (display: no-such-thing) {" : name === "clip" ? "" : "\n"))
console.log(`put the fault back: ${name}`)
