import { discardMoves, noteLogConflict, selectedLog } from '@/services/observedRename'
import { Notice, Plugin, TFolder, normalizePath } from 'obsidian';
import { showChooseFolderModal } from '@/ui/modals/ChooseFolderModal';
import { isMissingPathError } from '@/utils/missingPath';
import { TaskChuteSettings } from '../types';
import { t } from '../i18n';
import {
  AmbiguousFolderError,
  FOLDER_NAME_PAIRS,
  decideFolderName,
  type FolderKind,
  type FolderNameChoices,
  type FolderState,
} from './folderNames';

// Obsidian 1.13 declares `settings?: unknown` on Plugin and asks subclasses to
// give it a concrete type. Omitting it rather than intersecting keeps `.settings`
// resolving to ours; see TaskChutePlugin in ../types.
type PluginWithTaskChuteSettings = Omit<Plugin, "settings"> & {
  settings: TaskChuteSettings;
  saveSettings?: () => Promise<void>;
};

const FOLDER_KINDS = Object.keys(FOLDER_NAME_PAIRS) as FolderKind[];
const alwaysActive = () => true;

function sameFolderNames(a: FolderNameChoices | undefined, b: FolderNameChoices | undefined): boolean {
  return FOLDER_KINDS.every((kind) => a?.[kind] === b?.[kind]);
}

interface StartupCheck {
  names: FolderNameChoices | undefined;
  failedTimer?: FolderNameChoices;
  deferred?: FolderNameChoices;
}

export class PathService {
  private plugin: PluginWithTaskChuteSettings;
  private savedFolderNames: FolderNameChoices;
  private readonly inFlightSaves = new Map<FolderNameChoices, Promise<void>>();
  private lastFailedSave?: FolderNameChoices;
  private startupCheck?: StartupCheck;
  private readonly pendingChoices = new Map<FolderKind, Promise<string | null>>();
  private readonly pendingChecks = new Map<FolderKind, {
    result: Promise<string | null>;
    callers: Set<() => boolean>;
  }>();
  private readonly listedConflicts = new Set<string>();
  /** Folders the user chose here, and whether that was ever saved. */
  private readonly choices = new Map<string, boolean>();
  private readonly choicesAwaitingIndex = new Set<string>();
  private readonly chosenListeners = new Set<(kind: FolderKind, path: string) => void>();
  private readonly verifiedListeners = new Set<(kind: FolderKind) => void>();
  private readonly resumeListeners = new Set<() => void>();

  constructor(plugin: PluginWithTaskChuteSettings) {
    this.plugin = plugin;
    this.savedFolderNames = { ...plugin.settings.folderNames };
    const hostWindow = typeof window !== 'undefined' ? window : undefined;
    if (!hostWindow || !plugin.registerDomEvent) return;

    // A reload can tear down this window while the folder check is awaiting I/O.
    // Leave the names dirty. The next window can discover them from the vault.
    plugin.registerDomEvent(
      hostWindow,
      'beforeunload',
      (event: Event) => {
        if (event.target && event.target !== hostWindow && event.target !== hostWindow.document) return;
        this.leaving = true;
        discardMoves(this);
        this.departure++;
        if (this.flushTimer !== null) {
          hostWindow.clearTimeout(this.flushTimer);
          this.flushTimer = null;
        }
      },
      true,
    );
    plugin.registerDomEvent(hostWindow, 'pageshow', (event: Event) => {
      if (event.target && event.target !== hostWindow && event.target !== hostWindow.document) return;
      if (!this.leaving || this.disposed) return;
      this.leaving = false;
      if (this.hasUnsavedFolderNames()) this.scheduleFlush();
      // A resumed view may subscribe again while it checks its folders.
      for (const resume of Array.from(this.resumeListeners)) resume();
    });
  }

  static GROUP = 'TaskChute' as const;
  /** Fixed names. Task, Log, Review, Project, Goal and Issue are decided per vault (folderNames.ts). */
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

