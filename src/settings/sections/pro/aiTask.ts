import { Notice, ToggleComponent, setIcon } from "obsidian"
import type { Setting, SettingDefinitionRender } from "obsidian"
import { t } from "@/i18n"
import { ElectronDirectoryPicker } from "@/features/ai-task/services/ElectronDirectoryPicker"
import {
  listAiAgents,
  type AiAgentDefinition,
} from "@/features/ai-task/agents"
import {
  getEnabledAiHosts,
  listEnabledAiAgents,
  resolveDefaultAiHost,
  toggleEnabledAiHost,
} from "@/features/ai-task/config/enabledAgents"
import { renderAgentDefaults } from "./aiAgentDefaults"
import { AgentSetupStatus, type AgentSetupElements } from "./aiAgentSetup"
import { installerNoticeRow } from "./installerNotice"
import { renderAiAgentIcon } from "@/features/ai-task/ui/agentIcons"
import { applyIcon, createIconSpan } from "@/ui/icons"
import {
  isSkipPermissionsAllowedOnThisDevice,
  setSkipPermissionsAllowedOnThisDevice,
} from "@/features/ai-task/services/AiSkipPermissionsConsent"
import type { AiTaskHost } from "@/features/ai-task/types"
import { DEFAULT_SETTINGS } from "@/settings/defaults"
import { clampedNumber, validateExistingVaultPath, vaultPath } from "@/settings/controlHandlers"
import {
  AiTaskToggleGuard,
  handleAiTaskEnabledToggle,
} from "@/settings/services/aiTaskLifecycle"
import type {
  SectionContext,
  SectionModule,
} from "@/settings/types"

/**
 * On Windows these launch through a shim that swallows the child process, so a
 * run started from one can never be stopped. Rejected outright rather than
 * failing later at launch.
 */
function isUnsupportedWindowsCliShim(path: string): boolean {
  return /\.(?:bat|cmd|ps1)$/iu.test(path)
}

function agentDisplayName(agent: AiAgentDefinition): string {
  return t(`taskChuteView.${agent.label.key}`, agent.label.fallback)
}

async function writeCliPath(
  ctx: SectionContext,
  agent: AiAgentDefinition,
  value: string,
  setup: AgentSetupStatus,
): Promise<{ saved: string; rejected: boolean }> {
  const normalized = value.trim()
  const rejected = isUnsupportedWindowsCliShim(normalized)
  if (rejected) {
    new Notice(
      t(
        "settings.aiTask.pathShimUnsupported",
        "Windows .cmd/.bat/.ps1 shims cannot be used as manual CLI paths. Leave this empty for auto-detection or select the actual executable/package entrypoint.",
      ),
    )
  }
  const saved = rejected ? "" : normalized
  ctx.plugin.settings[agent.pathSetting.key] = saved
  // The locator caches the resolved binary, so a new path has to invalidate
  // it or the next run still uses the old one. Before the save: a check
  // started while it is written already looks at the new path.
  ctx.plugin.aiTaskManager?.invalidateBinaryCache()
  setup.forget(agent.id)
  await ctx.plugin.saveSettings()
  return { saved, rejected }
}

function botsHereDescription({ plugin }: SectionContext): string {
  const about = t(
    "settings.aiTask.botsHereDesc",
    "Bots work on one computer, at the times of their schedule, while Obsidian is open there. After you switch, the computer before it can still run them until the sync is done.",
  )
  const name = plugin.settings.activeRunnerMachineName
  return plugin.bots?.runner.host === "elsewhere" && name
    ? `${about} ${t("settings.aiTask.botsElsewhere", "Now: {name}", { name })}`
    : about
}

/**
 * Everything a Pro license unlocks. Only reached from the Pro page, which has
 * already checked entitlement.
 */
