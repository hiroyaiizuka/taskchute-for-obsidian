import { t } from "@/i18n"
import { toggle, validateVaultPath, vaultPath } from "../controlHandlers"
import { notifyGoalFeatureSettingsChanged } from "../services/viewNotifications"
import type { SectionModule } from "../types"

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
            validate: (value) => validateVaultPath(ctx, value),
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
      after: (_value, ctx) => {
        ctx.refreshDomState()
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
      missingNotice: (path) =>
        t("settings.validation.missingFolder", "Folder was not found: {path}", { path }),
    }),
  },
}
