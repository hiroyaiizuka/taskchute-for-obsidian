const fs = require("node:fs")
const path = require("node:path")
const root = path.resolve(process.argv[2], "tests/e2e")
if (root === path.resolve(__dirname, "../../tests/e2e")) throw Error("temporary checkout required")
function edit(file, from, to) {
  const name = path.join(root,file)
  const data = fs.readFileSync(name,"utf8")
  if (data.split(from).length !== 2) throw Error("unexpected harness " + file)
  fs.writeFileSync(name,data.replace(from, () => to))
}
fs.copyFileSync(path.join(__dirname,"trace.ts"),path.join(root,"trace.ts"))
edit("obsidian/launch.ts",'return process.platform === "darwin" ? ["--use-mock-keychain"] : []','return ["--use-mock-keychain"]')
edit("obsidian/launch.ts","await page.reload()", 'await page.keyboard.press("Shift")\n    await page.reload()')
edit("fixtures.ts","import fs from", 'import { listen, finish } from "./trace"\nimport fs from')
edit("fixtures.ts","await use(session)","listen(session.page)\n      await use(session)\n      await finish(session, testInfo.repeatEachIndex)")
edit("specs/settings/turn-on-goals.spec.ts","import fs from", 'import { begin } from "../../trace"\nimport fs from')
edit("specs/settings/turn-on-goals.spec.ts",'  await onRow(page, "Enable goal feature", { kind: "toggle" })',
  '  await begin(page)\n  await onRow(page, "Enable goal feature", { kind: "toggle" })')
