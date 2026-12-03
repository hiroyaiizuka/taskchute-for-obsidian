import { t } from "@/i18n"
import { toggle, validateExistingVaultPath, vaultPath } from "../controlHandlers"
import { notifyGoalFeatureSettingsChanged } from "../services/viewNotifications"
import type { SectionContext, SectionModule } from "../types"

/**
 * Goals (LEV-420), right below Projects. Off by default; the folder row is
 * shown only while the feature is on. Turning it off hides every goal entry
 * point but never touches what the notes say.
 */
export const goalSection: SectionModule = {
  items: (ctx) => [
    {
      type: "group",
      heading: t("settings.goals.heading", "Goals"),
      items: [
        {
          name: t("settings.goals.enable", "Enable goal feature"),
          desc: t(
            "settings.goals.enableDesc",
            "One note per goal, nested by parent goal. Turning it off hides goals everywhere; the links written in your notes stay.",
          ),
          control: {
            type: "toggle",
            key: "goalFeatureEnabled",
            defaultValue: false,
          },
        },
        {
          name: t("settings.goals.folderName", "Goal files location"),
          desc: t("settings.goals.folderDesc", "Folder where goal notes are saved. Every note in it is a goal."),
          visible: () => ctx.plugin.settings.goalFeatureEnabled === true,
          control: {
            type: "folder",
            key: "goalsFolder",
            defaultValue: "",
            validate: (value) => validateExistingVaultPath(ctx, value, "folder"),
          },
        },
      ],
    },
  ],

  handlers: {
    goalFeatureEnabled: toggle({
      read: (settings) => settings.goalFeatureEnabled,
      write: (settings, value) => {
        settings.goalFeatureEnabled = value
      },
      after: async (value, ctx) => {
        if (value && !ctx.plugin.settings.goalsFolder?.trim()) {
          await useDefaultGoalFolder(ctx)
          ctx.update()
        } else {
          ctx.refreshDomState()
        }
        notifyGoalFeatureSettingsChanged(ctx.app)
      },
    }),
    goalsFolder: vaultPath({
      read: (settings) => settings.goalsFolder,
      write: (settings, value) => {
        settings.goalsFolder = value
      },
      empty: null,
      kind: "folder",
      // The goal tree and the task lists read the folder; redraw them.
      after: (_value, ctx) => notifyGoalFeatureSettingsChanged(ctx.app),
    }),
  },
}

/**
 * Turning goals on with no folder chosen fills one in (beta.5 feedback ②):
 * "Goal" beside the task folder, i.e. TaskChute/Goal, made if it is not there.
 */
async function useDefaultGoalFolder(ctx: SectionContext): Promise<void> {
  const taskFolder = ctx.plugin.pathManager.getTaskFolderPath()
  const slash = taskFolder.lastIndexOf("/")
  const folder = slash >= 0 ? `${taskFolder.slice(0, slash)}/Goal` : "Goal"
  try {
    await ctx.plugin.pathManager.ensureFolderExists(folder)
  } catch (error) {
    console.warn("[Goals] Could not create the goal folder", error)
    return
  }
  ctx.plugin.settings.goalsFolder = folder
  await ctx.plugin.saveSettings()
}
