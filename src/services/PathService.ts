import { Plugin, TFolder, normalizePath } from 'obsidian'
;
import { TaskChuteSettings } from '../types';
import { t } from '../i18n';
import { FOLDER_NAME_PAIRS, decideFolderName, type FolderKind, type FolderState } from './folderNames';

// Obsidian 1.13 declares `settings?: unknown` on Plugin and asks subclasses to
// give it a concrete type. Omitting it rather than intersecting keeps `.settings`
// resolving to ours; see TaskChutePlugin in ../types.
type PluginWithTaskChuteSettings = Omit<Plugin, "settings"> & {
  settings: TaskChuteSettings;
  saveSettings?: () => Promise<void>;
};

export class PathService {
  private plugin: PluginWithTaskChuteSettings;

  constructor(plugin: PluginWithTaskChuteSettings) {
    this.plugin = plugin;
  }

  static GROUP = 'TaskChute' as const;
  /** Fixed names. Task, Log, Review, Project and Goal are decided per vault (folderNames.ts). */
  static SUBDIR = {
    recipe: 'Recipes',
    aiLogs: 'AI/Logs',
  } as const;

  private resolveBase(): string {
    const mode = this.plugin.settings.locationMode ?? 'vaultRoot';
    if (mode === 'specifiedFolder') {
      const specified = (this.plugin.settings.specifiedFolder || '').trim();
      if (!specified) return '';
      return normalizePath(specified);
    }
    return '';
  }

  private join(...parts: string[]): string {
    const filtered = parts.filter((p) => !!p && p.trim().length > 0);
    return normalizePath(filtered.join('/'));
  }

  private groupPath(): string {
    return this.join(this.resolveBase(), PathService.GROUP);
  }

  private folderState(path: string): FolderState {
    const folder = this.plugin.app?.vault?.getAbstractFileByPath(path);
    if (!(folder instanceof TFolder)) return { exists: false, filled: false };
    return { exists: true, filled: folder.children.length > 0 };
  }

  /** <base>/TaskChute/<Task|Tasks, …>, whichever this vault uses. */
  getGroupFolderPath(kind: FolderKind): string {
    const group = this.groupPath();
    const { singular, plural } = FOLDER_NAME_PAIRS[kind];
    const remembered = this.plugin.settings.folderNames?.[kind];
    const decision = decideFolderName({
      singular,
      plural,
      remembered,
      stateOf: (name) => this.folderState(this.join(group, name)),
    });
    // Before the layout is ready the vault's folders aren't listed yet, so an
    // answer then may be wrong: use it, but don't keep it.
    if (decision.remember && this.plugin.app?.workspace?.layoutReady !== false) {
      this.rememberFolderName(kind, decision.name);
    }
    return this.join(group, decision.name);
  }

  private rememberFolderName(kind: FolderKind, name: string): void {
    const settings = this.plugin.settings;
    settings.folderNames = { ...settings.folderNames, [kind]: name };
    void this.plugin.saveSettings?.().catch((error: unknown) => {
      console.warn('[PathService] Failed to remember the folder name', error);
    });
  }

  getTaskFolderPath(): string {
    return this.getGroupFolderPath('task');
  }

  /** The folder chosen in the settings, or <base>/TaskChute/Projects (Project in older vaults). */
  getProjectFolderPath(): string | null {
    return this.getChosenProjectFolderPath() ?? this.getGroupFolderPath('project');
  }

  /** Only the folder the person chose; null while they haven't. */
  getChosenProjectFolderPath(): string | null {
    const raw = this.plugin.settings.projectsFolder;
    if (!raw) return null;
    return normalizePath(raw);
  }

  getLogDataPath(): string {
    return this.getGroupFolderPath('log');
  }

  getReviewDataPath(): string {
    return this.getGroupFolderPath('review');
  }

  getRecipeFolderPath(): string {
    const base = this.resolveBase();
    return this.join(base, PathService.GROUP, PathService.SUBDIR.recipe);
  }

  // AI run log notes live under <base>/TaskChute/AI/Logs/YYYY-MM.
  // Folders are created lazily by AiTaskLogWriter (not in ensureRequiredFolders).
  getAiLogsPath(): string {
    const base = this.resolveBase();
    return this.join(base, PathService.GROUP, PathService.SUBDIR.aiLogs);
  }

  getAiLogsMonthPath(yearMonth: string): string {
    return normalizePath(`${this.getAiLogsPath()}/${yearMonth}`);
  }

  getLogYearPath(year: number | string): string {
    const logPath = this.getLogDataPath();
    return normalizePath(`${logPath}/${year}`);
  }

  async ensureYearFolder(year: number | string): Promise<string> {
    const yearPath = this.getLogYearPath(year);
    await this.ensureFolderExists(yearPath);
    return yearPath;
  }

  validatePath(path: string): { valid: boolean; error?: string } {
    if (path.startsWith("/") || path.match(/^[A-Za-z]:\\/)) {
      return {
        valid: false,
        error: t('paths.errors.absoluteNotAllowed', 'Absolute paths are not allowed'),
      };
    }
    if (path.includes("..")) {
      return {
        valid: false,
        error: t('paths.errors.parentSegmentNotAllowed', "Paths cannot include '..'"),
      };
    }
    if (path.match(/[<>"|?*]/)) {
      return {
        valid: false,
        error: t(
          'paths.errors.invalidCharacters',
          'Paths cannot contain special characters',
        ),
      };
    }
    return { valid: true };
  }

  async ensureFolderExists(path: string): Promise<void> {
    const folder = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!folder) {
      try {
        await this.plugin.app.vault.createFolder(path);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes("Folder already exists")
        ) {
          return;
        }
        throw error;
      }
    }
  }
}
