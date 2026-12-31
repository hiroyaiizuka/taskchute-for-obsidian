import { ProjectCommentsWindow } from "@/features/project/ui/ProjectCommentsWindow"
import { t } from "@/i18n"
import { toggle } from "@/settings/controlHandlers"
import { rerenderTaskLists } from "@/settings/services/viewNotifications"
import type { SectionModule } from "@/settings/types"

export const dayCommentsSection: SectionModule = {
  items: () => [
    {
      name: t("settings.advanced.dayComments", "Comments for the day"),
      desc: t(
        "settings.advanced.dayCommentsDesc",
        "Show a button at the bottom right of the task list that opens the comments for the day.",
      ),
      control: {
        type: "toggle",
        key: "dayCommentsEnabled",
        defaultValue: false,
      },
    },
    {
      name: t("settings.advanced.rowComments", "Show comments in the task list"),
      desc: t(
        "settings.advanced.rowCommentsDesc",
        "Show comments left on a task while running and after completion under its name.",
      ),
      control: {
        type: "toggle",
        key: "rowCommentsEnabled",
        defaultValue: false,
      },
    },
    {
      name: t("settings.advanced.projectComments", "Show the comment button on projects"),
      desc: t(
        "settings.advanced.projectCommentsDesc",
        "Show a button at the bottom right of each project to read and write comments.",
      ),
      control: {
        type: "toggle",
        key: "projectCommentsEnabled",
        defaultValue: false,
      },
    },
  ],

  handlers: {
    dayCommentsEnabled: toggle({
      read: (settings) => settings.dayCommentsEnabled,
      write: (settings, value) => {
        settings.dayCommentsEnabled = value
      },
      // Only whether the button is drawn changes, so a re-render is enough.
      after: (_value, ctx) => {
        rerenderTaskLists(ctx.app)
        ProjectCommentsWindow.settingsChanged(ctx.app)
      },
    }),
    projectCommentsEnabled: toggle({
      read: (settings) => settings.projectCommentsEnabled,
      write: (settings, value) => {
        settings.projectCommentsEnabled = value
      },
      after: (_value, ctx) => ProjectCommentsWindow.settingsChanged(ctx.app),
    }),
    // LEV-412: the lists under the rows are drawn with the task list.
    rowCommentsEnabled: toggle({
      read: (settings) => settings.rowCommentsEnabled,
      write: (settings, value) => {
        settings.rowCommentsEnabled = value
      },
      after: (_value, ctx) => {
        rerenderTaskLists(ctx.app)
      },
    }),
  },
}
