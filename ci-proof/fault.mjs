// Throwaway: breaks one rule of the rows' layout, to see that the test still notices.
import fs from "node:fs"

const FAULTS = {
  "badges-wider": [".task-name-badges {\n  display: flex;\n  align-items: center;\n  gap: 4px;", ".task-name-badges {\n  display: flex;\n  align-items: center;\n  gap: 8px;"],
  "clock-column-wider": ["--tc-main-columns: [name time] 104px", "--tc-main-columns: [name time] 114px"],
  "comment-stays-double": ["    --tc-row-comment-width: var(--tc-row-control-size);\n", ""],
  "no-shared-columns": ["  .task-list__rows > .task-item {\n    display: grid;", "  .task-list__rows > .task-item {\n    display: flex;"],
}
const [from, to] = FAULTS[process.argv[2]]
const css = fs.readFileSync("styles.css", "utf8")
if (css.split(from).length !== 2) throw new Error(`${process.argv[2]}: the rule is not there exactly once`)
fs.writeFileSync("styles.css", css.replace(from, to))