  private inspectGroupFolder(kind: FolderKind) {
    const group = this.groupPath();
    const { singular, plural } = FOLDER_NAME_PAIRS[kind];
    const singularPath = this.join(group, singular);
    const pluralPath = this.join(group, plural);
    const singularState = this.folderState(singularPath);
    const pluralState = this.folderState(pluralPath);
    const remembered = this.plugin.settings.folderNames?.[kind];
    const bothFilled = (singularState.filled && pluralState.filled) || this.listedConflicts.has(singularPath);
    const decision = decideFolderName({
      singular,
      plural,
      remembered,
      stateOf: (name) => (name === singular ? singularState : pluralState),
    });
    return {
      group,
      singular,
      plural,
      singularPath,
      pluralPath,
      singularState,
      pluralState,
      bothFilled,
      remembered,
      decision,
    };
  }

  /** Whether both singular and plural candidate folders exist and hold files. */
  hasConflictingFolders(kind: FolderKind): boolean {
    if (this.plugin.app?.workspace?.layoutReady === false) return false;
    return this.inspectGroupFolder(kind).bothFilled;
  }

  getCandidateFolderPaths(kind: FolderKind): {
    singular: string;
    plural: string;
    singularPath: string;
    pluralPath: string;
  } {
    const { singular, plural, singularPath, pluralPath } = this.inspectGroupFolder(kind);
    return { singular, plural, singularPath, pluralPath };
  }

  /** Null while waiting for a directory listing or a user choice. */
  peekGroupFolderPath(kind: FolderKind): string | null {
    const { group, decision, singular, plural, remembered, bothFilled, singularState, pluralState } =
      this.inspectGroupFolder(kind);
    if (kind === 'log') noteLogConflict(this.plugin.app, bothFilled);
    if (remembered === singular || remembered === plural) {
      const path = this.join(group, remembered);
      // A choice made from the disk listing can precede the vault's child events.
      if ((remembered === singular ? singularState : pluralState).filled) this.choicesAwaitingIndex.delete(path);
      if (this.choicesAwaitingIndex.has(path)) return path;
    } else if (bothFilled) {
      return null;
    }
    if (decision.name === null) return null;
    if (decision.remember && typeof this.plugin.app?.vault?.adapter?.list === 'function') return null;
    if (decision.remember && this.canVerify()) {
      this.rememberFolderName(kind, decision.name);
    }
    return this.join(group, decision.name);
  }

  /** <base>/TaskChute/<Task|Tasks, …>, whichever this vault uses. Throws when held awaiting choice. */
  getGroupFolderPath(kind: FolderKind): string {
    const path = this.peekGroupFolderPath(kind);
    if (path !== null) return path;
    const { singularPath, pluralPath } = this.getCandidateFolderPaths(kind);
    throw new AmbiguousFolderError(kind, [singularPath, pluralPath]);
  }

  private establishedPath(kind: FolderKind): string | null {
    const { group, singular, plural, remembered } = this.inspectGroupFolder(kind);
    if (remembered !== singular && remembered !== plural) return null;
    const path = this.join(group, remembered);
    return this.peekGroupFolderPath(kind) === path ? path : null;
  }

  // A fresh view may read known paths after a cancelled close without
  // re-enabling discovery or waking readers from an earlier departure.
  captureEstablishedRead(kinds: readonly FolderKind[]): (() => boolean) | undefined {
    if (!this.leaving || this.disposed || this.plugin.app?.workspace?.layoutReady === false) return;
    const departure = this.departure;
    const pathFor = (kind: FolderKind) => kind === 'project'
      ? this.getChosenProjectFolderPath() ?? this.establishedPath(kind)
      : this.establishedPath(kind);
    const paths = kinds.map(pathFor);
    if (paths.includes(null)) return;
    return () => !this.disposed && this.leaving && departure === this.departure &&
      this.plugin.app?.workspace?.layoutReady !== false && kinds.every((kind, i) => pathFor(kind) === paths[i]);
  }

  canVerify(): boolean {
    return !this.disposed && !this.leaving && this.plugin.app?.workspace?.layoutReady !== false;
  }

