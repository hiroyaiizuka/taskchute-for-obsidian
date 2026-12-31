import { ChangedElsewhereError, guardFrontmatter, noticeChangedElsewhere } from "@/utils/changedElsewhere"
import { App, Modal, Notice, TFile } from 'obsidian'

import { t, getCurrentLocale, type ScopedKey, type Variables } from "@/i18n"
import { peekTaskFolder } from "@/services/folderNames"
import { DATE_FORMAT_DISPLAY } from "@/constants"

import {
  RoutineFrontmatter,
  RoutineMonthday,
  RoutineWeek,
  TaskChutePluginLike,
  RoutineType,
} from "@/types"
import { TaskValidator } from "@/features/core/services/TaskValidator"
import {
  getScheduledTime,
  setScheduledTime,
} from "@/utils/fieldMigration"
import { getToday } from "@/utils/date"
import { applyRoutineFrontmatterMerge, editedRoutineSettings, resolveTargetDateOnDisable, type RoutineDialogValues } from "../utils/RoutineFrontmatterUtils"
import { attachCalendarButtonIcon } from "@/ui/components/iconUtils"
import { createModalFooter } from "@/ui/components/modalFooter"
import {
  createObsidianTaskLinkFields,
  type ObsidianTaskLinkFieldsController,
} from "@/features/ai-task/ui/ObsidianTaskLinkFields"
import { evaluateAiTaskAvailability } from "@/features/ai-task/availability"
import { shouldOfferProUpgrade } from "@/features/license/ui/ProUpgradePrompt"
import { applyTaskActionsToFrontmatter } from "@/features/task-actions/TaskActionsConfig"
import {
  createTaskActionsFields,
  type TaskActionsFieldsController,
} from "@/features/task-actions/ui/TaskActionsFields"

interface TaskChuteViewLike {
  reloadTasksAndRestore?(options?: { runBoundaryCheck?: boolean }): unknown
  currentDate?: Date
}

const ROUTINE_TYPE_DEFAULTS: Array<{ value: RoutineType; label: string }> = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly (weekday)" },
  { value: "monthly", label: "Monthly (Nth weekday)" },
  { value: "monthly_date", label: "Monthly (date)" },
]

const WEEK_OPTION_DEFAULTS: Array<{ value: RoutineWeek; label: string }> = [
  { value: 1, label: "1st" },
  { value: 2, label: "2nd" },
  { value: 3, label: "3rd" },
  { value: 4, label: "4th" },
  { value: 5, label: "5th" },
  { value: "last", label: "Last" },
]

const DEFAULT_DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

export default class RoutineEditModal extends Modal {
  private readonly plugin: TaskChutePluginLike
  private readonly file: TFile
  private readonly onSaved?: (frontmatter: RoutineFrontmatter) => void
  private readonly onClosed?: () => void
  private monthdayOutsideClickHandler: ((event: MouseEvent) => void) | null = null
  private monthdayOutsideClickDocument: Document | null = null
  private obsidianTaskLinkFields: ObsidianTaskLinkFieldsController | null = null
  private taskActionsFields: TaskActionsFieldsController | null = null

  constructor(
    app: App,
    plugin: TaskChutePluginLike,
    file: TFile,
    onSaved?: (frontmatter: RoutineFrontmatter) => void,
    onClosed?: () => void,
  ) {
    super(app)
    this.plugin = plugin
    this.file = file
    this.onSaved = onSaved
    this.onClosed = onClosed
  }

  private tv(
    key: ScopedKey<'routineEdit'>,
    fallback: string,
    vars?: Variables,
  ): string {
    return t(`routineEdit.${key}`, fallback, vars)
  }

  private getTypeOptions(): Array<{ value: RoutineType; label: string }> {
    return ROUTINE_TYPE_DEFAULTS.map(({ value, label }) => ({
      value,
      label: this.tv(`types.${value}`, label),
    }))
  }

  private getWeekOptions(): Array<{ value: RoutineWeek; label: string }> {
    const keyMap: Record<string, ScopedKey<"routineEdit">> = {
      "1": "weekOptions.first",
      "2": "weekOptions.second",
      "3": "weekOptions.third",
      "4": "weekOptions.fourth",
      "5": "weekOptions.fifth",
      last: "weekOptions.last",
    }
    return WEEK_OPTION_DEFAULTS.map(({ value, label }) => {
      const key = keyMap[String(value)] ?? "weekOptions.first"
      return { value, label: this.tv(key, label) }
    })
  }

  private getWeekdayLabels(): string[] {
    const keys = [
      "sunday",
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
    ] as const
    return keys.map((key, index) =>
      t(
        `routineManager.weekdays.${key}`,
        DEFAULT_DAY_NAMES[index] ?? DEFAULT_DAY_NAMES[0],
      ),
    )
  }

  onOpen(): void {
    this.modalEl.addClass('taskchute-modal', 'taskchute-modal--no-close', 'routine-edit-modal')
    this.setTitle(
      this.tv("title", `Routine settings for "${this.file.basename}"`, {
        name: this.file.basename,
      }),
    )
    this.buildFormContent(this.contentEl.doc)
  }

