import type { App } from "obsidian"
import { t } from "@/i18n"
import { acpSetupItems, isAcpReady, type AcpSetupItem } from "@/features/ai-task/acp/acpSetup"
import type { AiTaskManager } from "@/features/ai-task/services/AiTaskManager"
import { getAiQuotas } from "@/features/ai-task/quota/AiQuotas"
import { currentLimits } from "@/features/ai-task/quota/aiQuota"
import { limitName, quotaText } from "@/features/ai-task/ui/quotaRow"
import type { AiTaskHost } from "@/features/ai-task/types"
import { AcpSetupModal } from "@/features/ai-task/ui/setup/AcpSetupModal"
import { renderSetupItem } from "@/features/ai-task/ui/setup/setupItemRow"
import { setupItemLabel } from "@/features/ai-task/ui/setup/setupWording"
import { createIconSpan } from "@/ui/icons"
import type { TaskChuteSettings } from "@/types"

export interface AgentSetupOwner {
  app: App
  settings: TaskChuteSettings
  /** Absent while AI tasks are off. */
  aiTaskManager?: Pick<AiTaskManager, "checkSetup" | "signInToAgent">
}

/** The parts of one agent's row that tell how its setup stands. */
export interface AgentSetupElements {
  statusEl: HTMLElement
  /** What is left of its plan. */
  quotaEl: HTMLElement
  actionsEl: HTMLElement
  itemsEl: HTMLElement
  checkButton: HTMLButtonElement
}

type SetupStatus = "unchecked" | "checking" | "ready" | "incomplete"

const STATUS_ICONS: Record<SetupStatus, string> = {
  unchecked: "circle",
  checking: "loader",
  ready: "circle-check",
  incomplete: "circle-x",
}

/**
 * Whether each AI is ready to chat, as last checked: only when asked for, here
 * or in the setup window opened from here.
 */
export class AgentSetupStatus {
  private readonly found = new Map<AiTaskHost, readonly AcpSetupItem[]>()
  /** The check that counts for each agent; an older one still running is ignored. */
  private readonly running = new Map<AiTaskHost, object>()
  private rows = new Map<AiTaskHost, AgentSetupElements>()
  private unwatchQuotas: (() => void) | null = null

  constructor(
    private readonly owner: AgentSetupOwner,
    /** Shows where the place of the agent's program is chosen. */
    private readonly showPath: (host: AiTaskHost) => void,
  ) {}

  /** From here on the state is shown in these rows. */
  show(rows: Map<AiTaskHost, AgentSetupElements>): void {
    this.rows = rows
    this.unwatchQuotas?.()
    this.unwatchQuotas = getAiQuotas(this.owner.app).onChange(() => this.drawQuotas())
    for (const [host, { checkButton }] of rows) {
      checkButton.addEventListener("click", () => void this.check(host))
    }
    this.draw()
  }

  hide(rows: Map<AiTaskHost, AgentSetupElements>): void {
    if (this.rows !== rows) return
    this.rows = new Map()
    this.unwatchQuotas?.()
    this.unwatchQuotas = null
  }

  draw(): void {
    for (const host of this.rows.keys()) this.drawRow(host)
    this.drawQuotas()
  }

  private drawQuotas(): void {
    const now = new Date()
    for (const [host, { quotaEl }] of this.rows) {
      quotaEl.empty()
      for (const limit of currentLimits(getAiQuotas(this.owner.app).get(host), now)) {
        quotaEl.createDiv({ text: [limitName(limit), quotaText(limit, now)].filter(Boolean).join(" ") })
      }
    }
  }

  /** What was found no longer holds. */
  forget(host: AiTaskHost): void {
    this.running.delete(host)
    this.found.delete(host)
    this.drawRow(host)
  }

  private async check(
    host: AiTaskHost,
    onChange: (items: readonly AcpSetupItem[]) => void = () => undefined,
  ): Promise<readonly AcpSetupItem[]> {
    const run = {}
    this.running.set(host, run)
    const show = (items: readonly AcpSetupItem[]): void => {
      onChange(items)
      if (this.running.get(host) !== run) return
      this.found.set(host, items)
      this.drawRow(host)
    }
    let items: readonly AcpSetupItem[] = acpSetupItems(host).map((id) => ({ id, state: { kind: "waiting" } }))
    show(items)
    try {
      const manager = this.owner.aiTaskManager
      if (!manager) throw new Error(t("settings.aiTask.setupNeedsAiTasks", "Turn on AI tasks first."))
      items = await manager.checkSetup(host, show)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      items = items.map((item, index) => (index === 0 ? { ...item, state: { kind: "failed", message } } : item))
    }
    const counts = this.running.get(host) === run
    show(items)
    if (counts) {
      this.running.delete(host)
      this.drawRow(host)
    }
    return items
  }

  private statusOf(host: AiTaskHost): SetupStatus {
    if (this.running.has(host)) return "checking"
    const items = this.found.get(host)
    if (!items) return "unchecked"
    return isAcpReady(items) ? "ready" : "incomplete"
  }

  private drawRow(host: AiTaskHost): void {
    const row = this.rows.get(host)
    if (!row) return
    const status = this.statusOf(host)
    const { statusEl, actionsEl, itemsEl, checkButton } = row

    statusEl.empty()
    statusEl.setAttr("data-setup-status", status)
    createIconSpan(statusEl, STATUS_ICONS[status])
    statusEl.createSpan({ text: statusText(status) })

    checkButton.hidden = status === "checking"
    checkButton.disabled = !this.owner.aiTaskManager

    actionsEl.empty()
    if (status === "incomplete") {
      const open = actionsEl.createEl("button", {
        cls: "mod-cta",
        text: t("aiChat.openSetup", "Open setup"),
        attr: { type: "button" },
      })
      open.disabled = !this.owner.aiTaskManager
      open.addEventListener("click", () => this.openSetup(host))
    }

    itemsEl.empty()
    const items = this.found.get(host)
    if (!items) return
    itemsEl.createDiv({
      cls: "taskchute-ai-agent-row__setup-heading",
      text: t("settings.aiTask.setupItems", "What it needs"),
    })
    for (const item of items) renderSetupItem(itemsEl, item, setupItemLabel(host, item.id))
  }

  private openSetup(host: AiTaskHost): void {
    const { app, settings, aiTaskManager: manager } = this.owner
    if (!manager) return
    new AcpSetupModal(app, {
      settings,
      host,
      check: (checked, onChange) => this.check(checked, onChange),
      signIn: (signedIn, signal) => manager.signInToAgent(signedIn, signal),
      openSettings: (chosen) => this.showPath(chosen),
    }).open()
  }
}

function statusText(status: SetupStatus): string {
  switch (status) {
    case "unchecked":
      return t("settings.aiTask.setupUnchecked", "Not checked yet")
    case "checking":
      return t("settings.aiTask.setupChecking", "Checking")
    case "ready":
      return t("settings.aiTask.setupReady", "Ready to use")
    case "incomplete":
      return t("settings.aiTask.setupIncomplete", "Setup needed")
  }
}
