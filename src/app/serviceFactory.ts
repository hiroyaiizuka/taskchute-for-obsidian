import { Notice } from "obsidian"
;

import { t, type TranslationKey } from "../i18n";
import { PathService } from "../services/PathService";
import { RoutineAliasService } from "../features/routine/services/RoutineAliasService";
import DayStatePersistenceService from "../services/DayStatePersistenceService";

import type { TaskChutePlugin } from "../types";

export interface InitializedServices {
  pathManager: PathService;
  dayStateService: DayStatePersistenceService;
  routineAliasService: RoutineAliasService;
}

export async function initializeServices(plugin: TaskChutePlugin): Promise<InitializedServices> {
  const pathManager = new PathService(plugin);
  // RoutineAliasService expects plugin.pathManager to exist when loading aliases
  plugin.pathManager = pathManager;
  const dayStateService = new DayStatePersistenceService(plugin);
  pathManager.onFolderChosen((kind) => {
    if (kind === "log") {
      dayStateService.clearCache();
    }
  });
  const routineAliasService = new RoutineAliasService(plugin);
  await routineAliasService.loadAliases();

  return {
    pathManager,
    dayStateService,
    routineAliasService,
  };
}

export async function ensureRequiredFolders(pathManager: PathService): Promise<boolean> {
  const finish = pathManager.beginStartupFolderCheck();
  let projectFolderFailed = false;
  const targets: Array<{
    labelKey: TranslationKey;
    fallback: string;
    kind: "task" | "project" | "log" | "review";
  }> = [
    {
      labelKey: "paths.taskFolder",
      fallback: "Task folder",
      kind: "task",
    },
    {
      labelKey: "paths.projectFolder",
      fallback: "Project folder",
      kind: "project",
    },
    {
      labelKey: "paths.logDataFolder",
      fallback: "Log data folder",
      kind: "log",
    },
    {
      labelKey: "paths.reviewDataFolder",
      fallback: "Review data folder",
      kind: "review",
    },
  ];

  for (const target of targets) {
    const label = t(target.labelKey, target.fallback);
    try {
      const { kind } = target;
      if (kind === "project") {
        const chosen = pathManager.getChosenProjectFolderPath();
        if (chosen) await pathManager.ensureFolderExists(chosen);
        else await pathManager.verifyGroupFolderPath(kind); // Discover an older Project without creating Projects.
        continue;
      }
      const path = await pathManager.verifyGroupFolderPath(kind);
      if (!path) continue;
      await pathManager.ensureFolderExists(path);
      // A new vault has no name to remember until the folder exists.
      if (pathManager.peekGroupFolderPath(kind) === null) await pathManager.verifyGroupFolderPath(kind);
    } catch {
      if (target.kind === "project") projectFolderFailed = true;
      try {
        new Notice(
          t("notices.folderCreationFailed", "Failed to create {label}", { label }),
        );
      } catch {
        // Ignore if Notice is not available (e.g., in tests)
      }
    }
  }
  const saved = await finish();
  return saved && !projectFolderFailed;
}