  onClose(): void {
    this.obsidianTaskLinkFields?.destroy()
    this.obsidianTaskLinkFields = null
    this.taskActionsFields = null
    if (this.monthdayOutsideClickHandler) {
      const listenerDocument = this.monthdayOutsideClickDocument ?? activeDocument
      listenerDocument.removeEventListener(
        "click",
        this.monthdayOutsideClickHandler,
        true,
      )
      this.monthdayOutsideClickHandler = null
      this.monthdayOutsideClickDocument = null
    }
    this.contentEl.empty()
    this.onClosed?.()
  }

  private buildFormContent(modalDocument: Document): void {

    const frontmatter = this.getFrontmatterSnapshot()
    const initialType = this.normalizeRoutineType(frontmatter.routine_type)

    const form = this.contentEl.createDiv( { cls: "routine-form" })

    // Type selector
    const typeGroup = form.createDiv( { cls: "form-group" })
    typeGroup.createEl("label", {
      text: this.tv("fields.typeLabel", "Type:"),
    })
    const typeSelect = typeGroup.createEl("select", { cls: "form-input" })
    this.getTypeOptions().forEach(({ value, label }) => {
      typeSelect.add(new Option(label, value))
    })
    typeSelect.value = initialType

    // Start time
    const timeGroup = form.createDiv( { cls: "form-group" })
    timeGroup.createEl("label", {
      text: this.tv("fields.startTimeLabel", "Scheduled time:"),
    })
    const timeInput = timeGroup.createEl("input", { type: "time", cls: "form-input" })
    timeInput.value = getScheduledTime(frontmatter) || ""

    // Prevent touch events from immediately triggering the native time picker
    // when the modal opens (mobile touch event propagation issue)
    // Use disabled attribute which is more reliable than pointer-events
    timeInput.disabled = true
    window.setTimeout(() => {
      timeInput.disabled = false
    }, 500)

    // Interval
    const intervalGroup = form.createDiv( { cls: "form-group" })
    intervalGroup.createEl("label", {
      text: this.tv("fields.intervalLabel", "Interval:"),
    })
    const intervalInput = intervalGroup.createEl("input", {
      type: "number",
      cls: "form-input",
      attr: { min: "1", step: "1" },
    })
    intervalInput.value = String(
      Math.max(1, Number(frontmatter.routine_interval ?? 1)),
    )

    // Start / End dates
    const datesGroup = form.createDiv( {
      cls: "form-group form-group--date-range",
    })
    datesGroup.createEl("label", {
      text: this.tv("fields.startDateLabel", "Start date:"),
    })
    const startValue = typeof frontmatter.routine_start === "string"
      ? frontmatter.routine_start
      : ""
    const startInput = this.createDateInputWithIcon(
      datesGroup,
      startValue,
      this.tv("fields.startDateLabel", "Start date:"),
    )
    const endLabel = datesGroup.createEl("label", {
      text: this.tv("fields.endDateLabel", "End date:"),
    })
    endLabel.classList.add(
      "routine-form__inline-label",
      "routine-form__inline-label--gap",
    )
    const endValue = typeof frontmatter.routine_end === "string" ? frontmatter.routine_end : ""
    const endInput = this.createDateInputWithIcon(
      datesGroup,
      endValue,
      this.tv("fields.endDateLabel", "End date:"),
    )

    // Enabled toggle
    const enabledGroup = form.createDiv( {
      cls: "form-group form-group--inline",
    })
    const enabledLabel = enabledGroup.createEl("label", {
      text: this.tv("fields.enabledLabel", "Enabled:"),
    })
    enabledLabel.classList.add("routine-form__inline-label")
    const enabledToggle = enabledGroup.createEl("input", { type: "checkbox" })
    enabledToggle.checked = frontmatter.routine_enabled !== false

    // Weekly controls
    const weeklyGroup = form.createDiv( {
      cls: "form-group routine-form__weekly routine-chip-panel",
      attr: { "data-kind": "weekly" },
    })
    const weekdayLabels = this.getWeekdayLabels()
    const weekdayInputs = this.createChipFieldset(
      weeklyGroup,
      this.tv("fields.weekdaysLabel", "Weekdays (multi-select):"),
      weekdayLabels.map((label, index) => ({ value: String(index), label })),
    )
    this.applyWeeklySelection(weekdayInputs, frontmatter)

    // Monthly controls
    const monthlyLabel = form.createEl("label", {
      text: this.tv("fields.monthlySettings", "Monthly settings:"),
      cls: "form-label routine-monthly-group__heading",
    })
    monthlyLabel.classList.add("is-hidden")
    const monthlyGroup = form.createDiv( {
      cls: "form-group routine-form__monthly routine-chip-panel",
      attr: { "data-kind": "monthly" },
    })
    const weekOptions = this.getWeekOptions()
    const monthlyWeekInputs = this.createChipFieldset(
      monthlyGroup,
      this.tv("fields.monthWeeksLabel", "Weeks (multi-select):"),
      weekOptions.map(({ value, label }) => ({
        value: value === "last" ? "last" : String(value),
        label,
      })),
    )

    const monthlyWeekdayInputs = this.createChipFieldset(
      monthlyGroup,
      this.tv("fields.monthWeekdaysLabel", "Weekdays (multi-select):"),
      weekdayLabels.map((label, index) => ({ value: String(index), label })),
    )

    this.applyMonthlySelection(
      monthlyWeekInputs,
      monthlyWeekdayInputs,
      frontmatter,
    )

    const monthlyDateGroup = form.createDiv( {
      cls: "form-group routine-form__monthly-date",
      attr: { "data-kind": "monthly_date" },
    })
    const monthdayLabel = monthlyDateGroup.createEl("label", {
      text: this.tv("fields.monthDaysLabel", "Dates (multi-select):"),
    })
    monthdayLabel.classList.add("routine-form__inline-label")
    const monthdaySelect = monthlyDateGroup.createDiv( {
      cls: "routine-monthday-select",
    })
    const monthdayTrigger = monthdaySelect.createEl("button", {
      cls: "form-input routine-monthday-trigger",
      attr: {
        type: "button",
        "aria-haspopup": "listbox",
        "aria-expanded": "false",
      },
    })
    const monthdayDropdown = monthdaySelect.createDiv( {
      cls: "routine-monthday-dropdown is-hidden",
    })
    const monthdayOptions = monthdayDropdown.createDiv( {
      cls: "routine-monthday-options",
    })
    const monthdayCheckboxes: HTMLInputElement[] = []
    for (let day = 1; day <= 31; day += 1) {
      const option = monthdayOptions.createEl("label", {
        cls: "routine-monthday-option",
      })
      const checkbox = option.createEl("input", {
        type: "checkbox",
        attr: { value: String(day) },
      })
      option.createSpan( {
        text: this.tv("labels.monthdayNth", "{day}", { day }),
        cls: "routine-monthday-option__label",
      })
      monthdayCheckboxes.push(checkbox)
    }
    {
      const option = monthdayOptions.createEl("label", {
        cls: "routine-monthday-option",
      })
      const checkbox = option.createEl("input", {
        type: "checkbox",
        attr: { value: "last" },
      })
      option.createSpan( {
        text: this.tv("labels.monthdayLast", "Last day"),
        cls: "routine-monthday-option__label",
      })
      monthdayCheckboxes.push(checkbox)
    }
    this.applyMonthlyDateSelection(monthdayCheckboxes, frontmatter)
    const updateMonthdayTrigger = () => {
      const selected = this.normalizeMonthdaySelection(
        this.getCheckedMonthdays(monthdayCheckboxes),
      )
      const label =
        this.formatMonthdayList(selected) ??
        t("taskChuteView.labels.routineMonthdayUnset", "No date set")
      monthdayTrigger.textContent = label
      monthdayTrigger.classList.toggle("is-empty", selected.length === 0)
    }
    updateMonthdayTrigger()
    monthdayCheckboxes.forEach((checkbox) => {
      checkbox.addEventListener("change", updateMonthdayTrigger)
    })
    const openMonthdayDropdown = () => {
      monthdayDropdown.classList.remove("is-hidden")
      monthdayTrigger.setAttribute("aria-expanded", "true")
    }
    const closeMonthdayDropdown = () => {
      monthdayDropdown.classList.add("is-hidden")
      monthdayTrigger.setAttribute("aria-expanded", "false")
    }
    monthdayTrigger.addEventListener("click", (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (monthdayDropdown.classList.contains("is-hidden")) {
        openMonthdayDropdown()
      } else {
        closeMonthdayDropdown()
      }
    })
    const handleMonthdayOutsideClick = (event: MouseEvent) => {
      if (!monthdaySelect.contains(event.target as Node)) {
        closeMonthdayDropdown()
      }
    }
    // Use capture phase so outside-click detection still runs even when
    // modal overlay stops bubbling click events.
    modalDocument.addEventListener("click", handleMonthdayOutsideClick, true)
    this.monthdayOutsideClickHandler = handleMonthdayOutsideClick
    this.monthdayOutsideClickDocument = modalDocument

    const updateVisibility = () => {
      const selected = this.normalizeRoutineType(typeSelect.value)
      const isWeekly = selected === "weekly"
      const isMonthly = selected === "monthly"
      const isMonthlyDate = selected === "monthly_date"
      weeklyGroup.classList.toggle("is-hidden", !isWeekly)
      monthlyLabel.classList.toggle("is-hidden", !isMonthly)
      monthlyGroup.classList.toggle("is-hidden", !isMonthly)
      monthlyDateGroup.classList.toggle("is-hidden", !isMonthlyDate)
      if (!isMonthlyDate) {
        monthdayDropdown.classList.add("is-hidden")
        monthdayTrigger.setAttribute("aria-expanded", "false")
      }
    }
    updateVisibility()
    typeSelect.addEventListener("change", updateVisibility)

    if (frontmatter.ai_task === true) {
      this.obsidianTaskLinkFields = createObsidianTaskLinkFields({
        parent: form,
        doc: modalDocument,
        app: this.app,
        initialValue: frontmatter.obsidian_sync,
        excludePath: this.file.path,
        taskFolderPath: peekTaskFolder(this.plugin.pathManager) ?? undefined,
      })
    }

    // LEV-338: e.g. a daily stand-up that opens the meeting when it starts.
    this.taskActionsFields = createTaskActionsFields({
      parent: form,
      app: this.app,
      frontmatter: frontmatter,
      // Lightweight plugin stand-ins can come without settings.
      aiAvailability: (this.plugin as Partial<TaskChutePluginLike>).settings
        ? evaluateAiTaskAvailability(this.plugin)
        : { available: false, reason: "disabled" },
      taskFolderPath: peekTaskFolder(this.plugin.pathManager) ?? undefined,
      excludePath: this.file.path,
      showHeading: true,
      proUpgrade:
        (this.plugin as Partial<TaskChutePluginLike>).settings && shouldOfferProUpgrade(this.plugin)
          ? { app: this.app, pluginId: this.plugin.manifest.id }
          : null,
    })

    const readValues = (): RoutineDialogValues => ({
      recurrence: [
        this.normalizeRoutineType(typeSelect.value),
        this.getCheckedDays(weekdayInputs),
        this.getCheckedWeeks(monthlyWeekInputs),
        this.getCheckedDays(monthlyWeekdayInputs),
        this.getCheckedMonthdays(monthdayCheckboxes),
      ],
      interval: intervalInput.value,
      time: timeInput.value,
      start: startInput.value,
      end: endInput.value,
      enabled: enabledToggle.checked,
      taskLink: this.obsidianTaskLinkFields?.getValue(),
      actions: this.taskActionsFields?.getValue(),
    })
    const opened = readValues()

    // Cancel is declared first so the row reads Cancel-then-Save like every
    // other dialog; this one used to build them the other way round.
    let saveButton!: HTMLButtonElement
    let cancelButton!: HTMLButtonElement
    createModalFooter(this.contentEl, [
      {
        text: this.tv("fields.cancelButton", "Cancel"),
        role: "cancel",
        ref: (button) => {
          cancelButton = button
        },
      },
      {
        text: this.tv("fields.saveButton", "Save"),
        role: "primary",
        ref: (button) => {
          saveButton = button
        },
      },
    ])

    saveButton.addEventListener("click", () => {
      void (async () => {
        const errors: string[] = []
        const obsidianTaskLinkError = this.obsidianTaskLinkFields?.validate()
        if (obsidianTaskLinkError) errors.push(obsidianTaskLinkError)
        const taskActionsError = this.taskActionsFields?.validate()
        if (taskActionsError) errors.push(taskActionsError)
        const routineType = this.normalizeRoutineType(typeSelect.value)
        const interval = Math.max(1, Number(intervalInput.value || 1))
        if (!Number.isFinite(interval) || interval < 1) {
          errors.push(
            this.tv(
              "errors.intervalInvalid",
              "Interval must be an integer of 1 or greater.",
            ),
          )
        }

        const resolvedStart = this.resolveDateInputValue(startInput)
        const resolvedEnd = this.resolveDateInputValue(endInput)
        const start = resolvedStart ?? ""
        const end = resolvedEnd ?? ""
        if (resolvedStart === null) {
          errors.push(
            this.tv(
              "errors.startDateFormat",
              `Start date must use ${DATE_FORMAT_DISPLAY} format.`,
            ),
          )
        }
        if (resolvedEnd === null) {
          errors.push(
            this.tv(
              "errors.endDateFormat",
              `End date must use ${DATE_FORMAT_DISPLAY} format.`,
            ),
          )
        }
        if (start && end && start > end) {
          errors.push(
            this.tv(
              "errors.endBeforeStart",
              "End date must be on or after the start date.",
            ),
          )
        }

        const weeklyDays = this.getCheckedDays(weekdayInputs)
        const monthlyWeeks = this.getCheckedWeeks(monthlyWeekInputs)
        const monthlyWeekdays = this.getCheckedDays(monthlyWeekdayInputs)
        const monthlyDates = this.getCheckedMonthdays(monthdayCheckboxes)

        if (routineType === "weekly" && weeklyDays.length === 0) {
          errors.push(
            this.tv("errors.weeklyRequiresDay", "Select at least one weekday."),
          )
        } else if (routineType === "monthly") {
          if (monthlyWeeks.length === 0) {
            errors.push(
              this.tv(
                "errors.monthlyRequiresWeek",
                "Select at least one week.",
              ),
            )
          }
          if (monthlyWeekdays.length === 0) {
            errors.push(
              this.tv(
                "errors.monthlyRequiresWeekday",
                "Select at least one weekday.",
              ),
            )
          }
        } else if (routineType === "monthly_date") {
          if (monthlyDates.length === 0) {
            errors.push(
              this.tv(
                "errors.monthlyDateRequiresDay",
                "Select at least one date.",
              ),
            )
          }
        }

        if (errors.length > 0) {
          new Notice(errors[0])
          return
        }

        let updatedFrontmatter: RoutineFrontmatter | null = null

        await this.app.fileManager.processFrontMatter(
          this.file,
          (fm: RoutineFrontmatter) => {
            const keepOthers = guardFrontmatter(
              frontmatter,
              fm,
              [
                ...editedRoutineSettings(opened, readValues()),
                { edited: false, keys: ["isRoutine"] },
              ],
            )
            // Prepare changes
            const changes: Record<string, unknown> = {
              routine_type: routineType,
              routine_interval: interval,
              routine_enabled: enabledToggle.checked,
            }

            const timeValue = (timeInput.value || "").trim()
            if (timeValue) {
              setScheduledTime(changes, timeValue, { preferNew: true })
            }

            if (start) changes.routine_start = start
            if (end) changes.routine_end = end

            // Apply cleanup to remove target_date if routine settings changed
            // Using record access to check legacy target_date field
            const fmRecord = fm as Record<string, unknown>
            const targetDate = fmRecord["target_date"]
            const previousTargetDate =
              typeof targetDate === "string" && targetDate.length > 0
                ? targetDate
                : undefined
            const hadTargetDate = previousTargetDate !== undefined
            const wasEnabled = fm.routine_enabled !== false
            const cleaned = TaskValidator.cleanupOnRoutineChange(fm, changes)
            const hadTemporaryMoveDate = !!fm.temporary_move_date

            applyRoutineFrontmatterMerge(fm, cleaned, {
              hadTargetDate,
              hadTemporaryMoveDate,
            })

            // Clean up values that should be removed
            if (!timeValue) setScheduledTime(fm, undefined, { preferNew: true })
            if (!start) delete fm.routine_start
            if (!end) delete fm.routine_end

            delete fm.weekday
            delete fm.weekdays
            delete fm.monthly_week
            delete fm.monthly_weekday
            delete fm.routine_week
            delete fm.routine_weekday
            delete fm.routine_monthday
            delete fm.routine_monthdays

            if (routineType === "weekly") {
              if (weeklyDays.length === 1) {
                fm.routine_weekday = weeklyDays[0]
              } else if (weeklyDays.length > 1) {
                fm.weekdays = weeklyDays
              }
            } else if (routineType === "monthly") {
              const normalizedWeeks = this.normalizeWeekSelection(monthlyWeeks)
              const normalizedWeekdays = monthlyWeekdays

              if (normalizedWeeks.length > 0) {
                fm.routine_weeks = normalizedWeeks
                if (normalizedWeeks.length === 1) {
                  fm.routine_week = normalizedWeeks[0]
                } else {
                  delete fm.routine_week
                }
              } else {
                delete fm.routine_weeks
              }

              if (normalizedWeekdays.length > 0) {
                fm.routine_weekdays = normalizedWeekdays
                if (normalizedWeekdays.length === 1) {
                  fm.routine_weekday = normalizedWeekdays[0]
                } else {
                  delete fm.routine_weekday
                }
              } else {
                delete fm.routine_weekdays
              }
            } else if (routineType === "monthly_date") {
              const normalizedMonthdays = this.normalizeMonthdaySelection(
                monthlyDates,
              )
              if (normalizedMonthdays.length > 0) {
                fm.routine_monthdays = normalizedMonthdays
                if (normalizedMonthdays.length === 1) {
                  fm.routine_monthday = normalizedMonthdays[0]
                } else {
                  delete fm.routine_monthday
                }
              } else {
                delete fm.routine_monthdays
                delete fm.routine_monthday
              }
            }

            if (!enabledToggle.checked) {
              const newTargetDate = resolveTargetDateOnDisable(
                fmRecord,
                this.getCurrentViewDateString(),
                { wasEnabled, previousTargetDate },
              )
              if (newTargetDate) {
                fmRecord.target_date = newTargetDate
                delete fmRecord.routine_disabled_without_target_date
              } else {
                delete fmRecord.target_date
                fmRecord.routine_disabled_without_target_date = true
              }
            } else {
              delete fmRecord.routine_disabled_without_target_date
            }

            const obsidianTaskLink = this.obsidianTaskLinkFields?.getValue()
            if (obsidianTaskLink) {
              fm.obsidian_sync = obsidianTaskLink
            } else {
              delete fm.obsidian_sync
            }
            if (this.taskActionsFields) {
              applyTaskActionsToFrontmatter(
                fm,
                this.taskActionsFields.getValue(),
              )
            }

            keepOthers()

            // Notify only when target_date is truly removed from final frontmatter
            const finalTargetDate = fmRecord["target_date"]
            const hasFinalTargetDate =
              typeof finalTargetDate === "string" && finalTargetDate.length > 0
            if (hadTargetDate && !hasFinalTargetDate) {
              new Notice(
                this.tv(
                  "notices.legacyTargetDateRemoved",
                  "Removed legacy target_date automatically.",
                ),
              )
            }

            updatedFrontmatter = { ...fm }
            return fm
          },
        )

        await this.handlePostSave(updatedFrontmatter)
        new Notice(this.tv("notices.saved", "Saved."), 1500)
        this.close()
      })().catch((error: unknown) => {
        if (!(error instanceof ChangedElsewhereError)) throw error
        noticeChangedElsewhere()
      })
    })

    cancelButton.addEventListener("click", () => this.close())
  }

