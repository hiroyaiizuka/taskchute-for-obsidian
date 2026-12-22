import { t, type TranslationKey } from "@/i18n"
import { DESIRED_END } from "@/features/estimate/dayForecast"
import { text } from "../controlHandlers"
import { rerenderTaskLists } from "../services/viewNotifications"
import type { SectionModule } from "../types"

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
 * LEV-500: the time each day should end by. Today's forecast says how far
 * past it the estimates run. Monday is listed first, as people read a week.
 */
export const desiredEndSection: SectionModule = {
  items: () => [
    {
      type: "group",
      heading: t("settings.desiredEnd.heading", "Day end"),
      items: [1, 2, 3, 4, 5, 6, 0].map((day) => ({
        name: t(WEEKDAYS[day][0] as TranslationKey, WEEKDAYS[day][1]),
        desc: day === 1 ? t("settings.desiredEnd.desc", "Past midnight, write it on from 24, like 25:00.") : "",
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
    },
  ],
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
  },
}