  /** Checks the unindexed candidates without opening a chooser. */
  verifyGroupFolderPath(kind: FolderKind, active = alwaysActive): Promise<string | null> {
    if (!this.canVerify() || !active()) return Promise.resolve(null);
    const pending = this.pendingChecks.get(kind);
    if (pending) {
      pending.callers.add(active);
      return pending.result;
    }
    const path = this.peekGroupFolderPath(kind);
    if (path !== null || this.hasConflictingFolders(kind)) return Promise.resolve(path);
    // Closing a view cancels only its own interest, not a shared bootstrap check.
    const callers = new Set([active]);
    const result = this.checkFolderContents(kind, callers).finally(() => this.pendingChecks.delete(kind));
    this.pendingChecks.set(kind, { result, callers });
    return result;
  }

  private async listFolder(path: string, indexed: FolderState): Promise<FolderState | null> {
    if (indexed.filled) return indexed;
    try {
      const { files, folders } = await this.plugin.app.vault.adapter.list(path);
      // Finder can leave this file behind after every note has moved.
      const finderFile = `${path}/.DS_Store`;
      const filled = (folders?.length ?? 0) > 0 || (files?.some(file => file !== finderFile && file !== '.DS_Store') ?? false);
      return { exists: true, filled };
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      const missing = code === undefined
        ? isMissingPathError(error) || (error instanceof Error && error.message === "The folder doesn't exist.")
        : code === 'ENOENT';
      return missing ? { exists: false, filled: false } : null;
    }
  }

  private async checkFolderContents(kind: FolderKind, callers: Set<() => boolean>): Promise<string | null> {
    const { group, singular, plural, singularPath, pluralPath, singularState, pluralState, remembered } =
      this.inspectGroupFolder(kind);
    const [listedSingular, listedPlural] = await Promise.all([
      this.listFolder(singularPath, singularState),
      this.listFolder(pluralPath, pluralState),
    ]);
    if (!this.canVerify() || this.groupPath() !== group || !Array.from(callers).some(active => active())) return null;
    const current = this.inspectGroupFolder(kind);
    if (current.remembered === singular || current.remembered === plural) {
      const path = this.join(group, current.remembered);
      if (current.remembered !== remembered || this.choicesAwaitingIndex.has(path)) return path;
    }
    if (!listedSingular || !listedPlural) return null;
    const checkedSingular = current.singularState.filled ? current.singularState : listedSingular;
    const checkedPlural = current.pluralState.filled ? current.pluralState : listedPlural;
    const decision = decideFolderName({
      singular,
      plural,
      remembered,
      stateOf: name => name === singular ? checkedSingular : checkedPlural,
    });
    const path = decision.name === null ? null : this.join(group, decision.name);
    if (decision.name === null) this.listedConflicts.add(singularPath);
    else if (decision.remember) this.rememberFolderName(kind, decision.name);
    else if (path && decision.name === remembered) this.choicesAwaitingIndex.add(path);
    for (const listener of this.verifiedListeners) {
      listener(kind);
    }
    return path;
  }

  /** Only after a beforeunload that left this window alive. */
  onWindowRestored(listener: () => void): () => void {
    this.resumeListeners.add(listener);
    return () => this.resumeListeners.delete(listener);
  }

  /** A directory check settled, including when a user choice is still needed. */
  onFolderVerified(listener: (kind: FolderKind) => void): () => void {
    this.verifiedListeners.add(listener);
    return () => this.verifiedListeners.delete(listener);
  }

  /** Subscribes to explicit folder choices committed by the user. */
  onFolderChosen(listener: (kind: FolderKind, path: string) => void): () => void {
    this.chosenListeners.add(listener);
    return () => {
      this.chosenListeners.delete(listener);
    };
  }

  private isCurrentSnapshotInFlight(): boolean {
    for (const saving of this.inFlightSaves.keys()) {
      if (sameFolderNames(this.plugin.settings.folderNames, saving)) return true;
    }
    return false;
  }

  /** The save of a folder the user has just chosen, while it runs: a failed one gives the choice back. */
  folderChoiceSaving(kind: FolderKind): Promise<unknown> | null {
    if (!this.inFlightSaves.size || !this.hasConflictingFolders(kind)) return null;
    if (this.plugin.settings.folderNames?.[kind] === this.savedFolderNames[kind]) return null;
    return Promise.all(this.inFlightSaves.values());
  }