  private getFrontmatterSnapshot(): RoutineFrontmatter {
    const raw = this.app.metadataCache.getFileCache(this.file)?.frontmatter
    if (raw && typeof raw === "object") {
      return { ...(raw as RoutineFrontmatter) }
    }
    return {
      isRoutine: true,
      name: this.file.basename ?? "untitled",
    }
  }

  private normalizeRoutineType(type: unknown): RoutineType {
    if (type === "weekly" || type === "monthly" || type === "monthly_date") {
      return type
    }
    return "daily"
  }

  private normalizeWeekSelection(weeks: RoutineWeek[]): RoutineWeek[] {
    return weeks.filter(
      (week): week is RoutineWeek =>
        week === "last" ||
        (typeof week === "number" && week >= 1 && week <= 5),
    )
  }

  private normalizeMonthdaySelection(
    days: Array<number | "last">,
  ): RoutineMonthday[] {
    return days
      .filter(
        (day): day is RoutineMonthday =>
          day === "last" || (typeof day === "number" && day >= 1 && day <= 31),
      )
      .sort((a, b) => {
        if (a === "last") return 1
        if (b === "last") return -1
        return a - b
      })
  }

  private getCheckedDays(inputs: HTMLInputElement[]): number[] {
    return inputs
      .filter((input) => input.checked)
      .map((input) => parseInt(input.value, 10))
      .filter((value) => !isNaN(value))
  }

