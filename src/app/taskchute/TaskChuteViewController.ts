import { Notice, WorkspaceSplit } from 'obsidian'
;

import { t } from "@/i18n";
import { VIEW_TYPE_TASKCHUTE } from "@/types";
import { showLeaf } from "@/utils/showLeaf";
import { showAiChats } from "@/features/ai-task/ui/chat/showAiChat";
import { changeTaskTimer } from "@/features/core/services/changeTaskTimer";

import type { TFile, Workspace, WorkspaceLeaf } from "obsidian";
import type { TaskChutePluginLike } from "@/types";
import type { TaskTimerChange, TaskTimerChangeOutcome } from "@/features/core/services/RequestedTaskChange";
import type {
  AmbientAiTaskStartedRun,
  TaskChuteView,
} from "@/features/core/views/TaskChuteView";

export interface TaskChuteBackgroundViewSession {
  view: TaskChuteView
  close(): void
}

/** Obsidian's typings leave the constructor out. */
type SplitConstructor = new (workspace: Workspace, direction: 'vertical') => WorkspaceSplit

/**
 * A leaf that is on no screen. A new tab always comes to the front, which takes
 * the keyboard from the note the person is typing in (LEV-689).
 */
function createOffScreenLeaf(workspace: Workspace): WorkspaceLeaf | null {
  try {
    const split = new (WorkspaceSplit as unknown as SplitConstructor)(workspace, 'vertical')
    return workspace.createLeafInParent(split, 0)
  } catch {
    return null
  }
}

export class TaskChuteViewController {
  /** The leaves of createBackgroundView, which close by themselves in a moment, each with its close once it is open. */
  private readonly backgroundLeaves = new Map<WorkspaceLeaf, (() => void) | null>()
  private disposed = false

  constructor(private readonly plugin: TaskChutePluginLike) {}

  private getUserLeaves(): WorkspaceLeaf[] {
    return this.plugin.app.workspace
      .getLeavesOfType(VIEW_TYPE_TASKCHUTE)
      .filter((leaf) => !this.backgroundLeaves.has(leaf))
  }

