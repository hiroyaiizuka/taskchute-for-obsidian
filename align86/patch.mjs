// Throwaway: adds the recording to the row test. Every line of the test that acts, waits or checks stays as it is.
import fs from "node:fs"

const file = "tests/e2e/specs/today/align-task-rows.spec.ts"
const before = fs.readFileSync(file, "utf8")
let text = before
const swap = (from, to) => {
  if (text.split(from).length !== 2) throw new Error(`not there exactly once: ${from}`)
  text = text.replace(from, () => to)
}
swap(
  'import { expect, test } from "../../fixtures"\n',
  'import { expect, test } from "../../fixtures"\nimport { record, watchMouse } from "../../helpers/gripWatch"\n',
)
swap(
  "    await row.hover()\n",
  "    const errorsBefore = test.info().errors.length\n    const from = Date.now()\n    await row.hover()\n",
)
swap("    await grip.hover()\n", "    await grip.hover()\n    const pointed = Date.now()\n")
swap(
  'toHaveCSS("opacity", "1")\n',
  'toHaveCSS("opacity", "1")\n    await record(page, grip, test.info(), errorsBefore, { where, name, from, pointed, checked: Date.now() })\n',
)
swap(
  "      // The grip is read as soon as the mouse is on it",
  "      await watchMouse(page)\n      // The grip is read as soon as the mouse is on it",
)
fs.writeFileSync(file, text)

// Every line of the old file is still there, in order.
const now = text.split("\n")
let i = 0
for (const line of before.split("\n")) {
  while (i < now.length && now[i] !== line) i++
  if (i++ >= now.length) throw new Error(`a line of the test is gone: ${line}`)
}