  private getCheckedWeeks(inputs: HTMLInputElement[]): RoutineWeek[] {
    return inputs
      .filter((input) => input.checked)
      .map((input) => {
        if (input.value === "last") return "last"
        return parseInt(input.value, 10)
      })
      .filter((value): value is RoutineWeek => value === "last" || !isNaN(value))
  }

  private getCheckedMonthdays(inputs: HTMLInputElement[]): Array<number | "last"> {
    return inputs
      .filter((input) => input.checked)
      .map((input) => {
        if (input.value === "last") return "last"
        return parseInt(input.value, 10)
      })
      .filter((value): value is number | "last" => value === "last" || !isNaN(value))
  }

  private getWeeklySelection(frontmatter: RoutineFrontmatter): number[] {
    const routineWeekday = frontmatter.routine_weekday
    const weekdays = frontmatter.weekdays ?? (frontmatter as Record<string, unknown>).weekdays
    // Legacy: old format used 'weekday' (singular) instead of 'weekdays' or 'routine_weekday'
    const legacyWeekday = (frontmatter as Record<string, unknown>).weekday
    if (Array.isArray(weekdays)) {
      return weekdays.filter((v): v is number => typeof v === "number")
    }
    if (typeof routineWeekday === "number") {
      return [routineWeekday]
    }
    // Fallback to legacy weekday
    if (typeof legacyWeekday === "number") {
      return [legacyWeekday]
    }
    return []
  }

