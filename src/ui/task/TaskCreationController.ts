import { ChangedElsewhereError, noticeChangedElsewhere } from "@/utils/changedElsewhere"
import { renderProUpgradePrompt, shouldOfferProUpgrade } from "@/features/license/ui/ProUpgradePrompt"
import { describeTaskGoalPath } from "@/features/goal/GoalPath"
import { goalFolderForUi, setNoteGoal } from "@/features/goal/GoalLinks"
import { ProjectInstructionsProvider } from "@/features/project/instructions/ProjectInstructionsProvider"
import { App, Notice, TFile } from 'obsidian'
import { isAmbiguousFolderError, peekLogFolder } from "@/services/folderNames"
import { notifyNoteChanged, readRowNote, requireTaskNote } from "@/services/taskNoteIdentity"
import { getCurrentLocale, t, type ScopedKey, type ScopedTranslator } from "@/i18n"
import {
  TaskNameAutocomplete,
  TaskNameSelectionDetail,
  TaskNameSuggestion,
} from "../components/TaskNameAutocomplete"
import { createNameModal } from "../components/NameModal"
import type {
  CreateTaskFileAiTaskOptions,
  TaskCreationService,
} from "@/features/core/services/TaskCreationService"
import type { TaskReuseService } from "@/features/core/services/TaskReuseService"
import { normalizeReminderTime } from "@/features/reminder/services/ReminderFrontmatterService"
import { isAiTaskFeatureAvailable } from "@/features/ai-task/availability"
import {
  formatAiTaskAmbientDateKey,
  getSharedAiTaskAmbientScheduleStateStore,
  resolveAiTaskAmbientIdentity,
} from "@/features/ai-task/services/AiTaskAmbientScheduleStateStore"
import { extractTaskIdFromFrontmatter } from "@/services/TaskIdManager"
import type { AiTaskHost } from "@/features/ai-task/types"
import { getAiAgent } from "@/features/ai-task/agents"
import {
  listModalAiAgents,
  resolveDefaultAiHost,
} from "@/features/ai-task/config/enabledAgents"
import type {
  AiTaskEditService,
  AiTaskEditValue,
} from "@/features/ai-task/services/AiTaskEditService"
import {
  AI_REASONING_BUDGETS,
  isSafeAiModelId,
  buildReasoningArgs,
  getAvailableReasoningModes,
  type AiReasoningBudget,
  type AiReasoningMode,
} from "@/features/ai-task/config/AiTaskAdvancedOptions"
import {
  AI_EXEC_MODE_VARIANTS,
  DEFAULT_AI_EXEC_MODE,
  decodeAiTaskArgs,
  leavesExecMode,
} from "@/features/ai-task/config/AiTaskArgsCodec"
import { agentLabel } from "@/features/ai-task/chat/chatWording"
import type {
  MonthlyDayStateFile,
  TaskChutePluginLike,
  TaskNameValidator,
  DeletedInstance,
  TaskInstance,
} from "@/types"
import { addMinutesToTime } from "@/utils/date"
import {
  WorkingDirectoryHistory,
  normalizeDirectoryPath,
  normalizeDirectoryPathForComparison,
} from "@/features/ai-task/services/WorkingDirectoryHistory"
import { ElectronDirectoryPicker } from "@/features/ai-task/services/ElectronDirectoryPicker"
import { WorkingDirectorySelectController } from "@/features/ai-task/ui/WorkingDirectorySelectController"
import { agentDefaults, modelEfforts } from "@/features/ai-task/config/aiLaunchChoice"
import { AiModelCatalog } from "@/features/ai-task/models/AiModelCatalog"
import { AiModelSelectController } from "@/features/ai-task/ui/AiModelSelectController"
import { AiAutoModeNote } from "@/features/ai-task/ui/AiAutoModeNote"
import { renderAiAgentIcon } from "@/features/ai-task/ui/agentIcons"
import {
  approveFolderOnThisDevice,
  folderKey,
  isFolderApprovedOnThisDevice,
  resolveTaskFolder,
} from "@/features/ai-task/services/AiFolderConsent"
import type { RecipeService } from "@/features/recipe/services/RecipeService"
import { normalizeRecipeReference } from "@/features/recipe/services/RecipeService"
import { readLinkedGoal } from "@/features/goal/EffectiveGoal"
import { closeOpenLinkPanel, createLinkRow, type LinkRow } from "./AiTaskLinkRows"
import { goalCandidates, projectCandidates, recipeCandidates, type RecipeCandidate } from "./aiTaskLinkCandidates"
import { renderTreeView, type TreeViewNode } from "@/ui/components/tree/TreeView"

export interface DeletedTaskRestoreCandidate {
  entry: DeletedInstance
  displayTitle: string
  fileExists: boolean
}

export interface CreatedTaskTarget {
  path: string
  instanceId?: string
}

interface ReuseWrite {
  folder: string
  day: string
  path: string
  instanceId: string
}

interface TaskCreationAdvancedOptions {
  onReuseWrite?: (instanceId: string) => void
  scheduledTime?: string
  reminderTime?: string | null
  openCalendarAfterCreate?: boolean
}

export interface TaskCreationControllerHost {
  tv: ScopedTranslator<"taskChuteView">
  getTaskNameValidator: () => TaskNameValidator
  taskCreationService: TaskCreationService
  aiTaskEditService: AiTaskEditService
  taskReuseService: TaskReuseService
  hasInstanceForPathToday: (path: string) => boolean
  duplicateInstanceForPath: (
    path: string,
    options?: TaskCreationAdvancedOptions,
    selected?: () => TFile | undefined,
  ) => Promise<CreatedTaskTarget | null>
  invalidateDayStateCache: (dateKey: string) => void
  registerAutocompleteCleanup: (cleanup: () => void) => void
  reloadTasksAndRestore: (options?: {
    runBoundaryCheck?: boolean
  }) => Promise<void>
  getCurrentDateString: () => string
  app: App
  plugin: TaskChutePluginLike
  getDocumentContext?: () => {
    doc: Document
    win: Window
  }
  findDeletedTaskRestoreCandidate?: (taskName: string) => DeletedTaskRestoreCandidate | null
  restoreDeletedTaskCandidate?: (candidate: DeletedTaskRestoreCandidate) => Promise<boolean>
  openGoogleCalendarExportForCreatedTask?: (target: CreatedTaskTarget) => Promise<void> | void
  getAiTaskDefaultWorkingDirectory?: () => string
  getAiTaskWorkingDirectoryCandidates?: () => string[]
  selectAiTaskDirectory?: (defaultPath?: string) => Promise<string | null>
  /** The task list's human / AI / mixed filter (LEV-396). */
  getAiTaskBoardView?: () => "human" | "ai" | "mixed"
  /** Shows the list, human or AI, that the task of this note is on. */
  showBoardOf?: (path: string) => void
  recipeService?: RecipeService
}

type CreationMode = "reuse" | "copy"

/** Human vs AI task selector state of the add-task modal (U3) */
type TaskType = "human" | "ai"
/** Of the mode select: the note names none. */
const UNSET_EXEC_MODE = ""

/** Live view of the AI-mode controls; null when the feature is unavailable */
interface AiTaskControls {
  typeGroup: HTMLElement
  section: HTMLElement
  isAiMode(): boolean
  /**
   * Reuse mode ignores the AI configuration entirely (the reused note keeps
   * its own frontmatter), so — mirroring the reference QuestCreateModal —
   * the type selector and AI section hide while it is active.
   */
  setReuseActive(active: boolean): void
  getScheduledTime(): string | undefined
  getAiTaskOptions(): CreateTaskFileAiTaskOptions
  /** The goal chosen for a new AI task (LEV-421), or null for none. */
  getGoalPath(): string | null
  /** The project chosen for a new AI task, or null for none. */
  getProjectPath(): string | null
  commit(): void
  destroy(): void
}

interface AiTaskControlsInitialValue {
  host: AiTaskHost
  args: string[]
  cwd?: string
  prompt: string
  scheduledTime?: string
  recipePath?: string
  lockTaskType?: boolean
  /** The type selected when the modal opens; defaults to AI when there is an initial value. */
  initialType?: TaskType
  /**
   * Whose AI instructions this task's runs carry (LEV-419): the project's
   * name, or null when none are sent. Undefined (a new task) shows nothing.
   */
  projectInstructions?: { projectName: string } | null
  /**
   * LEV-425: the goal names handed to the AI, top-down; null when the task
   * has no goal. Undefined (goals off, or a new task) shows nothing.
   */
  goalPath?: string[] | null
}

/** Opening the edit modal to change a task's type (#182): what it is now. */
interface TypeChangeOptions {
  currentType: TaskType
}

export default class TaskCreationController {
  constructor(private readonly host: TaskCreationControllerHost) {}

  showAddTaskModal(): void {
    this.showTaskModal()
  }

  async showEditAiTaskModal(inst: TaskInstance): Promise<void> {
    const file = inst.task.file
    if (!file) {
      new Notice(
        this.host.tv(
          "aiTask.notices.editFailed",
          "Could not load or save the AI task settings.",
        ),
      )
      return
    }

    try {
      const target = await this.host.aiTaskEditService.load(
        file,
        inst.task.frontmatter,
        inst.task.displayTitle ?? inst.task.name,
      )
      if (!target) throw new Error("The selected note is not an AI task")
      this.showTaskModal({ target, row: inst })
    } catch (error) {
      console.error("[TaskCreationController] Failed to load AI task", error)
      new Notice(
        this.host.tv(
          "aiTask.notices.editFailed",
          "Could not load or save the AI task settings.",
        ),
      )
    }
  }

  /**
   * ⚙️ → "Change task type" (#182): the edit modal with the human/AI selector
   * shown, opened on the task's current type. A running task cannot change,
   * since its timer and its AI run move together.
   */
  async showChangeTaskTypeModal(inst: TaskInstance): Promise<void> {
    const file = inst.task.file
    if (inst.state === "running") {
      new Notice(
        this.host.tv(
          "changeType.runningNotice",
          "Stop the task before changing its type.",
        ),
      )
      return
    }
    if (!file) {
      new Notice(this.host.tv("changeType.failed", "Could not change the task type."))
      return
    }
    try {
      const frontmatter = inst.task.frontmatter ?? {}
      const target = await this.host.aiTaskEditService.loadForTypeChange(
        file,
        frontmatter,
        inst.task.displayTitle ?? inst.task.name,
      )
      this.showTaskModal({ target, row: inst }, {
        currentType: frontmatter["ai_task"] === true ? "ai" : "human",
      })
    } catch (error) {
      console.error("[TaskCreationController] Failed to load the task for a type change", error)
      new Notice(this.host.tv("changeType.failed", "Could not change the task type."))
    }
  }