  /** Marks a settings save in flight and returns its completion callback. */
  noteFolderNamesSaving(current: FolderNameChoices | undefined): (succeeded: boolean) => void {
    const snapshot: FolderNameChoices = { ...current };
    let complete!: () => void;
    this.inFlightSaves.set(snapshot, new Promise<void>(resolve => { complete = resolve; }));
    if (
      this.flushTimer !== null &&
      typeof window !== 'undefined' &&
      sameFolderNames(this.plugin.settings.folderNames, snapshot)
    ) {
      // This save takes over the timer's work, but it can still fail.
      if (this.startupCheck) this.startupCheck.deferred = this.startupCheck.names;
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    return (succeeded: boolean) => {
      if (!this.inFlightSaves.delete(snapshot)) return;
      complete();
      if (!succeeded) {
        this.lastFailedSave = snapshot;
        return;
      }
      this.noteFolderNamesSaved(snapshot);
      if (this.hasUnsavedFolderNames() && !this.isCurrentSnapshotInFlight() && !this.leaving && !this.disposed) {
        this.scheduleFlush();
      }
    };
  }

  /** Records folder names confirmed persisted by a settings save. */
  noteFolderNamesSaved(saved: FolderNameChoices | undefined): void {
    for (const kind of FOLDER_KINDS) {
      const value = saved?.[kind];
      if (this.plugin.settings.folderNames?.[kind] !== value) continue;
      if (value === undefined) {
        delete this.savedFolderNames[kind];
      } else {
        this.savedFolderNames[kind] = value;
      }
    }
    if (!this.hasUnsavedFolderNames() && this.flushTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  /** Persists the user's explicit folder choice before returning its path. */
  async chooseFolderName(
    kind: FolderKind,
    name: string,
    beforeSave?: (chosenPath: string) => (() => void) | void,
  ): Promise<string> {
    const { group, singular, plural, singularPath, bothFilled, remembered } = this.inspectGroupFolder(kind);
    const conflict = (bothFilled && remembered !== singular && remembered !== plural) || this.listedConflicts.has(singularPath);
    if (name !== singular && name !== plural) {
      throw new Error(`Invalid folder choice for ${kind}: ${name}`);
    }
    // A dialog or settings tab left open from before the choice still offers both names.
    const inUse = remembered && this.choices.get(this.join(group, remembered)) ? this.peekGroupFolderPath(kind) : null;
    if (inUse) {
      if (remembered !== name) new Notice(t('chooseFolder.alreadyChosen', '{path} is already chosen and in use. Nothing was changed.', { path: inUse }), 10_000);
      return inUse;
    }
    const chosenPath = this.join(group, name);
    if (this.pendingChecks.has(kind) || this.listedConflicts.has(singularPath)) {
      this.choicesAwaitingIndex.add(chosenPath);
    }
    const hadEntry = Boolean(
      this.plugin.settings.folderNames &&
        Object.prototype.hasOwnProperty.call(this.plugin.settings.folderNames, kind),
    );
    const previousValue = this.plugin.settings.folderNames?.[kind];
    this.plugin.settings.folderNames = { ...this.plugin.settings.folderNames, [kind]: name };
    const rollbackExtra = beforeSave?.(chosenPath);
    const finish = this.noteFolderNamesSaving(this.plugin.settings.folderNames);
    try {
      if (this.plugin.saveSettings) {
        await this.plugin.saveSettings();
      }
      finish(true);
      this.choices.set(chosenPath, true);
    } catch (error) {
      finish(false);
      if (!this.choices.get(chosenPath)) this.choices.set(chosenPath, false);
      this.choicesAwaitingIndex.delete(chosenPath);
      rollbackExtra?.();
      if (this.plugin.settings.folderNames?.[kind] === name) {
        const next = { ...this.plugin.settings.folderNames };
        if (hadEntry && previousValue !== undefined && this.choices.get(this.join(group, previousValue)) !== false) {
          next[kind] = previousValue;
        } else {
          delete next[kind];
        }
        this.plugin.settings.folderNames = Object.keys(next).length > 0 ? next : undefined;
        // What was read from the folder that could not be saved must not be written to this one.
        if (next[kind]) this.announce(kind, this.join(group, next[kind]));
      }
      throw error;
    }
    this.listedConflicts.delete(singularPath);
    if (kind === 'log') {
      try {
        await selectedLog(this, chosenPath, this.plugin.app, conflict);
      } catch (error) {
        discardMoves(this);
        console.warn('[PathService] Could not verify observed renames', error);
      }
    }
    this.announce(kind, chosenPath);
    return chosenPath;
  }

  private announce(kind: FolderKind, chosenPath: string): void {
    for (const listener of this.chosenListeners) {
      try {
        listener(kind, chosenPath);
      } catch (error) {
        console.warn('[PathService] Folder choice listener failed', error);
      }
    }
  }

  /**
   * Resolves the folder for `kind`, asking the user to choose when both
   * spellings hold files and neither is saved yet. Returns null when the
   * folder is still undecided and we cannot ask, or the user cancels.
   */
  async resolveGroupFolderPath(
    kind: FolderKind,
    beforeSave?: (chosenPath: string) => (() => void) | void,
  ): Promise<string | null> {
    const { group, singular, plural, singularPath, pluralPath, remembered } = this.inspectGroupFolder(kind);
    if (this.disposed) return null;
    if (this.leaving) {
      // A cancelled close may never emit pageshow. Keep using an established
      // folder without resuming discovery, prompting or saving folder names.
      return this.establishedPath(kind);
    }
    if (this.plugin.app?.workspace?.layoutReady === false) {
      if (remembered === singular || remembered === plural) {
        return this.join(group, remembered);
      }
      return null;
    }

    const decided = this.peekGroupFolderPath(kind);
    if (decided !== null) return decided;
    if (!this.hasConflictingFolders(kind)) {
      const verified = await this.verifyGroupFolderPath(kind);
      if (verified !== null || !this.hasConflictingFolders(kind)) return verified;
    }
    if (!this.canVerify() || !this.plugin.app || this.groupPath() !== group) return null;

    const existing = this.pendingChoices.get(kind);
    if (existing) return existing;

    const prompt = (async (): Promise<string | null> => {
      try {
        const chosen = await showChooseFolderModal(this.plugin.app, {
          kind,
          singular,
          plural,
          singularPath,
          pluralPath,
        });
        if (!chosen) return null;
        return await this.chooseFolderName(kind, chosen, beforeSave);
      } finally {
        this.pendingChoices.delete(kind);
      }
    })();

    this.pendingChoices.set(kind, prompt);
    return prompt;
  }

  /** Like resolveGroupFolderPath, throwing AmbiguousFolderError when left unchosen. */
  async requireGroupFolderPath(kind: FolderKind): Promise<string> {
    const resolved = await this.resolveGroupFolderPath(kind);
    if (resolved !== null) return resolved;
    const { singularPath, pluralPath } = this.inspectGroupFolder(kind);
    throw new AmbiguousFolderError(kind, [singularPath, pluralPath]);
  }

  private hasUnsavedFolderNames(): boolean {
    return !sameFolderNames(this.plugin.settings.folderNames, this.savedFolderNames);
  }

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
    const next = { ...settings.folderNames, [kind]: name };
    // Follow automatic discoveries only. A manual choice replaces the object.
    if (this.startupCheck && this.startupCheck.names === settings.folderNames) this.startupCheck.names = next;
    settings.folderNames = next;
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (
      this.disposed ||
      this.leaving ||
      this.flushTimer !== null ||
      this.isCurrentSnapshotInFlight() ||
      typeof window === 'undefined'
    ) {
      return;
    }
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      // Startup will flush any later discoveries after the earlier write settles.
      if (this.startupCheck && this.inFlightSaves.size) {
        this.startupCheck.deferred = this.startupCheck.names;
        return;
      }
      void this.flushRememberedFolderNames(true);
    }, 1000);
  }