  private getMonthlyWeekSet(frontmatter: RoutineFrontmatter): Set<string> {
    const weeks = frontmatter.routine_weeks
    const week = frontmatter.routine_week
    const legacyWeek = this.getLegacyMonthlyWeek(frontmatter)
    // Legacy: old format used 'monthly_weeks' (plural) array
    const legacyWeeks = (frontmatter as Record<string, unknown>).monthly_weeks
    const result = new Set<string>()
    if (Array.isArray(weeks)) {
      weeks.forEach((w) => result.add(String(w)))
    } else if (Array.isArray(legacyWeeks)) {
      // Fallback to legacy monthly_weeks array
      legacyWeeks.forEach((w) => {
        if (w === "last") {
          result.add("last")
          return
        }
        const asNumber =
          typeof w === "number"
            ? w
            : typeof w === "string" && w.trim() !== ""
              ? Number(w)
              : NaN
        if (Number.isFinite(asNumber)) {
          // Legacy monthly_weeks used 0-based indexing (0..4)
          if (asNumber >= 0 && asNumber <= 4) {
            result.add(String(asNumber + 1))
          } else if (asNumber >= 1 && asNumber <= 5) {
            result.add(String(asNumber))
          }
        }
      })
    } else if (week !== undefined) {
      result.add(String(week))
    } else if (legacyWeek !== undefined) {
      result.add(String(legacyWeek))
    }
    return result
  }

