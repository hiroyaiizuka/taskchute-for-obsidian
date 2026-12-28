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
    if (typeof window === 'undefined' || !plugin.registerDomEvent) return;

    // A reload can tear down this window while the folder check is awaiting I/O.
    // Leave the names dirty. The next window can discover them from the vault.
    plugin.registerDomEvent(window, 'beforeunload', () => { this.leaving = true; }, true);
    // A canceled close may not fire pageshow. Resume on real input in this
    // window too, never on a timer that might run before pagehide.
    const resume = () => {
      if (!this.leaving || this.disposed) return;
      this.leaving = false;
      if (this.unsavedFolderNames) this.scheduleFlush();
    };
    const onInput = (event: Event) => { if (event.isTrusted) resume(); };
    plugin.registerDomEvent(window, 'pageshow', resume);
    plugin.registerDomEvent(window, 'pointerdown', onInput, true);
    plugin.registerDomEvent(window, 'keydown', onInput, true);
  }

  static GROUP = 'TaskChute' as const;
  /** Fixed names. Task, Log, Review, Project and Goal are decided per vault (folderNames.ts). */
  static SUBDIR = {
    recipe: 'Recipes',
    aiLogs: 'AI/Logs',
    aiProjects: 'AI/Projects',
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

  /** Names decided but not yet saved; flushRememberedFolderNames writes them. */
  private unsavedFolderNames = false;
  private flushTimer: number | null = null;

  /**
   * Whether a settings write may happen now. Set by the plugin: false while
   * the window is about to reload, when a write can be cut short and read
   * half-done ("Unexpected end of JSON input"). The names wait in memory and
   * are written by the next renderer.
   */
  canSaveSettingsNow: () => boolean = () => true;

  /**
   * Keeps the name in the settings and saves it a moment later, together with
   * any other name decided meanwhile — not on each decision, which raced
   * Obsidian reading data.json right after start.
   */
  private rememberFolderName(kind: FolderKind, name: string): void {
    const settings = this.plugin.settings;
    if (settings.folderNames?.[kind] === name) return;
    settings.folderNames = { ...settings.folderNames, [kind]: name };
    this.unsavedFolderNames = true;
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.disposed || this.flushTimer !== null || typeof window === 'undefined') return;
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      void this.flushRememberedFolderNames();
    }, 1000);
  }

  private disposed = false;
  private leaving = false;

  /**
   * Stops a pending save (plugin unload). The names stay in the settings
   * object. A flush that comes later — the layout-ready folder check still
   * running — writes nothing: the plugin is gone, and its write could cut
   * across the next instance's.
   */
  dispose(): void {
    this.disposed = true;
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  /** Saves the names decided since the last call, if any and if it is safe to write now. */
  async flushRememberedFolderNames(): Promise<void> {
    if (this.disposed || !this.unsavedFolderNames || !this.plugin.saveSettings) return;
    if (this.leaving || !this.canSaveSettingsNow()) return;
    this.unsavedFolderNames = false;
    try {
      await this.plugin.saveSettings();
    } catch (error) {
      this.unsavedFolderNames = true;
      console.warn('[PathService] Failed to remember the folder names', error);
    }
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

  /** What the AI and the Bots keep: <base>/TaskChute/AI. */
  getAiPath(): string {
    return this.join(this.resolveBase(), PathService.GROUP, 'AI');
  }

  /** Each project's AI room: <base>/TaskChute/AI/Projects/<name>/ (AGENTS.md, CLAUDE.md, MEMORY.md, sources/). */
  getAiProjectsPath(): string {
    return this.join(this.resolveBase(), PathService.GROUP, PathService.SUBDIR.aiProjects);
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