  /** "Human task / AI task (Pro)" for a person without a license (LEV-432). */
  private createLockedTaskTypeSelector(doc: Document): HTMLElement {
    const group = doc.win.createDiv()
    group.className = "task-type-group task-type-group--locked"
    const label = doc.win.createDiv()
    label.className = "task-type-label"
    label.textContent = this.host.tv("addTask.typeLabel", "Task type")
    group.appendChild(label)
    const options = doc.win.createDiv()
    options.className = "task-type-options"
    group.appendChild(options)
    const human = doc.win.createEl("button")
    human.type = "button"
    // Human is the type this dialog makes; it shows as chosen like the
    // licensed selector's default.
    human.className = "task-type-option is-selected"
    human.dataset.taskType = "human"
    human.textContent = this.host.tv("addTask.typeHuman", "Human task")
    human.setAttribute("aria-pressed", "true")
    options.appendChild(human)
    const ai = doc.win.createEl("button")
    ai.type = "button"
    ai.className = "task-type-option task-type-option--pro"
    ai.dataset.taskType = "ai"
    ai.textContent = this.host.tv("addTask.typeAiPro", "AI task")
    ai.setAttribute("aria-pressed", "false")
    ai.setAttribute("aria-expanded", "false")
    options.appendChild(ai)
    let prompt: HTMLElement | null = null
    ai.addEventListener("click", (event) => {
      event.preventDefault()
      if (prompt) {
        prompt.remove()
        prompt = null
        ai.setAttribute("aria-expanded", "false")
        return
      }
      prompt = renderProUpgradePrompt(group, {
        app: this.host.plugin.app,
        pluginId: this.host.plugin.manifest.id,
        message: this.host.tv(
          "addTask.aiProMessage",
          "AI tasks, which an AI agent runs for you, need TaskChute Plus Pro.",
        ),
      })
      ai.setAttribute("aria-expanded", "true")
    })
    return group
  }

  /** The goal path the task's runs carry (LEV-425); undefined while goals are off. */
  private describeGoalPath(file: TFile): string[] | null | undefined {
    try {
      const folder = goalFolderForUi(this.host.plugin.settings)
      if (!folder) return undefined
      const app = this.host.plugin.app
      return describeTaskGoalPath(app, file.path, app.metadataCache.getFileCache(file)?.frontmatter, folder)
    } catch (error) {
      console.warn("[TaskCreationController] Could not look up the goal path", error)
      return undefined
    }
  }

  /** Whose AI instructions the task's runs carry (LEV-419); undefined when unknown. */
  private describeProjectInstructions(file: TFile): { projectName: string } | null | undefined {
    try {
      const app = this.host.plugin.app
      return new ProjectInstructionsProvider(
        app,
        () => this.host.plugin.settings.projectTitlePrefix ?? "",
      ).describe(
        file.path,
        app.metadataCache.getFileCache(file)?.frontmatter,
      )
    } catch (error) {
      console.warn("[TaskCreationController] Could not look up the project instructions", error)
      return undefined
    }
  }