  private getMonthlyWeekdaySet(frontmatter: RoutineFrontmatter): Set<string> {
    const weekdays = frontmatter.routine_weekdays
    const weekday = frontmatter.routine_weekday
    const legacyWeekday = (frontmatter as Record<string, unknown>).monthly_weekday
    const legacyWeekdays = (frontmatter as Record<string, unknown>).monthly_weekdays
    const result = new Set<string>()
    if (Array.isArray(weekdays)) {
      weekdays.forEach((w) => result.add(String(w)))
    } else if (Array.isArray(legacyWeekdays)) {
      legacyWeekdays.forEach((w) => {
        const asNumber =
          typeof w === "number"
            ? w
            : typeof w === "string" && w.trim() !== ""
              ? Number(w)
              : NaN
        if (Number.isFinite(asNumber)) {
          result.add(String(asNumber))
        }
      })
    } else if (weekday !== undefined) {
      result.add(String(weekday))
    } else if (typeof legacyWeekday === "number") {
      result.add(String(legacyWeekday))
    }
    return result
  }

  private getMonthlyMonthday(frontmatter: RoutineFrontmatter): number | "last" | undefined {
    const monthday = frontmatter.routine_monthday
    if (monthday === "last" || (typeof monthday === "number" && monthday >= 1 && monthday <= 31)) {
      return monthday
    }
    return undefined
  }

