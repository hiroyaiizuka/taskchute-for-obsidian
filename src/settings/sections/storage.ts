import { t } from "@/i18n"
import { FOLDER_NAME_PAIRS, type FolderKind } from "@/services/folderNames"
import type { LocationMode } from "@/types"
import { folderKindLabel } from "@/ui/modals/ChooseFolderModal"
import { choice, validateExistingVaultPath, vaultPath } from "../controlHandlers"
import type { ControlHandler, SectionContext, SectionModule } from "../types"

const FOLDER_CHOICE_KINDS: readonly FolderKind[] = ["task", "log", "review", "project", "goal"]

function currentMode(ctx: SectionContext): LocationMode {
  return ctx.plugin.settings.locationMode ?? "vaultRoot"
}

function isFolderChoiceKind(raw: string): raw is FolderKind {
  return Object.prototype.hasOwnProperty.call(FOLDER_NAME_PAIRS, raw)
}

function isFolderChoiceVisible(ctx: SectionContext, kind: FolderKind): boolean {
  if (ctx.plugin.pathManager?.hasConflictingFolders?.(kind) !== true) return false
  if (ctx.plugin.pathManager?.peekGroupFolderPath && ctx.plugin.pathManager.peekGroupFolderPath(kind) !== null) {
    return false
  }
  if (kind === "project" && Boolean(ctx.plugin.settings.projectsFolder?.trim())) return false
  if (kind === "goal" && Boolean(ctx.plugin.settings.goalsFolder?.trim())) return false
  return true
}

function candidateOptions(ctx: SectionContext, kind: FolderKind): Record<string, string> {
  const { singular, plural } = FOLDER_NAME_PAIRS[kind]
  const paths = ctx.plugin.pathManager?.getCandidateFolderPaths?.(kind) ?? {
    singular,
    plural,
    singularPath: `TaskChute/${singular}`,
    pluralPath: `TaskChute/${plural}`,
  }
  return {
    "": t("chooseFolder.unselected", "Choose a folder…"),
    [paths.singular]: paths.singularPath,
    [paths.plural]: paths.pluralPath,
  }
}

function folderChoiceHandler(kind: FolderKind): ControlHandler<string> {
  const { singular, plural } = FOLDER_NAME_PAIRS[kind]
  return {
    read: (ctx) => {
      const remembered = ctx.plugin.settings.folderNames?.[kind]
      return remembered === singular || remembered === plural ? remembered : ""
    },
    write: async (raw, ctx) => {
      if (raw !== singular && raw !== plural) return
      if (ctx.plugin.pathManager?.chooseFolderName) {
        await ctx.plugin.pathManager.chooseFolderName(kind, raw, (chosenPath) => {
          if (kind !== "goal" || !ctx.plugin.settings.goalFeatureEnabled || ctx.plugin.settings.goalsFolder?.trim()) {
            return
          }
          const prevGoalsFolder = ctx.plugin.settings.goalsFolder
          ctx.plugin.settings.goalsFolder = chosenPath
          return () => {
            if (ctx.plugin.settings.goalsFolder === chosenPath) {
              ctx.plugin.settings.goalsFolder = prevGoalsFolder
            }
          }
        })
      } else {
        ctx.plugin.settings.folderNames = { ...ctx.plugin.settings.folderNames, [kind]: raw }
        await ctx.plugin.saveSettings()
      }
      ctx.update()
    },
  }
}

/** Where TaskChute keeps its task, log and review files. */
export const storageSection: SectionModule = {
  items: (ctx) => [
    {
      type: "group",
      heading: t("settings.heading", "TaskChute file paths"),
      items: [
        {
          name: t(
            "settings.storage.baseLocationName",
            "Default storage location",
          ),
          desc: t(
            "settings.storage.baseLocationDesc",
            "Save task/log/review under the selected base.",
          ),
          control: {
            type: "dropdown",
            key: "locationMode",
            defaultValue: "vaultRoot",
            options: {
              vaultRoot: t(
                "settings.storage.baseOptions.vaultRoot",
                "Vault root (TaskChute/...)",
              ),
              specifiedFolder: t(
                "settings.storage.baseOptions.specifiedFolder",
                "Below specified folder",
              ),
            },
          },
        },
        {
          name: t("settings.storage.specifiedFolderName", "Specified folder"),
          desc: t(
            "settings.storage.specifiedFolderDesc",
            "TaskChute/... will be created under this folder.",
          ),
          // Only meaningful under the matching mode; the row stays in the tree
          // so switching modes is a predicate flip rather than a rebuild.
          visible: () => currentMode(ctx) === "specifiedFolder",
          control: {
            type: "folder",
            key: "specifiedFolder",
            defaultValue: "",
            validate: (value) => validateExistingVaultPath(ctx, value, "folder"),
          },
        },
        ...FOLDER_CHOICE_KINDS.map((kind) => ({
          name: folderKindLabel(kind),
          desc: (() => {
            const { singular, plural } = FOLDER_NAME_PAIRS[kind]
            const paths = ctx.plugin.pathManager?.getCandidateFolderPaths?.(kind)
            return t(
              "chooseFolder.message",
              "Both {first} and {second} contain files. Choose which folder to use.",
              {
                first: paths?.singularPath ?? `TaskChute/${singular}`,
                second: paths?.pluralPath ?? `TaskChute/${plural}`,
              },
            )
          })(),
          visible: () => isFolderChoiceVisible(ctx, kind),
          control: {
            type: "dropdown" as const,
            key: `folderChoice.${kind}`,
            defaultValue: "",
            options: candidateOptions(ctx, kind),
          },
        })),
      ],
    },
  ],

  handlers: {
    locationMode: choice<LocationMode>({
      read: (settings) => settings.locationMode ?? "vaultRoot",
      write: (settings, value) => {
        settings.locationMode = value
      },
      normalize: (raw) =>
        raw === "specifiedFolder" ? "specifiedFolder" : "vaultRoot",
      after: (_value, ctx) => {
        ctx.update()
      },
    }),
    specifiedFolder: vaultPath({
      read: (settings) => settings.specifiedFolder,
      write: (settings, value) => {
        settings.specifiedFolder = value
      },
      empty: undefined,
      kind: "folder",
      after: (_value, ctx) => {
        ctx.update()
      },
    }),
  },

  prefixHandlers: {
    folderChoice: (suffix) => (isFolderChoiceKind(suffix) ? folderChoiceHandler(suffix) : undefined),
  },
}