  private disposed = false;
  private leaving = false;
  private departure = 0;

  /**
   * Stops a pending save (plugin unload). The names stay in the settings
   * object. A flush that comes later — the layout-ready folder check still
   * running — writes nothing: the plugin is gone, and its write could cut
   * across the next instance's.
   */
  dispose(): void {
    this.disposed = true;
    discardMoves(this);
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.chosenListeners.clear();
    this.verifiedListeners.clear();
    this.resumeListeners.clear();
  }

  /** Only startup joins a timer save. A flush inside saveSettings must never wait on itself. */
  beginStartupFolderCheck(): () => Promise<boolean> {
    const settings = this.plugin.settings;
    const group = this.groupPath();
    const project = this.getChosenProjectFolderPath();
    const check: StartupCheck = { names: settings.folderNames };
    this.startupCheck = check;
    const previousFailure = this.lastFailedSave;
    const active = () => this.startupCheck === check && this.plugin.settings === settings &&
      this.groupPath() === group && this.getChosenProjectFolderPath() === project &&
      this.canVerify() && this.canSaveSettingsNow();
    return async () => {
      try {
        const earlyFailure = check.failedTimer && check.failedTimer === this.lastFailedSave &&
          sameFolderNames(check.names, check.failedTimer);
        // Join the current saves and one overlapping batch. Never chase a
        // continuous stream of settings changes or start a second flush.
        let joins = 0;
        let flushed = false;
        while (active() && check.names === settings.folderNames && this.lastFailedSave === previousFailure) {
          if (this.inFlightSaves.size) {
            if (joins++ >= 2) return false;
            for (const snapshot of this.inFlightSaves.keys()) {
              if (FOLDER_KINDS.some(kind => snapshot[kind] !== undefined && snapshot[kind] !== check.names?.[kind])) {
                return false;
              }
            }
            await Promise.all(this.inFlightSaves.values());
          } else {
            if (!this.hasUnsavedFolderNames()) return true;
            if (flushed) return false;
            flushed = true;
            await this.flushRememberedFolderNames();
          }
        }
        // A failed choice rolls back to an equivalent object. Only recover
        // the automatic names, using live settings, and still hold discovery.
        const deferred = check.deferred && check.deferred === check.names;
        if (!flushed && active() && this.lastFailedSave !== previousFailure && !this.inFlightSaves.size &&
            (earlyFailure || deferred) && sameFolderNames(check.names, settings.folderNames)) {
          await this.flushRememberedFolderNames();
        }
        return false;
      } finally {
        if (this.startupCheck === check) this.startupCheck = undefined;
      }
    };
  }