  private getMonthlyMonthdaySet(frontmatter: RoutineFrontmatter): Set<string> {
    const monthdays = frontmatter.routine_monthdays
    const monthday = this.getMonthlyMonthday(frontmatter)
    const result = new Set<string>()
    if (Array.isArray(monthdays)) {
      monthdays.forEach((d) => result.add(String(d)))
    } else if (monthday !== undefined) {
      result.add(String(monthday))
    }
    return result
  }

  private getLegacyMonthlyWeek(frontmatter: RoutineFrontmatter): RoutineWeek | undefined {
    const record = frontmatter as Record<string, unknown>
    const legacy = record.monthly_week
    if (legacy === "last") return "last"
    if (typeof legacy === "number") {
      // Legacy monthly_week uses 0-based indexing (0..4)
      // Convert to 1-based (1..5) to match current format
      if (legacy >= 0 && legacy <= 4) {
        return (legacy + 1) as RoutineWeek
      }
      // Also accept already-converted 1..5 values for safety
      if (legacy >= 1 && legacy <= 5) {
        return legacy as RoutineWeek
      }
    }
    return undefined
  }

  private createChipFieldset(
    parent: HTMLElement,
    labelText: string,
    options: Array<{ value: string; label: string }>,
  ): HTMLInputElement[] {
    const fieldset = parent.createDiv( { cls: "routine-chip-fieldset" })
    fieldset.createDiv( { cls: "routine-chip-fieldset__label", text: labelText })
    const chipContainer = fieldset.createDiv( { cls: "routine-chip-fieldset__chips" })
    return options.map(({ value, label }) => {
      const chip = chipContainer.createEl("label", { cls: "routine-chip" })
      const checkbox = chip.createEl("input", {
        type: "checkbox",
        value,
      })
      chip.createSpan( { text: label, cls: "routine-chip__text" })
      return checkbox
    })
  }

  private applyWeeklySelection(
    inputs: HTMLInputElement[],
    frontmatter: RoutineFrontmatter,
  ): void {
    const selected = this.getWeeklySelection(frontmatter)
    inputs.forEach((input) => {
      input.checked = selected.includes(parseInt(input.value, 10))
    })
  }

  private applyMonthlySelection(
    weekInputs: HTMLInputElement[],
    weekdayInputs: HTMLInputElement[],
    frontmatter: RoutineFrontmatter,
  ): void {
    const weekSet = this.getMonthlyWeekSet(frontmatter)
    const weekdaySet = this.getMonthlyWeekdaySet(frontmatter)
    weekInputs.forEach((input) => {
      input.checked = weekSet.has(input.value)
    })
    weekdayInputs.forEach((input) => {
      input.checked = weekdaySet.has(input.value)
    })
  }

  private applyMonthlyDateSelection(
    inputs: HTMLInputElement[],
    frontmatter: RoutineFrontmatter,
  ): void {
    const monthdaySet = this.getMonthlyMonthdaySet(frontmatter)
    inputs.forEach((input) => {
      input.checked = monthdaySet.has(input.value)
    })
  }

  private formatMonthdayList(days: Array<number | "last">): string | null {
    if (days.length === 0) return null
    return days
      .map((d) =>
        d === "last"
          ? this.tv("labels.monthdayLast", "Last day")
          : this.tv("labels.monthdayNth", "{day}", { day: d }),
      )
      .join(", ")
  }

  private async handlePostSave(
    updatedFrontmatter: RoutineFrontmatter | null,
  ): Promise<void> {
    if (this.onSaved && updatedFrontmatter) {
      this.onSaved(updatedFrontmatter)
    }
    await this.refreshTaskView()
  }

  private async refreshTaskView(): Promise<void> {
    const leaves = this.app.workspace.getLeavesOfType("taskchute-view")
    for (const leaf of leaves) {
      const view = leaf.view as TaskChuteViewLike | undefined
      if (view && typeof view.reloadTasksAndRestore === "function") {
        await view.reloadTasksAndRestore({ runBoundaryCheck: true })
      }
    }
  }

