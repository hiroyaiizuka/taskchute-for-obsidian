import type { SettingGroupItem } from "obsidian"
import { t, type TranslationKey } from "@/i18n"
import { DESIRED_END } from "@/features/estimate/dayForecast"
import { text, toggle } from "@/settings/controlHandlers"
import { rerenderTaskLists } from "@/settings/services/viewNotifications"
import type { PrefixHandlerMap, SectionContext } from "@/settings/types"

/** Sunday first, as `Date#getDay` counts. */
const WEEKDAYS: ReadonlyArray<[string, string]> = [
  ["settings.desiredEnd.sun", "Sunday"],
  ["settings.desiredEnd.mon", "Monday"],
  ["settings.desiredEnd.tue", "Tuesday"],
  ["settings.desiredEnd.wed", "Wednesday"],
  ["settings.desiredEnd.thu", "Thursday"],
  ["settings.desiredEnd.fri", "Friday"],
  ["settings.desiredEnd.sat", "Saturday"],
]

/**
 * LEV-500: estimates, and the time each day should end by, which today's
 * forecast says how far the estimates run past. Off, neither is shown; what was
 * entered stays. Monday is listed first, as people read a week.
 */
export const estimateSettings = {
  items: (ctx: SectionContext): SettingGroupItem[] => [
    {
      name: t("settings.estimate.enable", "Enable estimates"),
      desc: t("settings.estimate.enableDesc", "Shows an estimate on each task, and when today ends."),
      control: { type: "toggle" as const, key: "estimateEnabled", defaultValue: false },
    },
    ...[1, 2, 3, 4, 5, 6, 0].map((day) => ({
      name: t("settings.desiredEnd.name", "Day end: {day}", { day: t(WEEKDAYS[day][0] as TranslationKey, WEEKDAYS[day][1]) }),
      desc: day === 1 ? t("settings.desiredEnd.desc", "Past midnight, write it on from 24, like 25:00.") : "",
      visible: () => ctx.plugin.settings.estimateEnabled === true,
      control: {
        type: "text" as const,
        key: `desiredEndTime.${day}`,
        defaultValue: "",
        placeholder: "18:00",
        validate: (value: string) =>
          value.trim() === "" || DESIRED_END.test(value.trim())
            ? undefined
            : t("settings.desiredEnd.invalid", "Use HH:MM, like 18:00"),
      },
    })),
  ],
  handlers: {
    estimateEnabled: toggle({
      read: (settings) => settings.estimateEnabled,
      write: (settings, value) => {
        settings.estimateEnabled = value
      },
      after: (_value, ctx) => {
        ctx.refreshDomState()
        rerenderTaskLists(ctx.app)
      },
    }),
  },
  prefixHandlers: {
    desiredEndTime: (suffix) => {
      const day = Number(suffix)
      if (!Number.isInteger(day) || day < 0 || day > 6) return undefined
      return text({
        read: (settings) => settings.desiredEndTimes?.[day] ?? "",
        write: (settings, value) => {
          const next = Array.from({ length: 7 }, (_, i) => settings.desiredEndTimes?.[i] ?? "")
          next[day] = DESIRED_END.test(value.trim()) ? value.trim() : ""
          settings.desiredEndTimes = next
        },
        after: (_value, ctx) => rerenderTaskLists(ctx.app),
      })
    },
  } satisfies PrefixHandlerMap,
}
