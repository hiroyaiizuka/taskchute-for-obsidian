import { t } from "@/i18n"
import { localMachineId, DEFAULT_DAILY_LAUNCH_CAP } from "@/features/bot/ManagerBot"
import { clampedNumber } from "../controlHandlers"
import type { ControlHandler, SectionModule } from "../types"

/**
 * LEV-502: the bots run on one Mac only, "the mothership". The vault's
 * settings (data.json) keep which machine that is (activeRunnerMachineId);
 * each device knows its own id, so the toggle reads "on" only on that Mac.
 */
const mothership: ControlHandler<boolean> = {
  read: (ctx) => !!ctx.plugin.settings.activeRunnerMachineId && ctx.plugin.settings.activeRunnerMachineId === localMachineId(ctx.app),
  write: async (value, ctx) => {
    const id = localMachineId(ctx.app)
    if (value) ctx.plugin.settings.activeRunnerMachineId = id
    else if (ctx.plugin.settings.activeRunnerMachineId === id) ctx.plugin.settings.activeRunnerMachineId = undefined
    await ctx.plugin.saveSettings()
  },
}

export const botsSection: SectionModule = {
  items: () => [
    {
      type: "group",
      heading: t("settings.bots.heading", "Bots"),
      items: [
        {
          name: t("settings.bots.mothershipName", "Run the bots on this computer"),
          desc: t("settings.bots.mothershipDesc", "Bots run on one computer only. Needs TaskChute Plus Pro."),
          control: { type: "toggle", key: "botMothership", defaultValue: false },
        },
        {
          name: t("settings.bots.capName", "AI runs a day"),
          desc: t("settings.bots.capDesc", "The most times the bots may start an AI in one day."),
          control: {
            type: "number",
            key: "botDailyLaunchCap",
            defaultValue: DEFAULT_DAILY_LAUNCH_CAP,
            min: 1,
            step: 1,
            placeholder: String(DEFAULT_DAILY_LAUNCH_CAP),
          },
        },
      ],
    },
  ],
  handlers: {
    botMothership: mothership,
    botDailyLaunchCap: clampedNumber({
      read: (settings) => settings.botDailyLaunchCap,
      write: (settings, value) => {
        settings.botDailyLaunchCap = value
      },
      min: 1,
      fallback: DEFAULT_DAILY_LAUNCH_CAP,
    }),
  },
}