  private getCurrentViewDateString(): string {
    const activeLeaf = this.app.workspace.getMostRecentLeaf?.()
    const activeView = activeLeaf?.view as TaskChuteViewLike | undefined
    const activeDate = activeView?.currentDate
    if (activeDate instanceof Date && !Number.isNaN(activeDate.getTime())) {
      const y = activeDate.getFullYear()
      const m = String(activeDate.getMonth() + 1).padStart(2, "0")
      const d = String(activeDate.getDate()).padStart(2, "0")
      return `${y}-${m}-${d}`
    }

    const leaves = this.app.workspace.getLeavesOfType("taskchute-view")
    const view = leaves[0]?.view as TaskChuteViewLike | undefined
    const currentDate = view?.currentDate
    if (currentDate instanceof Date && !Number.isNaN(currentDate.getTime())) {
      const y = currentDate.getFullYear()
      const m = String(currentDate.getMonth() + 1).padStart(2, "0")
      const d = String(currentDate.getDate()).padStart(2, "0")
      return `${y}-${m}-${d}`
    }
    return getToday()
  }

  private createDateInputWithIcon(
    container: HTMLElement,
    value: string,
    ariaLabel: string,
  ): HTMLInputElement {
    const wrapper = container.createDiv( { cls: "form-input-icon-wrapper" })
    const localeCode = getCurrentLocale() === "ja" ? "ja-JP" : "en-US"
    const placeholder = this.tv("fields.datePlaceholder", "YYYY-MM-DD")
    const displayInput = wrapper.createEl("input", {
      type: "text",
      cls: "form-input--date form-input--bare",
      value: this.formatDateForDisplay(value),
      attr: {
        placeholder,
        "aria-label": ariaLabel,
      },
    })
    displayInput.setAttribute("inputmode", "numeric")
    displayInput.setAttribute("autocomplete", "off")

    const input = wrapper.createEl("input", {
      type: "date",
      cls: "form-input--date form-input--date-native",
      value,
    })
    input.setAttribute("lang", localeCode)
    input.setAttribute("tabindex", "-1")
    input.setAttribute("aria-hidden", "true")

    const extendedInput = input as HTMLInputElement & { __displayInput?: HTMLInputElement }
    extendedInput.__displayInput = displayInput

    const syncDisplayFromNative = () => {
      displayInput.value = this.formatDateForDisplay(input.value)
    }
    const syncNativeFromDisplay = () => {
      const normalized = this.normalizeDateInputText(displayInput.value)
      if (normalized === null) return
      input.value = normalized
      displayInput.value = this.formatDateForDisplay(normalized)
    }
    input.addEventListener("change", syncDisplayFromNative)
    displayInput.addEventListener("change", syncNativeFromDisplay)
    displayInput.addEventListener("blur", syncNativeFromDisplay)

    const button = wrapper.createEl("button", {
      type: "button",
      cls: "form-input-icon-button",
      attr: {
        "aria-label": ariaLabel,
        title: ariaLabel,
      },
    })
    attachCalendarButtonIcon(button)
    button.addEventListener("click", (event) => {
      event.preventDefault()
      event.stopPropagation()
      const picker = input as HTMLInputElement & { showPicker?: () => void }
      if (picker.showPicker) {
        picker.showPicker()
      } else {
        input.focus()
        input.click()
      }
    })
    return input
  }

  private resolveDateInputValue(input: HTMLInputElement): string | null {
    const displayInput = (input as HTMLInputElement & { __displayInput?: HTMLInputElement }).__displayInput
    const raw = (displayInput?.value ?? input.value ?? "").trim()
    const normalized = this.normalizeDateInputText(raw)
    if (normalized === null) return null
    input.value = normalized
    if (displayInput) {
      displayInput.value = this.formatDateForDisplay(normalized)
    }
    return normalized
  }

  private normalizeDateInputText(raw: string): string | null {
    if (!raw) return ""
    const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (isoMatch) {
      return this.toIsoDate(
        parseInt(isoMatch[1] ?? "", 10),
        parseInt(isoMatch[2] ?? "", 10),
        parseInt(isoMatch[3] ?? "", 10),
      )
    }
    const slashYmdMatch = raw.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/)
    if (slashYmdMatch) {
      return this.toIsoDate(
        parseInt(slashYmdMatch[1] ?? "", 10),
        parseInt(slashYmdMatch[2] ?? "", 10),
        parseInt(slashYmdMatch[3] ?? "", 10),
      )
    }
    if (getCurrentLocale() !== "ja") {
      const slashMdyMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
      if (slashMdyMatch) {
        return this.toIsoDate(
          parseInt(slashMdyMatch[3] ?? "", 10),
          parseInt(slashMdyMatch[1] ?? "", 10),
          parseInt(slashMdyMatch[2] ?? "", 10),
        )
      }
    }
    return null
  }

  private toIsoDate(year: number, month: number, day: number): string | null {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
    if (month < 1 || month > 12 || day < 1 || day > 31) return null
    const date = new Date(year, month - 1, day)
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
    return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`
  }

  private formatDateForDisplay(value: string): string {
    if (!value) return ""
    if (getCurrentLocale() === "ja") return value.replace(/-/g, "/")
    return value
  }
}
