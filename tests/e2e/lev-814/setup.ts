import fs from "node:fs"
import path from "node:path"
import setup from "../global-setup"

export default async function prepare() {
  if (process.platform !== "linux" || !process.env.GITHUB_RUN_ID || !process.env.MENU_OUT) throw Error("Actions only")
  await setup()
  // launch.ts can ask to start over if Electron closes its first window.
  const wrapper = path.join(process.cwd(), "once.sh")
  fs.writeFileSync(wrapper, `#!/bin/sh
set -eu
if ! mkdir "$MENU_OUT/launch.lock"; then
  if [ -d "$MENU_OUT/launch.lock" ]; then
    echo '{"refused":"second launch"}' > "$MENU_OUT/blocked.json"
  fi
  exit 1
fi
exec "$MENU_EXECUTABLE" --use-mock-keychain "$@"
`, { mode: 0o700 })
  process.env.MENU_EXECUTABLE = process.env.TASKCHUTE_E2E_OBSIDIAN
  process.env.TASKCHUTE_E2E_OBSIDIAN = wrapper
}
