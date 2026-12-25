import type { SettingDefinitionRender } from "obsidian"
import { t } from "@/i18n"

declare const process: { versions: { electron?: string } }

/** The oldest Electron measured to lose nothing an AI sends while a window closes. Only an installer brings a new one. */
const FIRST_FIXED_ELECTRON = "43.7.7"

/** A version that is missing or not three numbers is never called outdated. */
function isInstallerOutdated(): boolean {
  const { electron = "" } = process.versions
  return /^\d+\.\d+\.\d+$/u.test(electron) && electron.localeCompare(FIRST_FIXED_ELECTRON, "en", { numeric: true }) < 0
}

export function installerNoticeRow(isAiEnabled: () => boolean): SettingDefinitionRender {
  return {
    name: t("settings.aiTask.installerOldName", "Your Obsidian installer is out of date"),
    desc: t("settings.aiTask.installerOldDesc", "When you close the settings, part of an AI's reply can go missing, or the reply can stop. Updating inside the app does not fix this. Download the latest installer from the Obsidian website and run it. You do not need to uninstall Obsidian first."),
    visible: () => isAiEnabled() && isInstallerOutdated(),
    render: (setting) => {
      const label = t("settings.aiTask.installerDownload", "Open the download page")
      setting.addButton((button) => button.setButtonText(label).onClick(() => activeWindow.open("https://obsidian.md/download", "_blank", "noopener")))
    },
  }
}