export function aiTaskSection(guard: AiTaskToggleGuard): SectionModule {
  /** Per-host drawer state overrides (undefined = auto-expand when a custom path is already stored). */
  const drawerOverrides = new Map<AiTaskHost, boolean>()
  /** Opens the drawer of an agent in the rendered list, at its path. */
  const pathOpeners = new Map<AiTaskHost, () => void>()
  let setupStatus: AgentSetupStatus | null = null
  let enabledToggle: ToggleComponent | undefined
  let isShowingEnabled = false

  const getSetupStatus = (ctx: SectionContext): AgentSetupStatus => {
    setupStatus ??= new AgentSetupStatus(ctx.plugin, (host) => pathOpeners.get(host)?.())
    return setupStatus
  }

  const setEnabled = async (ctx: SectionContext, value: boolean): Promise<void> => {
    await handleAiTaskEnabledToggle(ctx.plugin, guard, value)
    // The switch turned when it was pressed; the setting may have stayed. Setting it can report a change too.
    isShowingEnabled = true
    enabledToggle?.setValue(ctx.plugin.settings.aiTaskEnabled ?? false)
    isShowingEnabled = false
    ctx.refreshDomState()
    setupStatus?.draw()
  }

  const isDrawerOpen = (ctx: SectionContext, agent: AiAgentDefinition): boolean => {
    const override = drawerOverrides.get(agent.id)
    if (override !== undefined) return override
    return (ctx.plugin.settings[agent.pathSetting.key]?.trim().length ?? 0) > 0
  }

  const agentsRow = (ctx: SectionContext): SettingDefinitionRender => ({
    name: t("settings.aiTask.enabledAgentsName", "Enabled AI agents"),
    desc: t(
      "settings.aiTask.enabledAgentsDesc",
      "Choose the model and effort for each agent. Only enabled agents appear in task and goal menus. Set a location only when it is not found automatically.",
    ),
    render: (setting: Setting) => {
      // Mount inside setting.controlEl (never directly onto SettingGroup),
      // turning the setting row into a full-width vertical block.
      setting.settingEl.addClass("taskchute-ai-agents-setting")
      const hostEl = setting.controlEl
      const wrapper = hostEl.createDiv({ cls: "taskchute-ai-agents" })
      const listEl = wrapper.createDiv({ cls: "taskchute-ai-agents__list" })
      const warningEl = wrapper.createEl("p", {
        cls: "taskchute-ai-agents__warning",
        text: "",
        attr: { "aria-live": "polite" },
      })

      const setup = getSetupStatus(ctx)
      const setupRows = new Map<AiTaskHost, AgentSetupElements>()
      const enabledHosts = getEnabledAiHosts(ctx.plugin.settings)
      const enabledSet = new Set<AiTaskHost>(enabledHosts)

      for (const agent of listAiAgents()) {
        const isEnabled = enabledSet.has(agent.id)
        const isLastEnabled = isEnabled && enabledHosts.length <= 1
        const drawerOpen = isDrawerOpen(ctx, agent)
        const name = agentDisplayName(agent)

        const rowEl = listEl.createDiv({
          cls: isEnabled
            ? "taskchute-ai-agent-row"
            : "taskchute-ai-agent-row is-disabled",
          attr: {
            "data-ai-host": agent.id,
            "data-ai-enabled": isEnabled ? "true" : "false",
          },
        })
        const mainEl = rowEl.createDiv({ cls: "taskchute-ai-agent-row__main" })

        const iconEl = mainEl.createSpan({
          cls: "taskchute-ai-agent-row__icon",
          attr: { "aria-hidden": "true" },
        })
        renderAiAgentIcon(iconEl, agent.id, 22)

        const textEl = mainEl.createDiv({ cls: "taskchute-ai-agent-row__text" })
        const titleEl = textEl.createDiv({ cls: "taskchute-ai-agent-row__title" })
        titleEl.createSpan({ cls: "taskchute-ai-agent-row__name", text: name })
        const statusEl = titleEl.createSpan({
          cls: "taskchute-ai-agent-row__status",
          attr: { "aria-live": "polite" },
        })

        const subEl = textEl.createDiv({ cls: "taskchute-ai-agent-row__sub" })
        subEl.createEl("code", { text: agent.command })
        if (agent.settingsNote) {
          subEl.createSpan({
            text: ` · ${t(agent.settingsNote.key, agent.settingsNote.fallback)}`,
          })
        }

        const quotaEl = textEl.createDiv({ cls: "taskchute-ai-agent-row__sub", attr: { "data-ai-quota": agent.id } })
        const actionsEl = textEl.createDiv({ cls: "taskchute-ai-agent-row__actions" })

        const checkButton = mainEl.createEl("button", {
          text: t("settings.aiTask.checkSetup", "Check"),
          attr: { type: "button", "data-ai-check": agent.id },
        })

        const pathToggleLabel = t("settings.aiTask.pathSettings", "Model and path")
        const pathToggle = mainEl.createEl("button", {
          cls: "taskchute-ai-agent-row__path-toggle",
          text: pathToggleLabel,
          attr: {
            type: "button",
            "aria-expanded": drawerOpen ? "true" : "false",
            "data-ai-path-toggle": agent.id,
          },
        })
        const chevronEl = createIconSpan(pathToggle, drawerOpen ? "chevron-down" : "chevron-right")

        const useAgentLabel = t("settings.aiTask.useAgentAria", "Use {agent}", {
          agent: name,
        })
        const toggle = new ToggleComponent(mainEl)
          .setValue(isEnabled)
          .setDisabled(isLastEnabled)
          .setTooltip(
            isLastEnabled
              ? t("settings.aiTask.minOneAgentWarning", "Keep at least one AI agent enabled.")
              : useAgentLabel,
          )
        toggle.toggleEl.setAttr("data-ai-host-toggle", agent.id)
        toggle.toggleEl.setAttr("aria-label", useAgentLabel)

        const drawerEl = rowEl.createDiv({
          cls: "taskchute-ai-agent-row__drawer",
          attr: { "data-ai-path-drawer": agent.id },
        })
        drawerEl.hidden = !drawerOpen
        renderAgentDefaults(drawerEl, ctx, agent.id)

        const drawerRowEl = drawerEl.createDiv({
          cls: "taskchute-ai-agent-row__drawer-row",
        })
        const inputId = `taskchute-ai-path-${agent.id}`
        drawerRowEl.createEl("label", {
          cls: "taskchute-ai-agent-row__drawer-label",
          text: t("settings.aiTask.pathInputLabel", "Location of {agent}", {
            agent: name,
          }),
          attr: { for: inputId },
        })

        let committed = ctx.plugin.settings[agent.pathSetting.key] ?? ""
        const pathInput = drawerRowEl.createEl("input", {
          cls: "taskchute-ai-agent-row__drawer-input",
          attr: {
            id: inputId,
            type: "text",
            placeholder: t(
              "settings.aiTask.pathPlaceholder",
              "Auto-detect (recommended)",
            ),
            "data-ai-path-input": agent.id,
          },
        })
        pathInput.value = committed

        const commitPath = async (rawValue: string): Promise<void> => {
          if (rawValue === committed) return
          const { saved, rejected } = await writeCliPath(
            ctx,
            agent,
            rawValue,
            setup,
          )
          committed = saved
          // Only the text this commit sent is tidied: anything typed while it saved is kept.
          if (pathInput.value === rawValue && rawValue !== committed) {
            pathInput.value = committed
          }
          if (rejected) {
            ctx.update()
          }
        }

        pathInput.addEventListener("blur", () => {
          void commitPath(pathInput.value)
        })
        pathInput.addEventListener("keydown", (event: KeyboardEvent) => {
          if (event.key === "Enter") pathInput.blur()
        })

        const browseLabel = t("settings.aiTask.pathBrowse", "Browse")
        const browseButton = drawerRowEl.createEl("button", {
          cls: "clickable-icon taskchute-ai-agent-row__browse",
          attr: {
            type: "button",
            "aria-label": browseLabel,
            title: browseLabel,
            "data-ai-path-browse": agent.id,
          },
        })
        setIcon(browseButton, "folder")
        browseButton.addEventListener("click", () => {
          void (async () => {
            const selected = await new ElectronDirectoryPicker().selectFile({
              defaultPath: ctx.plugin.settings[agent.pathSetting.key] ?? "",
              title: t(agent.pathSetting.name.key, agent.pathSetting.name.fallback),
            })
            if (!selected) return
            drawerOverrides.set(agent.id, true)
            const { saved } = await writeCliPath(
              ctx,
              agent,
              selected,
              setup,
            )
            committed = saved
            pathInput.value = committed
            ctx.update()
          })()
        })

        drawerEl.createEl("p", {
          cls: "taskchute-ai-agent-row__drawer-desc",
          text: t(agent.pathSetting.desc.key, agent.pathSetting.desc.fallback),
        })
        const itemsEl = drawerEl.createDiv({ cls: "taskchute-ai-agent-row__setup" })
        setupRows.set(agent.id, { statusEl, quotaEl, actionsEl, itemsEl, checkButton })

        const setDrawerOpen = (nextOpen: boolean): void => {
          drawerOverrides.set(agent.id, nextOpen)
          drawerEl.hidden = !nextOpen
          pathToggle.setAttribute("aria-expanded", nextOpen ? "true" : "false")
          applyIcon(chevronEl, nextOpen ? "chevron-down" : "chevron-right")
        }
        pathToggle.addEventListener("click", () => setDrawerOpen(drawerEl.hidden))
        pathOpeners.set(agent.id, () => {
          setDrawerOpen(true)
          pathInput.focus()
        })

        toggle.onChange(() => {
          void (async () => {
            const result = toggleEnabledAiHost(ctx.plugin.settings, agent.id)
            if (!result.ok) {
              toggle.setValue(true)
              warningEl.textContent = t(
                "settings.aiTask.minOneAgentWarning",
                "Keep at least one AI agent enabled.",
              )
              return
            }
            warningEl.textContent = ""
            ctx.plugin.settings.aiTaskEnabledHosts = result.enabledHosts
            ctx.plugin.settings.aiTaskDefaultHost = result.defaultHost
            await ctx.plugin.saveSettings()
            ctx.update()
          })()
        })
      }

      setup.show(setupRows)
      return () => setup.hide(setupRows)
    },
  })

  return {
    items: (ctx) => {
      const enabledAgents = listEnabledAiAgents(ctx.plugin.settings)
      const defaultHost = resolveDefaultAiHost(ctx.plugin.settings)
      return [
        {
          type: "group",
          heading: t("settings.aiTask.heading", "AI task"),
          items: [
            {
              name: t("settings.aiTask.enable", "Enable AI tasks"),
              desc: t(
                "settings.aiTask.enableDesc",
                "Hand tasks to an AI (Claude Code, Codex, Cursor, or Antigravity) and chat with it in the AI run pane (desktop only).",
              ),
              render: (setting) => {
                setting.addToggle((toggle) => {
                  enabledToggle = toggle
                    .setValue(ctx.plugin.settings.aiTaskEnabled ?? false)
                    .onChange((value) => {
                      if (!isShowingEnabled) void setEnabled(ctx, value)
                    })
                })
              },
            },
            installerNoticeRow(() => ctx.plugin.settings.aiTaskEnabled ?? false),
            {
              name: t("settings.aiTask.botsHereName", "Bots work on this computer"),
              desc: botsHereDescription(ctx),
              control: {
                type: "toggle",
                key: "aiBotsOnThisComputer",
                defaultValue: false,
              },
            },
            agentsRow(ctx),
            {
              name: t("settings.aiTask.defaultHostName", "Default AI"),
              desc: t(
                "settings.aiTask.defaultHostDesc",
                "The AI chosen first when creating a new AI task or starting a human task with AI from the goal tree. Choose from enabled agents.",
              ),
              control: {
                type: "dropdown",
                key: "aiTaskDefaultHost",
                defaultValue: defaultHost,
                options: Object.fromEntries(
                  enabledAgents.map((agent) => [agent.id, agentDisplayName(agent)]),
                ),
              },
            },
            {
              name: t("settings.aiTask.projectTemplateName", "Template for projects made with AI"),
              desc: t(
                "settings.aiTask.projectTemplateDesc",
                "The note a project made with AI starts from; the AI fills it in along its headings. Left empty, the usual project template is used.",
              ),
              control: {
                type: "file",
                key: "aiProjectTemplatePath",
                defaultValue: "",
                filter: (file) => file.extension === "md",
                validate: (value) => validateExistingVaultPath(ctx, value, "file"),
              },
            },
            {
              name: t("settings.aiTask.goalTemplateName", "Template for goals made with AI"),
              desc: t(
                "settings.aiTask.goalTemplateDesc",
                "The note a goal made with AI starts from; the AI fills it in along its sections. Left empty, a goal gets the usual purpose and success line sections.",
              ),
              control: {
                type: "file",
                key: "aiGoalTemplatePath",
                defaultValue: "",
                filter: (file) => file.extension === "md",
                validate: (value) => validateExistingVaultPath(ctx, value, "file"),
              },
            },
            {
              name: t("settings.aiTask.retentionName", "Run log retention (days)"),
              desc: t(
                "settings.aiTask.retentionDesc",
                "Run log notes older than this many days are deleted automatically.",
              ),
              control: {
                type: "number",
                key: "aiTaskLogRetentionDays",
                defaultValue: DEFAULT_SETTINGS.aiTaskLogRetentionDays,
                min: 1,
                step: 1,
                placeholder: String(DEFAULT_SETTINGS.aiTaskLogRetentionDays),
              },
            },
            {
              name: t(
                "settings.aiTask.skipPermissionsName",
                "Allow skip permissions on this device",
              ),
              desc: t(
                "settings.aiTask.skipPermissionsDesc",
                "When on, every AI task set to skip permissions runs without asking, including ones that start automatically. This setting belongs to this device and is not synced. When off, starting such a task with ▶ asks first, and an automatic start runs it in auto mode.",
              ),
              control: {
                type: "toggle",
                key: "aiSkipPermissionsOnThisDevice",
                defaultValue: false,
              },
            },
          ],
        },
      ]
    },

    handlers: {
      aiTaskEnabled: {
        read: (ctx) => ctx.plugin.settings.aiTaskEnabled ?? false,
        // Not one of the ordinary toggles: the service owns persisting, waiting
        // out any previous runtime, and dropping completions that a newer
        // toggle or a reloaded plugin has overtaken.
        write: (value, ctx) => setEnabled(ctx, Boolean(value)),
      },
      aiBotsOnThisComputer: {
        read: (ctx) => ctx.plugin.bots?.runner.host === "here",
        write: async (value, ctx) => {
          const runner = ctx.plugin.bots?.runner
          await (value ? runner?.runHere() : runner?.stopHere())
        },
      },
      // LEV-386: kept on this device, never in data.json (which a vault syncs).
      aiSkipPermissionsOnThisDevice: {
        read: (ctx) => isSkipPermissionsAllowedOnThisDevice(ctx.app),
        write: (value, ctx) =>
          setSkipPermissionsAllowedOnThisDevice(ctx.app, Boolean(value)),
      },
      aiTaskDefaultHost: {
        read: (ctx) => resolveDefaultAiHost(ctx.plugin.settings),
        write: async (value, ctx) => {
          const resolved = resolveDefaultAiHost({
            aiTaskEnabledHosts: ctx.plugin.settings.aiTaskEnabledHosts,
            aiTaskDefaultHost: value,
          })
          ctx.plugin.settings.aiTaskDefaultHost = resolved
          await ctx.plugin.saveSettings()
        },
      },
      aiProjectTemplatePath: vaultPath({
        read: (settings) => settings.aiProjectTemplatePath,
        write: (settings, value) => {
          settings.aiProjectTemplatePath = value
        },
        empty: null,
        kind: "file",
      }),
      aiGoalTemplatePath: vaultPath({
        read: (settings) => settings.aiGoalTemplatePath,
        write: (settings, value) => {
          settings.aiGoalTemplatePath = value
        },
        empty: null,
        kind: "file",
      }),
      aiTaskLogRetentionDays: clampedNumber({
        read: (settings) => settings.aiTaskLogRetentionDays,
        write: (settings, value) => {
          settings.aiTaskLogRetentionDays = value
        },
        min: 1,
        fallback: DEFAULT_SETTINGS.aiTaskLogRetentionDays ?? 30,
      }),
    },
  }
}
