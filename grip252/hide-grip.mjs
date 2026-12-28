// Throwaway: a grip that does not show under the mouse, in a list of 900.5px only. The checks stay as they are.
import fs from "node:fs"
const file = process.argv[2]
const text = fs.readFileSync(file, "utf8")
const now = '".drag-handle { transition: none !important; }"'
if (text.split(now).length !== 2) throw new Error("the style the test adds is not where it was")
const hidden = '".drag-handle { transition: none !important; } @container (min-width: 900.2px) and (max-width: 900.8px) { .drag-handle { opacity: 0 !important; } }"'
fs.writeFileSync(file, text.replace(now, hidden))