  /** Those on screen first, then the background ones, which Obsidian does not list. */
  private getAllLeaves(): WorkspaceLeaf[] {
    const listed = this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE_TASKCHUTE)
    return [...new Set([...listed, ...this.backgroundLeaves.keys()])]
  }

  /** As the plugin unloads: Obsidian does not know of a leaf that is on no screen. */
  dispose(): void {
    this.disposed = true
    for (const close of [...this.backgroundLeaves.values()]) close?.()
  }

  isViewActive(): boolean {
    const activeLeaf = this.plugin.app.workspace.getMostRecentLeaf()
    if (!activeLeaf?.view || this.backgroundLeaves.has(activeLeaf)) return false
    const activeView = activeLeaf.view

    const candidate = activeView as { getViewType?: () => string }
    if (typeof candidate.getViewType !== "function") return false

    return candidate.getViewType() === VIEW_TYPE_TASKCHUTE
  }

  getView(): TaskChuteView | null {
    const leaf = this.getUserLeaves()[0]
    if (!leaf || !leaf.view) return null

    const candidate = leaf.view
    if (typeof (candidate as { getViewType?: () => string }).getViewType === "function") {
      if ((candidate as { getViewType: () => string }).getViewType() === VIEW_TYPE_TASKCHUTE) {
        return candidate as TaskChuteView
      }
    }
    return null
  }

  /**
   * Every open TaskChute view showing rows, in leaf order. The background ones
   * too: they save the timers they hold, so they must hear of a stop. A tab Obsidian has
   * not loaded yet (behind another since Obsidian opened) is left out: its
   * view is a stand-in, and it reads its rows once it is shown.
   */
  getViews(): TaskChuteView[] {
    return this.getAllLeaves()
      .filter((leaf) => !leaf.isDeferred)
      .map((leaf) => leaf.view as TaskChuteView | undefined)
      .filter(
        (view): view is TaskChuteView =>
          view?.getViewType?.() === VIEW_TYPE_TASKCHUTE,
      )
  }

  async activateView(options: { reveal?: boolean } = {}): Promise<void> {
    const reveal = options.reveal !== false
    const { workspace } = this.plugin.app;
    const leaves = this.getUserLeaves();

    if (leaves.length > 0) {
      if (reveal) {
        await showLeaf(workspace, leaves[0]);
      }
      return;
    }

    // Ambient execution must keep working when the user has closed the
    // TaskChute view, without stealing focus from the note they are editing.
    const current = workspace.getMostRecentLeaf?.()
    const reuseCurrent = reveal && !(current && this.backgroundLeaves.has(current))
    const leaf = workspace.getLeaf(reuseCurrent ? false : 'tab');
    await leaf.setViewState({ type: VIEW_TYPE_TASKCHUTE, active: reveal });
    if (reveal) {
      await showLeaf(workspace, leaf);
    }
  }

  async getOrCreateView(
    requiredMethods: Array<keyof TaskChuteView> = [],
    options: { reveal?: boolean } = {},
  ): Promise<TaskChuteView | null> {
    // Not loaded yet, its view is a stand-in without the view's methods.
    const first = this.getUserLeaves()[0]
    if (first?.isDeferred) await first.loadIfDeferred()
    let view = this.getView();
    const hasAll = (candidate: TaskChuteView | null): candidate is TaskChuteView =>
      Boolean(candidate && requiredMethods.every((method) => typeof candidate[method] === "function"));

    if (hasAll(view)) return view;

    try {
      for (const leaf of this.getUserLeaves()) leaf.detach()
    } catch {
      // Ignore workspace detach failures (e.g., during tests)
    }

    await this.activateView(options);
    await new Promise((resolve) => window.setTimeout(resolve, 50));

    view = this.getView();
    if (hasAll(view)) return view;
    return view;
  }

  /**
   * Create a short-lived, non-active TaskChute view for automation. Ambient
   * work must never borrow a visible view because changing/reloading its date
   * can race with the user's navigation.
   */
  async createBackgroundView(
    requiredMethods: Array<keyof TaskChuteView> = [],
  ): Promise<TaskChuteBackgroundViewSession | null> {
    const { workspace } = this.plugin.app
    const originalActiveLeaf = workspace.getMostRecentLeaf()
    const leaf = createOffScreenLeaf(workspace) ?? workspace.getLeaf('tab')
    this.backgroundLeaves.set(leaf, null)
    let closed = false
    const restoreOriginalIfBackgroundActive = (): void => {
      if (
        originalActiveLeaf === null ||
        workspace.getMostRecentLeaf() !== leaf
      ) {
        return
      }
      try {
        // focus:false restores workspace selection without pulling keyboard
        // focus away from the user's current control inside TaskChute.
        workspace.setActiveLeaf(originalActiveLeaf, { focus: false })
      } catch (error) {
        this.plugin._log?.(
          'warn',
          '[TaskChute] Failed to restore the active view after Ambient execution',
          error,
        )
      }
    }
    const close = (): void => {
      if (closed) return
      closed = true
      // getLeaf('tab') can become the most-recent leaf even when its view
      // state is requested with active:false. Decide before detach: detaching
      // that leaf makes Obsidian choose an adjacent tab, losing the user's
      // original TaskChute view. If the user selected another leaf while the
      // Ambient run was starting, respect that selection and do not steal it.
      restoreOriginalIfBackgroundActive()
      try {
        ;(leaf as { detach?: () => void }).detach?.()
      } catch (error) {
        this.plugin._log?.(
          'warn',
          '[TaskChute] Failed to detach Ambient background view',
          error,
        )
      } finally {
        this.backgroundLeaves.delete(leaf)
      }
    }

    try {
      await leaf.setViewState({
        type: VIEW_TYPE_TASKCHUTE,
        active: false,
      })
      // Out of sight, it may be left as a stand-in without the view's methods.
      if (leaf.isDeferred) await leaf.loadIfDeferred()
      // Obsidian still activates a newly-created 'tab' leaf even when the
      // requested view state says active:false. Restore immediately so the
      // user's visible TaskChute pane receives and displays the new run while
      // the isolated view performs its background reload.
      restoreOriginalIfBackgroundActive()
      await new Promise((resolve) => window.setTimeout(resolve, 50))

      const candidate = leaf.view as TaskChuteView | undefined
      const usable = Boolean(
        candidate &&
          candidate.getViewType?.() === VIEW_TYPE_TASKCHUTE &&
          requiredMethods.every(
            (method) => typeof candidate[method] === 'function',
          ),
      )
      if (this.disposed || !usable || !candidate) {
        close()
        return null
      }
      this.backgroundLeaves.set(leaf, close)
      return { view: candidate, close }
    } catch (error) {
      close()
      this.plugin._log?.(
        'warn',
        '[TaskChute] Failed to create Ambient background view',
        error,
      )
      return null
    }
  }

  /**
   * Mirror runs started by a short-lived Ambient background view into every
   * already-open user TaskChute view. The source is explicitly excluded: it
   * already owns the authoritative start transition and will be detached by
   * its session owner immediately after this fan-out.
   */
  syncAmbientAiTaskRuns(
    sourceView: TaskChuteView,
    startedRuns: readonly AmbientAiTaskStartedRun[],
    dateKey: string,
  ): void {
    if (startedRuns.length === 0) return

    const visited = new Set<TaskChuteView>()
    for (const leaf of this.getAllLeaves()) {
      const candidate = leaf.view as TaskChuteView | undefined
      if (!candidate || candidate === sourceView || visited.has(candidate)) {
        continue
      }
      if (candidate.getViewType?.() !== VIEW_TYPE_TASKCHUTE) continue
      if (typeof candidate.syncAmbientAiTaskRuns !== 'function') continue

      visited.add(candidate)
      try {
        candidate.syncAmbientAiTaskRuns(startedRuns, dateKey)
      } catch (error) {
        this.plugin._log?.(
          'warn',
          '[TaskChute] Failed to sync Ambient run into an open view',
          error,
        )
      }
    }
  }

  /** Changes a task's timer for a screen other than today's list (LEV-424). */
  changeTaskTimer(file: TFile, change: TaskTimerChange): Promise<TaskTimerChangeOutcome> {
    return changeTaskTimer(this, file, change)
  }

  async triggerShowTodayTasks(): Promise<void> {
    const view = await this.getOrCreateView(["showTodayTasks"]);
    if (!view) {
      await this.activateView();
      return;
    }
    view.showTodayTasks();
  }

  async triggerDuplicateSelectedTask(): Promise<void> {
    const view = await this.getOrCreateView(["duplicateSelectedTask"]);
    if (!view) {
      new Notice(t("notices.viewNotOpen", "TaskChute view is not open"));
      return;
    }
    await view.duplicateSelectedTask();
  }

  async triggerDeleteSelectedTask(): Promise<void> {
    const view = await this.getOrCreateView(["deleteSelectedTask"]);
    if (!view) {
      new Notice(t("notices.viewNotOpen", "TaskChute view is not open"));
      return;
    }
    view.deleteSelectedTask();
  }

  async triggerResetSelectedTask(): Promise<void> {
    const view = await this.getOrCreateView(["resetSelectedTask"]);
    if (!view) {
      new Notice(t("notices.viewNotOpen", "TaskChute view is not open"));
      return;
    }
    await view.resetSelectedTask();
  }

  /** Opens the comment input for the running task (or the day), bringing the view up first. */
  async triggerLeaveComment(): Promise<void> {
    const view = await this.getOrCreateView(["leaveComment"]);
    if (!view) {
      new Notice(t("notices.viewNotOpen", "TaskChute view is not open"));
      return;
    }
    await showLeaf(this.plugin.app.workspace, view.leaf);
    view.leaveComment();
  }

  /**
   * The running task's comment, in a modal over whatever is on screen: the
   * view is created if needed but not brought to the front (LEV-415).
   */
  async triggerLeaveRunningComment(): Promise<void> {
    const view = await this.getOrCreateView(["leaveRunningComment"]);
    if (!view) {
      new Notice(t("notices.viewNotOpen", "TaskChute view is not open"));
      return;
    }
    view.leaveRunningComment();
  }

  /** Shows the list of the chats with the AIs. */
  async triggerOpenSessionHistory(): Promise<void> {
    if (!this.plugin.aiTaskManager) {
      new Notice(t("notices.sessionHistoryUnavailable", "Turn on AI tasks to chat with an AI."));
      return;
    }
    (await showAiChats(this.plugin.app))?.showList("all");
  }

  reorganizeIdleTasks(): void {
    const view = this.getView();
    if (!view) {
      new Notice(t("notices.viewNotOpen", "TaskChute view is not open"));
      return;
    }
    view.reorganizeIdleTasks();
  }
}
