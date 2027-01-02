import { t } from "@/i18n"
import { notifyIssueSettingsChanged } from "@/features/issue/notifyIssueSettingsChanged"
import { toggle, validateExistingVaultPath, vaultPath } from "../controlHandlers"
import type { SectionContext, SectionModule } from "../types"

/** Issues (LEV-757), right below Goals. Off by default, and nothing of them shows while it is off. */
export const issueSection: SectionModule = {
  items: (ctx) => [
    {
      type: "group",
      heading: t("issues.settings.heading", "Issues"),
      items: [
        {
          name: t("issues.settings.enable", "Enable issues"),
          desc: t(
            "issues.settings.enableDesc",
            "Write down what you want to find out, and what you will try for it. One note each. Turning it off hides the screen; your notes stay.",
          ),
          control: { type: "toggle", key: "issueFeatureEnabled", defaultValue: false },
        },
        {
          name: t("issues.settings.folderName", "Issue files location"),
          desc: t(
            "issues.settings.folderDesc",
            "Folder where issues and hypotheses are saved. Every note in it is one of them.",
          ),
          visible: () => ctx.plugin.settings.issueFeatureEnabled === true,
          control: {
            type: "folder",
            key: "issuesFolder",
            defaultValue: "",
            validate: (value: string) => validateExistingVaultPath(ctx, value, "folder"),
          },
        },
      ],
    },
  ],
  handlers: {
    issueFeatureEnabled: toggle({
      read: (settings) => settings.issueFeatureEnabled ?? false,
      write: (settings, value) => {
        settings.issueFeatureEnabled = value
      },
      after: async (value, ctx) => {
        if (value && !ctx.plugin.settings.issuesFolder?.trim()) {
          await useDefaultIssueFolder(ctx)
          ctx.update()
        } else {
          ctx.refreshDomState()
        }
        notifyIssueSettingsChanged(ctx.app)
      },
    }),
    issuesFolder: vaultPath({
      read: (settings) => settings.issuesFolder,
      write: (settings, value) => {
        settings.issuesFolder = value
      },
      empty: null,
      kind: "folder",
      after: (_value, ctx) => notifyIssueSettingsChanged(ctx.app),
    }),
  },
}

/** Turning issues on with no folder chosen makes one and fills it in, as goals do. */
async function useDefaultIssueFolder({ plugin }: SectionContext): Promise<void> {
  const { pathManager, settings } = plugin
  const folder = (await pathManager.resolveGroupFolderPath?.("issue")) ?? null
  if (!folder) return
  try {
    await pathManager.ensureFolderExists(folder)
  } catch (error) {
    console.warn("[Issues] Could not create the issue folder", error)
    return
  }
  settings.issuesFolder = folder
  await plugin.saveSettings()
}