  private showTaskModal(edit?: { target: AiTaskEditValue; row: TaskInstance }, typeChange?: TypeChangeOptions): void {
    const editTarget = edit?.target
    const context = this.host.getDocumentContext?.()
    const doc = context?.doc ?? activeDocument
    const win = context?.win ?? window

    const modal = createNameModal({
      title: typeChange && editTarget
        ? this.host.tv("changeType.title", 'Change the type of "{title}"', { title: editTarget.taskName })
        : editTarget
        ? this.host.tv("aiTask.editTitle", "Edit AI task settings")
        : this.host.tv("addTask.title", "Add new task"),
      label: this.host.tv("addTask.nameLabel", "Task name:"),
      placeholder: this.host.tv("addTask.namePlaceholder", "Enter task name"),
      submitText: this.host.tv("buttons.save", "Save"),
      cancelText: t("common.cancel", "Cancel"),
      closeLabel: t("common.close", "Close"),
      app: this.host.app,
    })

    const { input: nameInput, inputGroup: nameGroup, warning: warningMessage, submitButton: saveButton, form, close, onClose } = modal
    // Escape (and a click outside) closes an open goal / project / recipe search, not the dialog.
    modal.addCloseGuard(() => {
      const links = modal.content.querySelector<HTMLElement>(".ai-task-links")
      return links ? closeOpenLinkPanel(links) : false
    })
    const buttonGroup = form.querySelector(".modal-button-container")
    if (editTarget) {
      nameInput.value = editTarget.taskName
      nameInput.readOnly = true
      nameInput.classList.add("task-name-input--readonly")
    }
    // Changing the type does not touch the name: the title already says
    // which task it is, so the (read-only) name field stays out of the way.
    if (typeChange) nameGroup.classList.add("task-name-group", "hidden")

    const modeGroup = doc.win.createDiv()
    modeGroup.className = "task-mode-group hidden"

    const modeLabel = doc.win.createDiv()
    modeLabel.className = "task-mode-label"
    modeLabel.textContent = this.host.tv("addTask.modeLabel", "Mode")
    modeGroup.appendChild(modeLabel)

    const modeOptions = doc.win.createDiv()
    modeOptions.className = "task-mode-options"

    const buildModeOption = (
      value: CreationMode,
      labelText: string,
      checked: boolean,
    ) => {
      const wrapper = doc.win.createEl("label")
      wrapper.className = "task-mode-option"
      const radio = doc.win.createEl("input")
      radio.type = "radio"
      radio.name = "taskCreationMode"
      radio.value = value
      radio.checked = checked
      const span = doc.win.createSpan()
      span.textContent = labelText
      wrapper.appendChild(radio)
      wrapper.appendChild(span)
      return { wrapper, radio }
    }

    const reuseOption = buildModeOption(
      "reuse",
      this.host.tv("addTask.modeReuse", "Reuse existing task"),
      true,
    )
    const copyOption = buildModeOption(
      "copy",
      this.host.tv("addTask.modeCopy", "Create new copy"),
      false,
    )

    modeOptions.appendChild(reuseOption.wrapper)
    modeOptions.appendChild(copyOption.wrapper)
    modeGroup.appendChild(modeOptions)

    const restoreBanner = doc.win.createDiv()
    restoreBanner.className = "task-restore-banner hidden"
    const restoreMessage = doc.win.createDiv()
    restoreMessage.className = "task-restore-message"
    const restoreButton = doc.win.createEl("button")
    restoreButton.type = "button"
    restoreButton.className = "task-restore-button"
    restoreButton.textContent = this.host.tv("addTask.restoreButton", "Restore")
    restoreBanner.appendChild(restoreMessage)
    restoreBanner.appendChild(restoreButton)

    const advancedControls = editTarget ? null : this.createAdvancedControls(doc)

    form.insertBefore(restoreBanner, buttonGroup ?? null)
    if (advancedControls) {
      form.insertBefore(advancedControls.root, restoreBanner)
    }
    form.insertBefore(modeGroup, advancedControls?.root ?? restoreBanner)

    // Human/AI task-type selector + AI-mode section, near the top of the
    // modal (right below the name input). Only present while the AI Task
    // feature is enabled on desktop. syncAiRelatedVisibility is assigned its
    // real body further down (after the reuse-state helpers exist); the
    // controls' construction-time callback runs against this no-op.
    let syncAiRelatedVisibility: () => void = () => undefined
    const aiControls = this.createAiTaskControls(
      doc,
      () => syncAiRelatedVisibility(),
      editTarget
        ? {
          host: editTarget.host,
          args: editTarget.args,
          cwd: editTarget.cwd,
          prompt: editTarget.prompt,
          scheduledTime: editTarget.scheduledTime,
          recipePath: editTarget.recipePath,
          lockTaskType: !typeChange,
          initialType: typeChange?.currentType ?? "ai",
          projectInstructions: this.describeProjectInstructions(editTarget.file),
          goalPath: this.describeGoalPath(editTarget.file),
        }
        : undefined,
      // LEV-396: a new task from the "AI" list starts as an AI task.
      editTarget ? undefined : this.host.getAiTaskBoardView?.() === "ai" ? "ai" : "human",
    )
    let lockedTypeGroup: HTMLElement | null = null
    if (aiControls) {
      form.insertBefore(aiControls.typeGroup, nameGroup.nextSibling)
      form.insertBefore(aiControls.section, aiControls.typeGroup.nextSibling)
    } else if (!editTarget && shouldOfferProUpgrade(this.host.plugin)) {
      // LEV-432: no license (on desktop). The AI choice is shown; picking it
      // explains Pro instead of switching. Nothing of the AI runtime starts.
      lockedTypeGroup = this.createLockedTaskTypeSelector(doc)
      form.insertBefore(lockedTypeGroup, nameGroup.nextSibling)
    }

    let reusePending = false
    let pendingWrite: ReuseWrite | undefined
    let selectedNote: (() => TFile | undefined) | undefined
    let selectedSuggestion: TaskNameSuggestion | null = null
    let selectedValue = ""
    let restoreCandidate: DeletedTaskRestoreCandidate | null = null

    const hasReusableSelection = (): boolean =>
      Boolean(
        selectedSuggestion &&
          selectedSuggestion.type === "task" &&
          selectedSuggestion.path,
      )

    const updateModeGroupVisibility = () => {
      if (hasReusableSelection()) {
        modeGroup.classList.remove("hidden")
      } else {
        modeGroup.classList.add("hidden")
        reuseOption.radio.checked = true
      }
      syncAiRelatedVisibility()
    }

    const resolveCreationMode = (): CreationMode => {
      if (!hasReusableSelection()) {
        return "copy"
      }
      return reuseOption.radio.checked ? "reuse" : "copy"
    }

    if (aiControls) {
      syncAiRelatedVisibility = () => {
        const reuseActive = resolveCreationMode() === "reuse"
        aiControls.setReuseActive(reuseActive)
        // The AI section owns the start time while it is visible, so the
        // duplicated human "Start time"/reminder advanced block hides with
        // it (its reminder would otherwise be computed from a time input
        // the AI section overrides — the carried reminder_time bug). Reuse
        // mode consumes the human block's options, so it comes back there.
        advancedControls?.root.classList.toggle(
          "hidden",
          aiControls.isAiMode() && !reuseActive,
        )
      }
      reuseOption.radio.addEventListener("change", () =>
        syncAiRelatedVisibility(),
      )
      copyOption.radio.addEventListener("change", () =>
        syncAiRelatedVisibility(),
      )
      syncAiRelatedVisibility()
    } else if (lockedTypeGroup) {
      // Reusing an existing note keeps its type, so there is no type to pick.
      const locked = lockedTypeGroup
      syncAiRelatedVisibility = () => {
        locked.classList.toggle("hidden", resolveCreationMode() === "reuse")
      }
      reuseOption.radio.addEventListener("change", () =>
        syncAiRelatedVisibility(),
      )
      copyOption.radio.addEventListener("change", () =>
        syncAiRelatedVisibility(),
      )
      syncAiRelatedVisibility()
    }

    let cleanupAutocomplete: (() => void) | null = null
    if (!editTarget) {
      try {
        const autocomplete = new TaskNameAutocomplete(
          this.host.plugin,
          nameInput,
          nameGroup,
          { doc, win },
        )
        autocomplete.initialize()
        cleanupAutocomplete = () => {
          if (typeof autocomplete.destroy === "function") {
            autocomplete.destroy()
          }
        }
        this.host.registerAutocompleteCleanup(cleanupAutocomplete)
      } catch (error) {
        console.error(
          "[TaskCreationController] Failed to initialize autocomplete",
          error,
        )
      }
    }

    const validationControls = this.setupTaskNameValidation(
      nameInput,
      saveButton,
      warningMessage,
    )

    onClose(() => {
      selectedNote = undefined
      cleanupAutocomplete?.()
      validationControls.dispose()
      aiControls?.destroy()
    })

    nameInput.addEventListener("input", () => {
      if (selectedSuggestion && nameInput.value.trim() !== selectedValue) {
        selectedNote = undefined
        selectedSuggestion = null
        selectedValue = ""
        updateModeGroupVisibility()
      }
      updateRestoreCandidate()
    })

    nameInput.addEventListener(
      "autocomplete-selected",
      (event: Event & { detail?: TaskNameSelectionDetail }) => {
        const detail = (event as CustomEvent<TaskNameSelectionDetail>).detail
        selectedSuggestion = detail?.suggestion ?? null
        selectedNote = undefined
        const path = selectedSuggestion?.type === "task" && selectedSuggestion.path
        const file = path && this.host.app.vault?.getAbstractFileByPath?.(path)
        if (path && file instanceof TFile) {
          const id = () => extractTaskIdFromFrontmatter(this.host.app.metadataCache.getFileCache(file)?.frontmatter)
          const selectedId = id()
          const day = this.host.getCurrentDateString()
          const current = (): TFile | undefined => selectedNote === current && selectedId &&
            this.host.getCurrentDateString() === day && this.host.app.vault.getAbstractFileByPath(path) === file &&
            id() === selectedId ? file : undefined
          selectedNote = current
        }
        selectedValue = detail?.value ?? detail?.suggestion?.name ?? ""
        validationControls.runValidation()
        updateModeGroupVisibility()
        updateRestoreCandidate()
      },
    )

    nameInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") {
        return
      }
      event.preventDefault()
      const validation = this.host
        .getTaskNameValidator()
        .validate(nameInput.value)
      if (!validation.isValid) {
        this.highlightWarning(warningMessage)
      }
    })

    const opened = edit && aiControls
      ? {
          shown: edit.target,
          selection: { file: edit.target.file, taskId: edit.row.task.taskId, row: edit.row },
          scheduledTime: aiControls.getScheduledTime(),
          aiTask: aiControls.getAiTaskOptions(),
        }
      : undefined

    form.addEventListener("submit", (event) => {
      void (async () => {
        event.preventDefault()
        const taskName = nameInput.value.trim()

        if (!taskName) {
          new Notice(
            this.host.tv("forms.nameRequired", "Please enter a task name"),
          )
          return
        }

        if (!this.validateTaskNameBeforeSubmit(nameInput)) {
          this.highlightWarning(warningMessage)
          validationControls.runValidation()
          return
        }

        if (edit) {
          if (!aiControls || !opened) {
            new Notice(
              this.host.tv(
                "aiTask.notices.editFailed",
                "Could not load or save the AI task settings.",
              ),
            )
            return
          }
          const { selection } = opened
          const { file } = selection
          const { app } = this.host
          const checkNote = async () => requireTaskNote(app, selection, await readRowNote(app, file), edit.row)
          saveButton.disabled = true
          if (typeChange && !aiControls.isAiMode()) {
            try {
              if (typeChange.currentType === "ai") {
                await checkNote()
                await this.host.aiTaskEditService.convertToHuman(file, selection)
                await this.host.reloadTasksAndRestore({ runBoundaryCheck: true })
                this.host.showBoardOf?.(file.path)
                new Notice(
                  this.host.tv("changeType.toHuman", "Changed to a human task"),
                )
              }
              close()
            } catch (error) {
              saveButton.disabled = false
              if (notifyNoteChanged(error)) return
              console.error("[TaskCreationController] Failed to change the task type", error)
              new Notice(this.host.tv("changeType.failed", "Could not change the task type."))
            }
            return
          }
          try {
            const scheduledTime = aiControls.getScheduledTime()
            const options = aiControls.getAiTaskOptions()
            await checkNote()
            await this.host.aiTaskEditService.save(file, scheduledTime, options, undefined, opened)
            aiControls.commit()
            if (typeChange?.currentType === "human") {
              this.skipAmbientRunToday(file)
            }
            await this.host.reloadTasksAndRestore({ runBoundaryCheck: true })
            if (typeChange) this.host.showBoardOf?.(file.path)
            new Notice(
              typeChange?.currentType === "human"
                ? this.host.tv("changeType.toAi", "Changed to an AI task")
                : this.host.tv("aiTask.editSaved", "AI task settings saved"),
            )
            close()
          } catch (error) {
            saveButton.disabled = false
            if (notifyNoteChanged(error)) return
            if (error instanceof ChangedElsewhereError) {
              noticeChangedElsewhere()
              return
            }
            console.error("[TaskCreationController] Failed to save AI task", error)
            new Notice(
              this.host.tv(
                "aiTask.notices.editFailed",
                "Could not load or save the AI task settings.",
              ),
            )
          }
          return
        }

        const creationMode = resolveCreationMode()
        // Reuse mode ignores the (hidden) AI configuration entirely — the
        // reused note keeps its own frontmatter — so AI mode is effective
        // only when a new note is actually created.
        const aiMode =
          aiControls?.isAiMode() === true && creationMode !== "reuse"
        let advancedOptions: TaskCreationAdvancedOptions | undefined
        if (aiMode) {
          // The AI section is the single schedule source in AI mode; the
          // human advanced block is hidden and contributes nothing (its
          // reminder would be computed from its own, overridden time).
          const aiScheduledTime = aiControls?.getScheduledTime()
          advancedOptions = aiScheduledTime
            ? { scheduledTime: aiScheduledTime }
            : undefined
        } else {
          advancedOptions = advancedControls?.getOptions(creationMode)
        }

        if (reusePending) return
        if (pendingWrite) {
          // Check the previous submission before using the new selection.
          const write = pendingWrite
          const selection = selectedNote
          reusePending = true
          try {
            const saved = await this.readReuseWrite(write)
            if (!form.isConnected || selection !== selectedNote || taskName !== nameInput.value.trim() ||
                creationMode !== resolveCreationMode()) return
            const current = selection?.()
            if (creationMode === "reuse" && advancedControls?.getOptions(creationMode)?.scheduledTime !== advancedOptions?.scheduledTime) return
            if (!saved) {
              pendingWrite = undefined
            } else if (creationMode !== "reuse" || selectedSuggestion?.path !== write.path ||
                (saved.originalTaskId && (!current || saved.originalTaskId !==
                  extractTaskIdFromFrontmatter(this.host.app.metadataCache.getFileCache(current)?.frontmatter))) ||
                (saved.scheduledTime ?? undefined) !== advancedOptions?.scheduledTime ||
                (saved.reminderTime ?? null) !== (advancedOptions?.reminderTime ?? null)) {
              const when = saved.scheduledTime ? ` ${saved.scheduledTime}` : ""
              new Notice(getCurrentLocale() === "ja"
                ? `${write.path}（${write.day}${when}）は保存済みです。変更は反映していません。閉じて一覧を再読し、保存済みの行を編集してください。`
                : `${write.path} (${write.day}${when}) was saved. Changes were not applied. Close and refresh the list to edit the saved row.`)
              return
            }
          } catch {
            new Notice(getCurrentLocale() === "ja"
              ? "前回の保存を確認できません。一覧と保存先を確認してから再試行してください。"
              : "Could not verify the previous save. Check the list and log folder before retrying.")
            return
          } finally {
            reusePending = false
          }
        }

        let created = false
        if (
          creationMode === "reuse" &&
          selectedSuggestion?.type === "task" &&
          selectedSuggestion.path
        ) {
          reusePending = true
          const path = selectedSuggestion.path
          const day = this.host.getCurrentDateString()
          const selection = selectedNote
          const onReuseWrite = (instanceId: string) => {
            const folder = peekLogFolder(this.host.plugin.pathManager)
            if (!folder || (pendingWrite && pendingWrite.folder !== folder) ||
                selectedNote !== selection || day !== this.host.getCurrentDateString()) {
              throw new Error("Reuse selection changed")
            }
            pendingWrite = { folder, day, path, instanceId }
          }
          created = await this.reuseExistingTask(
            path,
            selection ? { ...advancedOptions, onReuseWrite } : advancedOptions,
            selection,
            pendingWrite,
          )
          if (!created) {
            if (pendingWrite) this.host.invalidateDayStateCache(pendingWrite.day)
            reusePending = false
          }
        } else {
          created = await this.createNewTask(
            taskName,
            30,
            advancedOptions,
            aiMode ? aiControls?.getAiTaskOptions() : undefined,
            aiMode
              ? { goalPath: aiControls?.getGoalPath() ?? null, projectPath: aiControls?.getProjectPath() ?? null }
              : undefined,
          )
        }
        if (created) {
          if (aiMode) aiControls?.commit()
          close()
        } else {
          this.highlightWarning(warningMessage)
          validationControls.runValidation()
        }
      })()
    })

    const hideRestoreBanner = () => {
      restoreCandidate = null
      restoreBanner.classList.add("hidden")
      restoreButton.disabled = false
      restoreButton.textContent = this.host.tv("addTask.restoreButton", "Restore")
    }

    const updateRestoreCandidate = () => {
      if (editTarget) {
        hideRestoreBanner()
        return
      }
      if (typeof this.host.findDeletedTaskRestoreCandidate !== "function") {
        hideRestoreBanner()
        return
      }
      const candidate = this.host.findDeletedTaskRestoreCandidate(nameInput.value.trim())
      if (!candidate) {
        hideRestoreBanner()
        return
      }
      restoreCandidate = candidate
      restoreMessage.textContent = this.host.tv(
        "addTask.restoreBanner",
        "Deleted task \"{title}\" is available to restore.",
        { title: candidate.displayTitle },
      )
      restoreBanner.classList.remove("hidden")
      restoreButton.disabled = false
      restoreButton.textContent = this.host.tv("addTask.restoreButton", "Restore")
    }

    restoreButton.addEventListener("click", () => {
      void (async () => {
        if (!restoreCandidate || typeof this.host.restoreDeletedTaskCandidate !== "function") {
          return
        }
        restoreButton.disabled = true
        restoreButton.textContent = this.host.tv("addTask.restoreButtonWorking", "Restoring...")
        try {
          const restored = await this.host.restoreDeletedTaskCandidate(restoreCandidate)
          if (restored) {
            await this.host.reloadTasksAndRestore({ runBoundaryCheck: true })
            close()
            return
          }
        } catch (error) {
          console.error("[TaskCreationController] restoreDeletedTaskCandidate failed", error)
        }
        restoreButton.disabled = false
        restoreButton.textContent = this.host.tv("addTask.restoreButton", "Restore")
      })()
    })

    updateRestoreCandidate()
  }

  private createAdvancedControls(doc: Document): {
    root: HTMLDetailsElement
    getOptions: (creationMode: CreationMode) => TaskCreationAdvancedOptions | undefined
  } | null {
    if (this.host.plugin.settings.showTaskCreationAdvancedSettings !== true) {
      return null
    }

    const root = doc.win.createEl("details")
    root.className = "task-creation-advanced"

    const summary = doc.win.createEl("summary")
    summary.textContent = this.host.tv("addTask.advancedSummary", "Advanced settings")
    root.appendChild(summary)

    const body = doc.win.createDiv()
    body.className = "task-creation-advanced-body"
    root.appendChild(body)

    const scheduledGroup = doc.win.createDiv()
    scheduledGroup.className = "task-creation-advanced-field"
    const scheduledLabel = doc.win.createEl("label")
    scheduledLabel.className = "form-label"
    scheduledLabel.textContent = this.withTrailingColon(
      this.host.tv("addTask.scheduledTimeLabel", "Start time"),
    )
    const scheduledInput = doc.win.createEl("input")
    scheduledInput.type = "time"
    scheduledInput.className = "form-input task-creation-scheduled-time"
    scheduledGroup.appendChild(scheduledLabel)
    scheduledGroup.appendChild(scheduledInput)
    body.appendChild(scheduledGroup)

    const defaultReminderMinutes = this.getDefaultReminderMinutes()
    const reminderRow = doc.win.createEl("label")
    reminderRow.className = "task-creation-toggle-row task-creation-reminder-row hidden"
    const reminderText = doc.win.createSpan()
    reminderText.textContent = this.withTrailingColon(
      this.host.tv("addTask.reminderToggle", "Set reminder"),
    )
    const reminderToggle = doc.win.createEl("input")
    reminderToggle.type = "checkbox"
    reminderToggle.className = "task-creation-reminder-toggle"
    reminderRow.appendChild(reminderText)
    reminderRow.appendChild(reminderToggle)
    body.appendChild(reminderRow)

    const calendarEnabled = this.host.plugin.settings.googleCalendar?.enabled === true
    const calendarRow = doc.win.createEl("label")
    calendarRow.className = "task-creation-toggle-row task-creation-calendar-row hidden"
    const calendarText = doc.win.createSpan()
    calendarText.textContent = this.withTrailingColon(
      this.host.tv("addTask.calendarToggle", "Register to calendar"),
    )
    const calendarToggle = doc.win.createEl("input")
    calendarToggle.type = "checkbox"
    calendarToggle.className = "task-creation-calendar-toggle"
    calendarRow.appendChild(calendarText)
    calendarRow.appendChild(calendarToggle)
    if (calendarEnabled) {
      body.appendChild(calendarRow)
    }

    const updateScheduledDependentControls = () => {
      const scheduledTime = normalizeReminderTime(scheduledInput.value)
      if (!scheduledTime) {
        reminderToggle.checked = false
        calendarToggle.checked = false
        reminderRow.classList.add("hidden")
        calendarRow.classList.add("hidden")
        return
      }

      reminderRow.classList.remove("hidden")
      if (calendarEnabled) {
        calendarRow.classList.remove("hidden")
      }
    }

    scheduledInput.addEventListener("input", updateScheduledDependentControls)
    updateScheduledDependentControls()

    return {
      root,
      getOptions: () => {
        const scheduledTime = normalizeReminderTime(scheduledInput.value)
        if (!scheduledTime) {
          return undefined
        }
        const reminderTime = reminderToggle.checked
          ? this.calculateReminderTime(scheduledTime, defaultReminderMinutes)
          : null
        const openCalendarAfterCreate =
          calendarEnabled && calendarToggle.checked
        return {
          scheduledTime,
          reminderTime,
          openCalendarAfterCreate,
        }
      },
    }
  }

  /**
   * A task switched to AI today does not start on its own today, even when
   * its start time has passed: saving should not set an AI run going behind
   * the user's back. It starts by itself from its next due day; today it can
   * still be started with ▶️. Marks today as already run for the scheduler.
   */
  private skipAmbientRunToday(file: TFile): void {
    const frontmatter = this.host.app.metadataCache.getFileCache(file)?.frontmatter
    const identity = resolveAiTaskAmbientIdentity({
      taskId: frontmatter ? extractTaskIdFromFrontmatter(frontmatter) : undefined,
      path: file.path,
    })
    if (!identity) return
    getSharedAiTaskAmbientScheduleStateStore(this.host.plugin.app).markExecuted(
      identity,
      formatAiTaskAmbientDateKey(new Date()),
    )
  }

  /**
   * Build the human/AI task-type selector and the AI-mode section of the
   * add-task modal (U3, ports the reference QuestCreateModal). Returns null
   * unless the AI Task feature is enabled on desktop — the human modal is
   * byte-identical in that case. The section reveals, in reference order:
   * the main-agent card grid, the prompt textarea with a live command
   * preview (honest interactive argv: binary + args + quoted prompt head),
   * a start-time input (shown regardless of the advanced-settings flag),
   * and an advanced block (execution mode, AI model, reasoning, working directory).
   * While reuse mode is active (setReuseActive), the selector and section
   * hide — reference parity with QuestCreateModal's reuse branch.
   * onTaskTypeChange fires whenever the human/AI selection flips so the
   * caller can sync visibility it owns (the human advanced block).
   */
  private createAiTaskControls(
    doc: Document,
    onTaskTypeChange: () => void,
    initialValue?: AiTaskControlsInitialValue,
    newTaskType: TaskType = "human",
  ): AiTaskControls | null {
    if (!isAiTaskFeatureAvailable(this.host.plugin)) return null

    const isExistingAiTask = Boolean(initialValue && initialValue.initialType !== "human")
    const initialHost: AiTaskHost =
      isExistingAiTask && initialValue
        ? initialValue.host
        : resolveDefaultAiHost(this.host.plugin.settings)
    const visibleAgents = listModalAiAgents(
      this.host.plugin.settings,
      isExistingAiTask ? initialValue?.host : undefined,
    )
    let taskType: TaskType = initialValue?.initialType ?? (initialValue ? "ai" : newTaskType)
    let selectedHost: AiTaskHost = initialHost
    let reuseActive = false
    const storageApp = this.host.plugin.app as unknown as {
      loadLocalStorage?: (key: string) => unknown
      saveLocalStorage?: (key: string, value: unknown) => void
    }
    // Without a running AI feature (tests), the built-in lists only.
    const modelCatalog =
      this.host.plugin.aiTaskManager?.getModelCatalog() ?? new AiModelCatalog(storageApp)
    // A human task turning into an AI task has no AI settings yet: it starts
    // like a new one. Only a task that already was AI is read back.
    const decodedInitialArgs = initialValue && initialValue.initialType !== "human"
      ? decodeAiTaskArgs(
        initialValue.host,
        initialValue.args,
        // Any model the note names stays selected, listed or not.
        isSafeAiModelId,
      )
      : null
    // An untouched note may name a model or effort no longer in the catalog.
    let keepSavedReasoning = decodedInitialArgs !== null
    let passthroughArgs = [...(decodedInitialArgs?.passthroughArgs ?? [])]
    // The execution-mode tokens as the note has them, kept until the mode is
    // changed, so saving an untouched task writes back exactly what it had.
    let keptExecMode: { id: string; tokens: readonly string[] } | null =
      decodedInitialArgs
        ? { id: leavesExecMode(initialHost, decodedInitialArgs) ? UNSET_EXEC_MODE : decodedInitialArgs.execModeId, tokens: decodedInitialArgs.execModeTokens }
        : null

    // --- Task-type selector -------------------------------------------------
    const typeGroup = doc.win.createDiv()
    typeGroup.className = "task-type-group"
    const typeLabel = doc.win.createDiv()
    typeLabel.className = "task-type-label"
    typeLabel.textContent = this.host.tv("addTask.typeLabel", "Task type")
    typeGroup.appendChild(typeLabel)
    const typeOptions = doc.win.createDiv()
    typeOptions.className = "task-type-options"
    typeGroup.appendChild(typeOptions)

    const buildTypeButton = (value: TaskType, labelText: string) => {
      const button = doc.win.createEl("button")
      button.type = "button"
      button.className = "task-type-option"
      button.dataset.taskType = value
      button.textContent = labelText
      typeOptions.appendChild(button)
      return button
    }
    const humanButton = buildTypeButton(
      "human",
      this.host.tv("addTask.typeHuman", "Human task"),
    )
    const aiButton = buildTypeButton("ai", this.host.tv("addTask.typeAi", "AI task"))

    // --- AI section ---------------------------------------------------------
    const section = doc.win.createDiv()
    section.className = "ai-task-section hidden"

    const buildField = (labelText: string): HTMLElement => {
      const field = doc.win.createDiv()
      field.className = "ai-task-field"
      const label = doc.win.createDiv()
      label.className = "form-label"
      label.textContent = labelText
      field.appendChild(label)
      section.appendChild(field)
      return field
    }

    // A field folded by default: what the AI is handed besides the prompt
    // (the project's instructions, the goal path). The summary names it and
    // says in a word what is sent; opening it shows the details.
    const buildFoldedField = (
      className: string,
      labelText: string,
      summaryNote: string,
    ): HTMLElement => {
      const details = doc.win.createEl("details")
      details.className = `ai-task-field ai-task-folded ${className}`
      const summary = doc.win.createEl("summary")
      summary.className = "ai-task-folded__summary"
      const label = doc.win.createSpan()
      label.className = "form-label ai-task-folded__label"
      label.textContent = labelText
      const note = doc.win.createSpan()
      note.className = "ai-task-folded__note"
      note.textContent = summaryNote
      summary.appendChild(label)
      summary.appendChild(note)
      details.appendChild(summary)
      const body = doc.win.createDiv()
      body.className = "ai-task-folded__body"
      details.appendChild(body)
      section.appendChild(details)
      return body
    }

    // Main-agent card grid with official brand SVG logos.
    const agentField = buildField(
      this.host.tv("addTask.aiAgentLabel", "Main agent"),
    )
    const agentGrid = doc.win.createDiv()
    agentGrid.className = "ai-task-agent-grid"
    agentField.appendChild(agentGrid)
    const agentCards = new Map<AiTaskHost, HTMLButtonElement>()
    for (const agent of visibleAgents) {
      const card = doc.win.createEl("button")
      card.type = "button"
      card.className = "ai-task-agent-card"
      card.dataset.aiHost = agent.id
      const icon = doc.win.createSpan()
      icon.className = "ai-task-agent-icon"
      icon.setAttribute("aria-hidden", "true")
      renderAiAgentIcon(icon, agent.id, 20)
      const name = doc.win.createSpan()
      name.className = "ai-task-agent-name"
      name.textContent = this.host.tv(agent.label.key, agent.label.fallback)
      card.appendChild(icon)
      card.appendChild(name)
      agentGrid.appendChild(card)
      agentCards.set(agent.id, card)
    }

    // Prompt textarea + live command preview.
    const promptField = buildField(
      this.host.tv("addTask.aiPromptLabel", "Prompt (optional)"),
    )
    const promptInput = doc.win.createEl("textarea")
    promptInput.className = "ai-task-prompt-input"
    promptInput.rows = 4
    promptInput.placeholder = this.host.tv(
      "addTask.aiPromptPlaceholder",
      "Review this pull request and point out improvements",
    )
    promptInput.value = initialValue?.prompt ?? ""
    promptField.appendChild(promptInput)

    // Recipe v2 is intentionally outside Advanced settings: it is part of
    // the task request sent to the agent, not a CLI tuning option.
    if (initialValue?.projectInstructions !== undefined) {
      // LEV-419: whether this task's runs also carry its project's instructions.
      // Folded: the summary says whose instructions go out (or none).
      const projectInstructions = initialValue.projectInstructions
      const instructionsField = buildFoldedField(
        "ai-task-project-instructions",
        this.host.tv("aiTask.projectInstructionsLabel", "Project AI instructions"),
        projectInstructions?.projectName ?? this.host.tv("aiTask.foldedNone", "None"),
      )
      const status = doc.win.createDiv()
      status.className = "ai-task-project-instructions-status"
      status.textContent = projectInstructions
        ? this.host.tv(
            "aiTask.projectInstructionsSent",
            'The AI instructions of the project "{project}" are sent first, at the start of every run.',
            { project: projectInstructions.projectName },
          )
        : this.host.tv(
            "aiTask.projectInstructionsNone",
            "None. This task's project has no AI instructions.",
          )
      instructionsField.appendChild(status)
    }

    if (initialValue?.goalPath !== undefined) {
      // LEV-425: the goals whose purpose and success line open every run.
      // Folded: the summary names the task's own goal (or none).
      const goalPath = initialValue.goalPath
      const goalField = buildFoldedField(
        "ai-task-goal-path",
        this.host.tv("aiTask.goalPathLabel", "Goal path"),
        goalPath ? goalPath.join(" › ") : this.host.tv("aiTask.foldedNone", "None"),
      )
      if (goalPath && goalPath.length > 0) {
        // The goals as a tree, from the top goal down to the task's own.
        const chain = [...goalPath].reverse().reduce<TreeViewNode<string>[]>(
          (children, name, index) => [{ id: `${goalPath.length - 1 - index}`, data: name, children }],
          [],
        )
        renderTreeView(goalField, {
          nodes: chain,
          className: "ai-task-goal-path-tree",
          itemClass: (node) => (node.id === `${goalPath.length - 1}` ? "is-own-goal" : ""),
          renderRow: (row, node) => {
            row.createSpan({ cls: "ai-task-goal-path-tree__name", text: `🎯 ${node.data}` })
          },
        })
      }
      const status = doc.win.createDiv()
      status.className = "ai-task-goal-path-status"
      status.textContent = goalPath
        ? this.host.tv(
            "aiTask.goalPathSent",
            "Each goal's purpose and success line are sent first, at the start of every run.",
          )
        : this.host.tv("aiTask.goalPathNone", "None. This task has no goal.")
      goalField.appendChild(status)
    }

    // The goal, its project and the recipe are
    // picked the same way — a row each; pressing one opens a search window
    // that shows what a candidate holds. The project row appears once a goal
    // is picked and offers that goal's projects. Goal and project exist only
    // for a new task (an existing one changes them from its row's 🎯 and ⚙).
    let recipeLoadDisposed = false
    const initialRecipePath = normalizeRecipeReference(initialValue?.recipePath)
    let selectedRecipePath: string | null = initialRecipePath ?? null
    const recipeEnabled =
      this.host.plugin.settings.recipeFeatureEnabled === true && Boolean(this.host.recipeService)
    const goals = initialValue ? null : goalCandidates(this.host.app, this.host.plugin.settings)
    let goalRow: LinkRow | null = null
    let projectRow: LinkRow | null = null
    if (goals || recipeEnabled) {
      const links = doc.win.createDiv()
      links.className = "ai-task-field ai-task-links"
      section.appendChild(links)
      const rowText = (kind: string) => ({
        unsetText: this.host.tv("addTask.links.unset", "Not set"),
        clearLabel: this.host.tv("addTask.links.clear", "Remove"),
        noMatchText: this.host.tv("addTask.links.noMatch", "Nothing by that name"),
        app: this.host.app,
        kind,
      })
      if (goals) {
        goalRow = createLinkRow(links, {
          ...rowText("goal"),
          icon: "🎯",
          label: this.host.tv("addTask.links.goal", "Goal"),
          searchPlaceholder: this.host.tv("addTask.links.searchGoal", "Find a goal by name"),
          emptyText: this.host.tv("addTask.links.noGoals", "No goals yet"),
          candidates: () => goals,
          onChange: () => {
            projectRow?.set(null)
            projectRow?.setVisible(goalRow?.value !== null)
          },
        })
        projectRow = createLinkRow(links, {
          ...rowText("project"),
          icon: "📁",
          label: this.host.tv("addTask.links.project", "Project"),
          searchPlaceholder: this.host.tv("addTask.links.searchProject", "Find a project of this goal"),
          emptyText: this.host.tv("addTask.links.noProjects", "No project is linked to this goal"),
          candidates: () => {
            const goal = goals.find((candidate) => candidate.id === goalRow?.value?.id)
            return goal
              ? projectCandidates(
                  this.host.app,
                  this.host.plugin.settings,
                  this.host.plugin.pathManager.getProjectFolderPath(),
                  goal.file,
                )
              : []
          },
          onChange: () => undefined,
        })
        projectRow.setVisible(false)
      }
      if (recipeEnabled && this.host.recipeService) {
        const recipeService = this.host.recipeService
        let recipes: RecipeCandidate[] | null = null
        const loadRecipes = async (): Promise<RecipeCandidate[]> => {
          recipes ??= recipeCandidates(await recipeService.loadRecipes())
          return recipes
        }
        const recipeRow = createLinkRow(links, {
          ...rowText("recipe"),
          icon: "🍽",
          label: this.host.tv("addTask.links.recipe", "Recipe"),
          searchPlaceholder: this.host.tv("addTask.links.searchRecipe", "Find a recipe by name"),
          emptyText: this.host.tv("addTask.links.noRecipes", "No recipes yet"),
          candidates: loadRecipes,
          onChange: (picked) => {
            selectedRecipePath = picked?.id ?? null
          },
        })
        if (initialRecipePath) {
          // Shown by its path until the recipes are read, then by its title.
          recipeRow.set({ id: initialRecipePath, name: initialRecipePath })
          void loadRecipes().then((all) => {
            if (recipeLoadDisposed || selectedRecipePath !== initialRecipePath) return
            const found = all.find((candidate) => candidate.id === initialRecipePath)
            recipeRow.set(
              found ?? {
                id: initialRecipePath,
                name: `${initialRecipePath} (${this.host.tv("addTask.aiRecipeMissing", "Not found")})`,
              },
            )
          }).catch((error) => {
            console.warn("[TaskCreationController] Failed to load recipes", error)
          })
        }
      }
    }

    // Start time (visible in AI mode regardless of the advanced flag).
    const scheduledField = buildField(
      this.withTrailingColon(this.host.tv("addTask.scheduledTimeLabel", "Start time")),
    )
    const scheduledInput = doc.win.createEl("input")
    scheduledInput.type = "time"
    scheduledInput.className = "form-input ai-task-scheduled-time"
    scheduledInput.value = initialValue?.scheduledTime ?? ""
    scheduledField.appendChild(scheduledInput)

    // Advanced block: execution mode / model / reasoning / working directory.
    const advanced = doc.win.createEl("details")
    advanced.className = "ai-task-advanced"
    const advancedSummary = doc.win.createEl("summary")
    advancedSummary.textContent = this.host.tv(
      "addTask.advancedSummary",
      "Advanced settings",
    )
    advanced.appendChild(advancedSummary)
    const advancedBody = doc.win.createDiv()
    advancedBody.className = "ai-task-advanced-body"
    advanced.appendChild(advancedBody)
    section.appendChild(advanced)

    const buildAdvancedField = (labelText: string): HTMLElement => {
      const field = doc.win.createDiv()
      field.className = "ai-task-field"
      const label = doc.win.createDiv()
      label.className = "form-label"
      label.textContent = labelText
      field.appendChild(label)
      advancedBody.appendChild(field)
      return field
    }

    const execModeField = buildAdvancedField(
      this.withTrailingColon(this.host.tv("addTask.aiExecModeLabel", "Execution mode")),
    )
    const execModeSelect = doc.win.createEl("select")
    execModeSelect.className = "form-input ai-task-exec-mode"
    execModeField.appendChild(execModeSelect)
    const useAutoButton = doc.win.createEl("button")
    useAutoButton.type = "button"
    useAutoButton.className = "ai-task-use-auto hidden"
    useAutoButton.textContent = this.host.tv("addTask.aiExecModeUseAuto", "Change to auto mode")
    useAutoButton.addEventListener("click", () => {
      execModeSelect.value = "auto"
      execModeSelect.dispatchEvent(new Event("change"))
      execModeSelect.focus()
    })
    execModeField.appendChild(useAutoButton)
    const autoModeNote = new AiAutoModeNote({
      doc,
      tv: (key, fallback, vars) => this.host.tv(key, fallback, vars),
      storage: storageApp,
    })
    execModeField.appendChild(autoModeNote.root)

    const modelField = buildAdvancedField(
      this.withTrailingColon(this.host.tv("addTask.aiModelLabel", "AI model")),
    )
    const modelSelect = new AiModelSelectController(modelField, {
      app: this.host.app,
      doc,
      host: selectedHost,
      modelId: decodedInitialArgs?.modelId || null,
      catalog: modelCatalog,
      labels: {
        openMenu: this.host.tv("addTask.aiModelOpen", "Choose AI model"),
        defaultModel: this.host.tv(
          "addTask.aiModelPlaceholder",
          "Default model",
        ),
        defaultDecidedBy: (host) => {
          const decidedBy = getAiAgent(host).defaultModelDecidedBy
          return decidedBy
            ? this.host.tv(decidedBy.key, decidedBy.fallback)
            : this.host.tv("addTask.aiModelDefaultByCli", "The CLI decides")
        },
        refresh: this.host.tv("addTask.aiModelRefresh", "Get the latest models"),
        refreshing: this.host.tv("addTask.aiModelRefreshing", "Getting…"),
        fetchedAt: (time) =>
          this.host.tv("addTask.aiModelFetchedAt", "Got at {time}", { time }),
        neverFetched: this.host.tv(
          "addTask.aiModelNeverFetched",
          "Not fetched yet",
        ),
        fetching: this.host.tv(
          "addTask.aiModelFetching",
          "Getting the latest list… you can still choose",
        ),
        fetchFailed: (hasPrevious) =>
          hasPrevious
            ? this.host.tv(
              "addTask.aiModelFetchFailed",
              "Could not get the list. Showing the previous one.",
            )
            : this.host.tv(
              "addTask.aiModelFetchFailedBuiltIn",
              "Could not get the list. Showing the built-in one.",
            ),
        newBadge: this.host.tv("addTask.aiModelNew", "New"),
        alwaysNewest: this.host.tv(
          "addTask.aiModelAlwaysNewest",
          "Each always runs its newest version. No list to get.",
        ),
      },
      onChange: () => {
        keepSavedReasoning = false
        passthroughArgs = this.removeModelArgs(passthroughArgs)
        rebuildReasoningModeOptions()
        updateReasoningBudgetVisibility()
      },
    })

    const reasoningModeField = buildAdvancedField(
      this.withTrailingColon(
        this.host.tv("addTask.aiReasoningModeLabel", "Reasoning mode"),
      ),
    )
    const reasoningModeSelect = doc.win.createEl("select")
    reasoningModeSelect.className = "form-input ai-task-reasoning-mode"
    reasoningModeField.appendChild(reasoningModeSelect)

    const reasoningBudgetField = buildAdvancedField(
      this.withTrailingColon(
        this.host.tv(
          "addTask.aiReasoningBudgetLabel",
          "Reasoning budget (effort)",
        ),
      ),
    )
    reasoningBudgetField.classList.add("ai-task-reasoning-budget-field", "hidden")
    const reasoningBudgetSelect = doc.win.createEl("select")
    reasoningBudgetSelect.className = "form-input ai-task-reasoning-budget"
    reasoningBudgetField.appendChild(reasoningBudgetSelect)
    const reasoningHint = doc.win.createDiv()
    reasoningHint.className = "ai-task-field-description"
    reasoningHint.textContent = this.host.tv(
      "addTask.aiReasoningBudgetHint",
      "Controls adaptive reasoning effort, not a fixed token limit.",
    )
    reasoningBudgetField.appendChild(reasoningHint)

    const cwdField = buildAdvancedField(
      this.withTrailingColon(
        this.host.tv("addTask.aiCwdLabel", "📁 working directory"),
      ),
    )
    const workingDirectoryHistory = new WorkingDirectoryHistory({
      loadLocalStorage: (key) => storageApp.loadLocalStorage?.(key),
      saveLocalStorage: (key, value) =>
        storageApp.saveLocalStorage?.(key, value),
    })
    const defaultWorkingDirectory = normalizeDirectoryPath(
      this.host.getAiTaskDefaultWorkingDirectory?.() ??
        this.resolveVaultWorkingDirectory(),
    )
    const electronDirectoryPicker = new ElectronDirectoryPicker()
    // Folders other AI task notes name, listed beside this device's own.
    const candidateDirectories = this.host.getAiTaskWorkingDirectoryCandidates?.() ?? []
    // Typed, browsed, picked from the list, or reset by the user (LEV-390).
    let folderTouched = false
    const workingDirectorySelect = new WorkingDirectorySelectController(
      cwdField,
      {
        value: initialValue?.cwd,
        defaultDirectory: defaultWorkingDirectory,
        candidateDirectories,
        history: workingDirectoryHistory,
        onChange: () => {
          folderTouched = true
        },
        picker: {
          selectDirectory: (defaultPath) =>
            this.host.selectAiTaskDirectory
              ? this.host.selectAiTaskDirectory(defaultPath)
              : electronDirectoryPicker.selectDirectory(defaultPath),
        },
        labels: {
          browse: this.host.tv(
            "addTask.aiCwdBrowse",
            "Choose working directory",
          ),
          defaultBadge: this.host.tv("addTask.aiCwdDefault", "Default"),
          recentHeader: this.host.tv(
            "addTask.aiCwdRecent",
            "Recently used directories",
          ),
          resetDefault: this.host.tv(
            "addTask.aiCwdReset",
            "Reset to default",
          ),
          placeholder: this.host.tv(
            "addTask.aiCwdPlaceholder",
            "e.g. /path/to/project",
          ),
        },
      },
    )

    // --- Behavior -----------------------------------------------------------
    const currentVariantTokens = (): readonly string[] => {
      if (keptExecMode && keptExecMode.id === execModeSelect.value) return keptExecMode.tokens
      const variants = AI_EXEC_MODE_VARIANTS[selectedHost]
      const selected = variants.find((variant) => variant.id === execModeSelect.value)
      return selected?.tokens ?? []
    }

    /** The working folder written to the note; none for the default. */
    const savedCwd = (): string | undefined => {
      const cwd = normalizeDirectoryPath(workingDirectorySelect.getValue())
      if (cwd.length === 0) return undefined
      return normalizeDirectoryPathForComparison(cwd) ===
        normalizeDirectoryPathForComparison(defaultWorkingDirectory)
        ? undefined
        : cwd
    }

    const buildArgs = (): string[] => {
      const args = [...currentVariantTokens()]
      const model = modelSelect.getValue().modelId ?? ""
      if (model.length > 0 && isSafeAiModelId(model)) {
        args.push(`--model=${model}`)
      }
      const mode = reasoningModeSelect.value as AiReasoningMode
      const budget = reasoningBudgetSelect.value
      if (mode !== "specified" || keepSavedReasoning ||
        modelEfforts(selectedHost, model, modelCatalog).some(level => level === budget)) {
        args.push(...buildReasoningArgs(selectedHost, mode, budget))
      }
      args.push(...passthroughArgs)
      return args
    }

    const rebuildExecModeOptions = () => {
      while (execModeSelect.firstChild) {
        execModeSelect.removeChild(execModeSelect.firstChild)
      }
      for (const variant of AI_EXEC_MODE_VARIANTS[selectedHost]) {
        const option = doc.win.createEl("option")
        option.value = variant.id
        option.textContent = this.host.tv(variant.labelKey, variant.labelFallback)
        execModeSelect.appendChild(option)
      }
      execModeSelect.value = DEFAULT_AI_EXEC_MODE
    }

    const updateExecModeNotes = () => {
      useAutoButton.classList.toggle("hidden", execModeSelect.value !== UNSET_EXEC_MODE)
      autoModeNote.update(selectedHost, execModeSelect.value)
    }

    const reasoningBudgetLabel = (budget: AiReasoningBudget): string => {
      const definitions: Record<
        AiReasoningBudget,
        { key: ScopedKey<"taskChuteView">; fallback: string }
      > = {
        low: { key: "addTask.aiReasoningLow", fallback: "Low" },
        medium: { key: "addTask.aiReasoningMedium", fallback: "Medium" },
        high: { key: "addTask.aiReasoningHigh", fallback: "High" },
        xhigh: { key: "addTask.aiReasoningXHigh", fallback: "Extra high" },
        max: { key: "addTask.aiReasoningMax", fallback: "Maximum" },
      }
      const definition = definitions[budget]
      return this.host.tv(definition.key, definition.fallback)
    }

    const ultraLabel = (): string => {
      const label = getAiAgent(selectedHost).reasoning?.ultraLabel
      return label ? this.host.tv(label.key, label.fallback) : ""
    }

    const reasoningModeLabels = (): Record<AiReasoningMode, string> => ({
      automatic: this.host.tv(
        "addTask.aiReasoningModeAutomatic",
        "Automatic (model default)",
      ),
      specified: this.host.tv(
        "addTask.aiReasoningModeSpecified",
        "Specify budget",
      ),
      ultra: ultraLabel(),
    })

    const appendReasoningModeOption = (mode: AiReasoningMode) => {
      const option = doc.win.createEl("option")
      option.value = mode
      option.textContent = reasoningModeLabels()[mode]
      reasoningModeSelect.appendChild(option)
    }

    const rebuildReasoningModeOptions = (preserveSelection = true) => {
      const previousMode = reasoningModeSelect.value as AiReasoningMode
      reasoningModeSelect.replaceChildren()
      const selectedModel = modelSelect.getValue()
      const modes = getAvailableReasoningModes(
        selectedHost,
        selectedModel.modelId ?? "",
        {
          isUnlisted: selectedModel.isUnlisted,
          ...(selectedModel.reasoningLevels
            ? { levels: selectedModel.reasoningLevels }
            : {}),
        },
      )
      const budgets = selectedModel.modelId
        ? modelEfforts(selectedHost, selectedModel.modelId, modelCatalog)
        : [...AI_REASONING_BUDGETS[selectedHost]]
      if (keepSavedReasoning && decodedInitialArgs?.reasoningMode === "specified"
        && !budgets.includes(decodedInitialArgs.reasoningBudget)) {
        budgets.push(decodedInitialArgs.reasoningBudget)
      }
      for (const mode of modes) {
        if (mode !== "specified" || budgets.length) appendReasoningModeOption(mode)
      }
      if (keepSavedReasoning && decodedInitialArgs && !modes.includes(decodedInitialArgs.reasoningMode)) {
        appendReasoningModeOption(decodedInitialArgs.reasoningMode)
      }
      const previousBudget = reasoningBudgetSelect.value
      reasoningBudgetSelect.replaceChildren()
      for (const budget of budgets) {
        const option = doc.win.createEl("option")
        option.value = budget
        option.textContent = reasoningBudgetLabel(budget)
        reasoningBudgetSelect.appendChild(option)
      }
      const keepBudget = preserveSelection && budgets.some(level => level === previousBudget)
      reasoningBudgetSelect.value = keepBudget ? previousBudget : budgets.includes("medium") ? "medium" : budgets[0] ?? ""
      const keepMode = preserveSelection && (previousMode !== "specified" || keepBudget)
        && Array.from(reasoningModeSelect.options).some(option => option.value === previousMode)
      reasoningModeSelect.value = keepMode ? previousMode : "automatic"
    }

    // A list fetched while the dialog is open can change what efforts the model takes.
    const stopWatchingModels = modelCatalog.subscribe((host) => {
      if (host !== selectedHost) return
      rebuildReasoningModeOptions()
      updateReasoningBudgetVisibility()
    })

    const updateReasoningBudgetVisibility = () => {
      reasoningBudgetField.classList.toggle(
        "hidden",
        reasoningModeSelect.value !== "specified",
      )
    }

    const selectHost = (nextHost: AiTaskHost) => {
      const hostChanged = nextHost !== selectedHost
      selectedHost = nextHost
      for (const [cardHost, card] of agentCards) {
        const isSelected = cardHost === nextHost
        card.classList.toggle("is-selected", isSelected)
        card.setAttribute("aria-pressed", isSelected ? "true" : "false")
      }
      // The variant set belongs to the host: reset to its default.
      rebuildExecModeOptions()
      if (hostChanged) {
        keepSavedReasoning = false
        passthroughArgs = []
        keptExecMode = null
        modelSelect.setHost(nextHost)
      }
      const defaults = isExistingAiTask ? null : agentDefaults(this.host.plugin.settings, nextHost, modelCatalog)
      if (defaults) modelSelect.setValue(defaults.modelId || null)
      rebuildReasoningModeOptions(false)
      if (defaults && defaults.effort !== "automatic") {
        reasoningModeSelect.value = "specified"
        reasoningBudgetSelect.value = defaults.effort
      }
      updateReasoningBudgetVisibility()
      updateExecModeNotes()
    }

    const applyVisibility = () => {
      typeGroup.classList.toggle(
        "hidden",
        reuseActive || initialValue?.lockTaskType === true,
      )
      section.classList.toggle("hidden", reuseActive || taskType !== "ai")
    }

    const selectTaskType = (nextType: TaskType) => {
      taskType = nextType
      humanButton.classList.toggle("is-selected", nextType === "human")
      humanButton.setAttribute("aria-pressed", nextType === "human" ? "true" : "false")
      aiButton.classList.toggle("is-selected", nextType === "ai")
      aiButton.setAttribute("aria-pressed", nextType === "ai" ? "true" : "false")
      applyVisibility()
      onTaskTypeChange()
    }

    humanButton.addEventListener("click", () => selectTaskType("human"))
    aiButton.addEventListener("click", () => selectTaskType("ai"))
    for (const [cardHost, card] of agentCards) {
      card.addEventListener("click", () => {
        // Clicking the already-selected agent is a no-op. Rebuilding its
        // controls would silently reset execution/model/reasoning choices.
        if (cardHost === selectedHost) return
        selectHost(cardHost)
      })
    }
    reasoningModeSelect.addEventListener("change", () => {
      keepSavedReasoning = false
      rebuildReasoningModeOptions()
      passthroughArgs = this.removeReasoningArgs(
        passthroughArgs,
        selectedHost,
      )
      updateReasoningBudgetVisibility()
    })
    reasoningBudgetSelect.addEventListener("change", () => {
      keepSavedReasoning = false
      rebuildReasoningModeOptions()
      updateReasoningBudgetVisibility()
    })
    execModeSelect.addEventListener("change", () => {
      keptExecMode = null
      updateExecModeNotes()
    })

    selectTaskType(initialValue?.initialType ?? (initialValue ? "ai" : newTaskType))
    selectHost(initialHost)
    if (decodedInitialArgs) {
      if (keptExecMode?.id === UNSET_EXEC_MODE) {
        const option = doc.win.createEl("option")
        option.value = UNSET_EXEC_MODE
        option.textContent = this.host.tv("addTask.aiExecModeUnset", "Not set (as in the settings of {agent})", {
          agent: agentLabel(selectedHost),
        })
        execModeSelect.prepend(option)
      }
      execModeSelect.value = keptExecMode?.id ?? decodedInitialArgs.execModeId
      reasoningModeSelect.value = decodedInitialArgs.reasoningMode
      if (decodedInitialArgs.reasoningMode === "specified") {
        reasoningBudgetSelect.value = decodedInitialArgs.reasoningBudget
      }
      updateReasoningBudgetVisibility()
      updateExecModeNotes()
    }

    return {
      typeGroup,
      section,
      isAiMode: () => taskType === "ai",
      setReuseActive: (active: boolean) => {
        reuseActive = active
        applyVisibility()
      },
      getScheduledTime: () => normalizeReminderTime(scheduledInput.value) ?? undefined,
      getAiTaskOptions: () => {
        const prompt = promptInput.value
        const recipePath = !recipeEnabled
          ? undefined
          : !initialValue
            ? selectedRecipePath ?? undefined
            : (selectedRecipePath ?? "") === (initialRecipePath ?? "")
              ? undefined
              : selectedRecipePath
        return {
          host: selectedHost,
          args: buildArgs(),
          cwd: savedCwd(),
          prompt: prompt.trim().length > 0 ? prompt : "",
          ...(recipePath !== undefined ? { recipePath } : {}),
        }
      },
      getGoalPath: () => goalRow?.value?.id ?? null,
      getProjectPath: () => projectRow?.value?.id ?? null,
      commit: () => {
        // LEV-390: what the user chose here, on this device, needs no further
        // approval: a folder they changed to. What the note already had is
        // asked about on ▶ like any other note's.
        const vault = this.resolveVaultWorkingDirectory() || undefined
        const keyOf = (cwd: string | undefined): string | undefined => {
          const normalized = cwd === undefined ? "" : normalizeDirectoryPath(cwd)
          const folder = resolveTaskFolder(normalized.length > 0 ? normalized : undefined, vault)
          return folder === undefined ? undefined : folderKey(folder)
        }
        const folder = resolveTaskFolder(savedCwd(), vault)
        const changed =
          folderTouched && folder !== undefined && folderKey(folder) !== keyOf(initialValue?.cwd)
        // A folder that notes name (this one included) and this device never
        // used or allowed came from the vault, not from a choice made here.
        const own = new Set(workingDirectoryHistory.getStoredDirectories().map(keyOf))
        const key = folder === undefined ? undefined : folderKey(folder)
        const namedByNotesOnly =
          key !== undefined &&
          folder !== undefined &&
          !own.has(key) &&
          !isFolderApprovedOnThisDevice(storageApp, folder, false) &&
          candidateDirectories.some((entry) => typeof entry === "string" && keyOf(entry) === key)
        const folderChosen = changed && !namedByNotesOnly
        if (!folderChosen) return
        workingDirectorySelect.commitHistory()
        if (folder !== undefined) approveFolderOnThisDevice(storageApp, folder, false)
      },
      destroy: () => {
        recipeLoadDisposed = true
        stopWatchingModels()
        modelSelect.destroy()
        workingDirectorySelect.destroy()
      },
    }
  }

  /** Remove modal-owned model flags after the user explicitly changes model. */
  private removeModelArgs(args: readonly string[]): string[] {
    const retained: string[] = []
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index]
      if (token.startsWith("--model=")) continue
      if (token === "--model") {
        if (index + 1 < args.length) index += 1
        continue
      }
      retained.push(token)
    }
    return retained
  }

  /** Remove modal-owned reasoning flags after the user changes that control. */
  private removeReasoningArgs(
    args: readonly string[],
    host: AiTaskHost,
  ): string[] {
    const reasoning = getAiAgent(host).reasoning
    if (reasoning === null) return [...args]
    const retained: string[] = []
    for (let index = 0; index < args.length; index += 1) {
      const effort = reasoning.effortAt(args, index)
      if (effort) {
        index += effort.length - 1
        continue
      }
      retained.push(args[index])
    }
    return retained
  }


  private resolveVaultWorkingDirectory(): string {
    const adapter = this.host.plugin.app.vault?.adapter as unknown as {
      getBasePath?: () => unknown
    }
    try {
      const value = adapter?.getBasePath?.()
      return typeof value === "string" ? value : ""
    } catch {
      return ""
    }
  }

  private getDefaultReminderMinutes(): number {
    const value = this.host.plugin.settings.defaultReminderMinutes ?? 5
    return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 5
  }

  private withTrailingColon(label: string): string {
    const trimmed = label.trimEnd()
    if (trimmed.endsWith(":") || trimmed.endsWith("：")) {
      return trimmed
    }
    return `${trimmed}:`
  }

  private calculateReminderTime(scheduledTime: string, minutesBefore: number): string {
    return addMinutesToTime(scheduledTime, -minutesBefore)
  }

  /**
   * Writes the chosen goal and project into the new task; a failure keeps the
   * task and says so. A project whose goal is the chosen one carries it, so
   * then only the project is written and the task inherits the goal — the
   * two can't drift apart later. Returns the frontmatter keys it wrote.
   */
  private async linkGoalAndProject(
    file: TFile,
    links: { goalPath: string | null; projectPath: string | null } | undefined,
  ): Promise<string[]> {
    const written: string[] = []
    if (!links?.goalPath && !links?.projectPath) return written
    const app = this.host.app
    const goal = links.goalPath ? app.vault.getAbstractFileByPath(links.goalPath) : null
    const project = links.projectPath ? app.vault.getAbstractFileByPath(links.projectPath) : null
    try {
      let goalCarriedByProject = false
      if (project instanceof TFile) {
        const folder = goalFolderForUi(this.host.plugin.settings)
        const projectGoal = folder
          ? readLinkedGoal(app, project.path, app.metadataCache.getFileCache(project)?.frontmatter, folder)
          : null
        goalCarriedByProject = goal instanceof TFile && projectGoal?.path === goal.path
        await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
          frontmatter.project = `[[${app.metadataCache.fileToLinktext(project, file.path, true)}]]`
          delete frontmatter.project_path
        })
        written.push("project")
      }
      if (goal instanceof TFile && !goalCarriedByProject) {
        await setNoteGoal(app, file, goal)
        written.push("goal")
      }
    } catch (error) {
      console.error("[TaskCreationController] Failed to link the goal or project", error)
      new Notice(t("goals.notices.linkFailed", "Could not change the goal."))
    }
    return written
  }

  private async createNewTask(
    taskName: string,
    estimatedMinutes: number,
    options?: TaskCreationAdvancedOptions,
    aiTask?: CreateTaskFileAiTaskOptions,
    links?: { goalPath: string | null; projectPath: string | null },
  ): Promise<boolean> {
    try {
      const dateStr = this.host.getCurrentDateString()
      const hasFrontmatterOptions =
        Boolean(
          options?.scheduledTime || typeof options?.reminderTime === "string",
        ) || aiTask !== undefined
      const file = hasFrontmatterOptions
        ? await this.host.taskCreationService.createTaskFile(
          taskName,
          dateStr,
          options?.scheduledTime,
          {
            reminderTime: typeof options?.reminderTime === "string" ? options.reminderTime : undefined,
            aiTask,
          },
        )
        : await this.host.taskCreationService.createTaskFile(taskName, dateStr)
      const linkedKeys = await this.linkGoalAndProject(file, links)
      await this.waitForFrontmatter(file, linkedKeys)
      await this.host.reloadTasksAndRestore({ runBoundaryCheck: true })
      this.host.showBoardOf?.(file.path)
      if (options?.openCalendarAfterCreate && file.path) {
        await this.host.openGoogleCalendarExportForCreatedTask?.({ path: file.path })
      }
      return true
    } catch (error) {
      if (isAmbiguousFolderError(error)) return false
      console.error("[TaskCreationController] Failed to create task", error)
      let errorMessage = this.host.tv(
        "notices.taskCreationFailed",
        "Failed to create task",
      )
      const validation = this.host.getTaskNameValidator().validate(taskName)
      if (
        (error instanceof Error &&
          error.message.includes("Invalid characters")) ||
        !validation.isValid
      ) {
        errorMessage = this.host.tv(
          "notices.taskCreationInvalidFilename",
          "Failed to create task: filename contains invalid characters",
        )
      }
      new Notice(errorMessage)
      return false
    }
  }

  // A rejected write may already be on disk. Never use the optimistic day cache
  // or another row at this path as confirmation of this modal's submission.
  private async readReuseWrite(write: ReuseWrite) {
    const current = () => write.day === this.host.getCurrentDateString() &&
      peekLogFolder(this.host.plugin.pathManager) === write.folder
    if (!current()) throw new Error("Reuse destination changed")
    const file = `${write.folder}/${write.day.slice(0, 7)}-state.json`
    const adapter = this.host.app.vault.adapter
    const exists = await adapter.exists(file)
    const month = exists ? JSON.parse(await adapter.read(file)) as MonthlyDayStateFile : undefined
    if (!current()) throw new Error("Reuse destination changed")
    if (!exists) return
    if (!month?.days || typeof month.days !== "object" || Array.isArray(month.days)) throw new Error("Invalid month")
    const day = month.days[write.day]
    if (day === undefined) return
    if (day.duplicatedInstances.some(row => !row.instanceId)) throw new Error("Invalid duplicate")
    const rows = day.duplicatedInstances.filter(row => row.instanceId === write.instanceId)
    if (rows.length > 1 || (rows.length && rows[0].originalPath !== write.path)) throw new Error("Reuse row changed")
    return rows[0]
  }

  private async reuseExistingTask(
    filePath: string,
    options?: TaskCreationAdvancedOptions,
    selected?: () => TFile | undefined,
    confirmedWrite?: ReuseWrite,
  ): Promise<boolean> {
    try {
      const dateStr = this.host.getCurrentDateString()
      const alreadyVisible = this.host.hasInstanceForPathToday(filePath)
      let target: CreatedTaskTarget | null = null
      if (confirmedWrite) {
        target = { path: filePath, instanceId: confirmedWrite.instanceId }
      } else if (alreadyVisible) {
        target = selected
          ? await this.host.duplicateInstanceForPath(filePath, options, selected)
          : await this.host.duplicateInstanceForPath(filePath, options)
        if (!target) return false
      } else {
        const result = await this.host.taskReuseService.reuseTaskAtDate(
          filePath,
          dateStr,
          options
            ? {
              scheduledTime: options.scheduledTime,
              reminderTime: options.reminderTime,
              ...(options.onReuseWrite && { onReuseWrite: options.onReuseWrite }),
            }
            : undefined,
        )
        target = {
          path: filePath,
          instanceId: result.instanceId,
        }
        this.host.invalidateDayStateCache(dateStr)
      }
      try {
        await this.host.reloadTasksAndRestore({ runBoundaryCheck: true })
      } catch {
        new Notice(getCurrentLocale() === "ja"
          ? "保存済みです。一覧を更新できませんでした。一覧を開き直してください。"
          : "Task saved. Could not refresh the list. Reopen the list to see the saved row.")
        return true
      }
      this.host.showBoardOf?.(filePath)
      if (options?.openCalendarAfterCreate) {
        await this.host.openGoogleCalendarExportForCreatedTask?.(
          target ?? { path: filePath },
        )
      }
      return true
    } catch (error) {
      if (isAmbiguousFolderError(error)) return false
      console.error("[TaskCreationController] Failed to reuse task", error)
      new Notice(
        this.host.tv("addTask.reuseFailure", "Failed to reuse task"),
      )
      return false
    }
  }

  private setupTaskNameValidation(
    inputElement: HTMLInputElement,
    submitButton: HTMLButtonElement,
    warningElement: HTMLElement,
  ): { runValidation: () => void; dispose: () => void } {
    let validationTimer: number | null = null
    let validationTimerWindow: Window | null = null

    const runValidation = () => {
      const validation = this.host
        .getTaskNameValidator()
        .validate(inputElement.value)
      this.updateValidationUI(
        inputElement,
        submitButton,
        warningElement,
        validation,
      )
    }

    const onInput = () => {
      if (validationTimer !== null) {
        const timer = validationTimer
        const timerWindow = validationTimerWindow ?? activeWindow
        validationTimer = null
        validationTimerWindow = null
        timerWindow.clearTimeout(timer)
      }
      const timerWindow = activeWindow
      validationTimerWindow = timerWindow
      validationTimer = timerWindow.setTimeout(() => {
        validationTimer = null
        validationTimerWindow = null
        runValidation()
      }, 150)
    }

    inputElement.addEventListener("input", onInput)

    return {
      runValidation,
      dispose: () => {
        if (validationTimer !== null) {
          const timer = validationTimer
          const timerWindow = validationTimerWindow ?? activeWindow
          validationTimer = null
          validationTimerWindow = null
          timerWindow.clearTimeout(timer)
        }
        inputElement.removeEventListener("input", onInput)
      },
    }
  }

  private updateValidationUI(
    inputElement: HTMLInputElement,
    submitButton: HTMLButtonElement,
    warningElement: HTMLElement,
    validation: ReturnType<TaskNameValidator["validate"]>,
  ): void {
    if (validation.isValid) {
      inputElement.classList.remove("error")
      submitButton.disabled = false
      submitButton.classList.remove("disabled")
      warningElement.classList.add("hidden")
      warningElement.textContent = ""
      return
    }

    inputElement.classList.add("error")
    submitButton.disabled = true
    submitButton.classList.add("disabled")
    warningElement.classList.remove("hidden")
    warningElement.textContent = this.host
      .getTaskNameValidator()
      .getErrorMessage(validation.invalidChars)
  }

  private highlightWarning(warningElement: HTMLElement): void {
    warningElement.classList.add("highlight")
    window.setTimeout(() => warningElement.classList.remove("highlight"), 300)
  }

  private validateTaskNameBeforeSubmit(nameInput: HTMLInputElement): boolean {
    const validation = this.host
      .getTaskNameValidator()
      .validate(nameInput.value)
    return validation.isValid
  }

  /**
   * Waits until the task's frontmatter is indexed, including the given keys:
   * the task may already have cached frontmatter from its creation before
   * the goal or project link written afterwards is indexed.
   */
  private async waitForFrontmatter(
    file: TFile,
    keys: readonly string[] = [],
    timeoutMs = 4000,
  ): Promise<void> {
    const start = Date.now()
    const hasFrontmatter = () => {
      const frontmatter = this.host.app.metadataCache.getFileCache(file)?.frontmatter
      return Boolean(frontmatter) && keys.every((key) => frontmatter?.[key] != null)
    }

    if (hasFrontmatter()) {
      return
    }

    while (Date.now() - start < timeoutMs) {
      await new Promise((resolve) => window.setTimeout(resolve, 120))
      if (hasFrontmatter()) {
        return
      }
    }
  }
}
