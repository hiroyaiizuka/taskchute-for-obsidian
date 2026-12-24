// Takes one rule of the new look out of styles.css, to see the tests catch it.
// usage: node fault.mjs <badges|clip|finger|columns|estimate|grip|project|edges> <styles.css>
import fs from "node:fs"

const RULES = {
  // The badges follow the name again instead of sitting at the end of its column.
  badges: /\n {2}\.task-item \.task-name-badges \{\n {4}margin-left: auto;\n {2}\}\n/g,
  // The badges that do not fit are drawn over the clock again.
  clip: /\n {6}overflow-x: clip;(?=\n {4}\}\n)/g,
  // A finger gets one line from 441px to 520px.
  finger: /\n {2}@media \(pointer: coarse\) \{\n {4}@container taskchute-list \(width > 440px\) and \(max-width: 520px\) \{[\s\S]*?\n {4}\}\n {2}\}\n/g,
  // Every row is a line of its own again.
  columns: /@supports \(grid-template-columns: subgrid\) \{/g,
  // The estimates keep their place while they are off.
  estimate: /\[estimate\] auto(?= \[measured\] auto)/g,
  // The grip has no place until the mouse is on its row.
  grip: /\n\.drag-handle \{\n(?= {2}\/\* `manipulation`)/g,
  // The project's box is as wide in a 901px list as in a 1100px one.
  project: /min\(100cqw - 765px, 190px\)/g,
  // Between two whole widths no rule applies: 440.5px is neither 440px and under nor 441px and over.
  edges: /@container taskchute-list \(width > (\d+)px\)/g,
}
const WITH = {
  columns: "@supports (display: no-such-thing) {",
  clip: "",
  estimate: "[estimate] 72px",
  grip: "\n.task-item:not(:hover) .drag-handle {\n  display: none;\n}\n$&",
  project: "190px",
  edges: (_, px) => `@container taskchute-list (min-width: ${Number(px) + 1}px)`,
}
const [name, file] = process.argv.slice(2)
const rule = RULES[name]
if (!rule) throw new Error(`unknown fault: ${name}`)
const css = fs.readFileSync(file, "utf8")
const found = css.match(rule)?.length ?? 0
const wanted = name === "edges" ? 6 : 1
if (found !== wanted) throw new Error(`expected the rule ${wanted} times, found it ${found} times`)
fs.writeFileSync(file, css.replace(rule, WITH[name] ?? "\n"))
console.log(`put the fault back: ${name}`)