  /** Saves the names decided since the last call, if any and if it is safe to write now. */
  async flushRememberedFolderNames(fromTimer = false): Promise<void> {
    if (this.disposed || this.leaving || !this.hasUnsavedFolderNames() || !this.plugin.saveSettings) return;
    if (this.isCurrentSnapshotInFlight() || !this.canSaveSettingsNow()) return;
    const startup = fromTimer ? this.startupCheck : undefined;
    const finish = this.noteFolderNamesSaving(this.plugin.settings.folderNames);
    try {
      await this.plugin.saveSettings();
      finish(true);
    } catch (error) {
      finish(false);
      if (startup) startup.failedTimer = this.lastFailedSave;
      console.warn('[PathService] Failed to remember the folder names', error);
    }
  }

  getTaskFolderPath(): string {
    return this.getGroupFolderPath('task');
  }

  /** The folder chosen in the settings, or <base>/TaskChute/Projects (Project in older vaults); null while held. */
  getProjectFolderPath(): string | null {
    return this.getChosenProjectFolderPath() ?? this.peekGroupFolderPath('project');
  }

  /** Only the folder the person chose; null while they haven't. */
  getChosenProjectFolderPath(): string | null {
    const raw = this.plugin.settings.projectsFolder;
    if (!raw) return null;
    return normalizePath(raw);
  }

  notifyProjectFolderSaved(value: string | null): void {
    if (!value || value !== this.plugin.settings.projectsFolder) return;
    this.announce('project', normalizePath(value));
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
    if (!path || !path.trim()) {
      throw new Error('Folder path is empty');
    }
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
