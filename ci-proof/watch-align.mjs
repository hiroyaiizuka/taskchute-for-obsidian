// Throwaway: the row test as it is, with a trace, and a record of the page when a grip stays hidden.
import fs from "node:fs"

const file = "tests/e2e/specs/today/align-task-rows.spec.ts"
let text = fs.readFileSync(file, "utf8")
const swap = (from, to) => {
  if (text.split(from).length !== 2) throw new Error(`not there exactly once: ${from}`)
  text = text.replace(from, () => to)
}
swap('import { expect, test } from "../../fixtures"\n', 'import path from "node:path"\nimport { expect, test } from "../../fixtures"\nimport { recordIfHidden, watchMouse } from "../../helpers/gripWatch"\n')
swap('toHaveCSS("opacity", "1")\n', 'toHaveCSS("opacity", "1")\n    await recordIfHidden(page, grip, where)\n')
swap(
  "      // The grip is read as soon as the mouse is on it",
  "      await watchMouse(page)\n      await page.context().tracing.start({ screenshots: true, snapshots: true })\n      // The grip is read as soon as the mouse is on it",
)
swap(
  "      await expectAlignedWithoutEstimates(page, true, names)\n",
  '      await expectAlignedWithoutEstimates(page, true, names)\n      const bad = testInfo.errors.length > 0\n      await page.context().tracing.stop(bad ? { path: path.join(process.env.PROBE_DIR!, `trace-${testInfo.repeatEachIndex}.zip`) } : {})\n',
)
fs.writeFileSync(file, text)
