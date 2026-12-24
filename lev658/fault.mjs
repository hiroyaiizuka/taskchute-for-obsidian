// Takes the rule that hides the unseen "Set project" out of styles.css, to see the tap test catch it.
// usage: node fault.mjs <styles.css>
import fs from "node:fs"

const file = process.argv[2]
const css = fs.readFileSync(file, "utf8")
const rule = /\n {2}\.task-item \.taskchute-project-placeholder \{\n {4}display: none;\n {2}\}\n/g
const found = css.match(rule)?.length ?? 0
if (found !== 1) throw new Error(`expected the rule once, found it ${found} times`)
fs.writeFileSync(file, css.replace(rule, "\n"))
console.log("removed the rule that hides .taskchute-project-placeholder")
