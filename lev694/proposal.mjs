// The look not yet decided: from 760px to 900px the badges sit at the end of the name's column, as they do under 760px.
// usage: node proposal.mjs <styles.css> [tests/e2e/helpers/taskRows.ts]
import fs from "node:fs"

const change = (file, pairs) => {
  let text = fs.readFileSync(file, "utf8")
  for (const [from, to] of pairs) {
    const found = text.split(from).length - 1
    if (found !== 1) throw new Error(`expected once in ${file}, found ${found} times: ${from}`)
    text = text.replace(from, () => to)
  }
  fs.writeFileSync(file, text)
}
const [css, helper] = process.argv.slice(2)
const badges = `
  .task-item .task-name-badges {
    margin-left: auto;
  }
}
`
const ownColumn = `
  @container taskchute-list (min-width: 760px) {
    .task-list__rows .task-name-container {
      display: grid;
      grid-template-columns: subgrid;
    }

    .task-list__rows .task-name {
      justify-self: start;
      max-width: 100%;
    }
  }
`
const wide = "  @container taskchute-list (min-width: 901px) {\n    .task-list__rows .taskchute-project-display {"
change(css, [
  [`\n${badges}`, "\n}\n"],
  [
    "  .task-item .taskchute-project-placeholder {\n    display: none;\n  }\n}\n",
    `  .task-item .taskchute-project-placeholder {\n    display: none;\n  }\n${badges}`,
  ],
  [ownColumn, ""],
  [wide, `${ownColumn.slice(1).replace("760px", "901px").replace(/ {2}\}\n$/, "")}\n${wide.split("\n")[1]}`],
])
// Under 901px the names no longer end at one place; the badges do.
if (helper) change(helper, [["  if (width >= 760) {", "  if (width > 900) {"]])
console.log("the badges are at the end of the name's column up to 900px")
