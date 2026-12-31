import { isProjectInstructionsFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig';
import { Notice, TFile, TFolder, App, TAbstractFile, EventRef } from 'obsidian'
;
import { t } from '@/i18n';
import { peekTaskFolder } from '@/services/folderNames';
import type { TaskNameValidator } from '@/types';
import type { TaskChuteView } from '@/features/core/views/TaskChuteView';

export interface TaskNameAutocompleteOptions {
  view?: TaskChuteView;
  doc?: Document;
  win?: Window;
}

export type TaskNameSuggestionType = 'task' | 'project';

export interface TaskNameSuggestion {
  type: TaskNameSuggestionType;
  name: string;
  path?: string;
  targetDate?: string;
  modified?: number;
}

export interface TaskNameSelectionDetail {
  value: string;
  suggestion: TaskNameSuggestion | null;
}

interface Plugin {
  app: App;
  pathManager: {
    getTaskFolderPath(): string;
    peekGroupFolderPath?: (kind: 'task') => string | null;
    getProjectFolderPath(): string | null;
  };
}

interface AutocompleteMatch {
  suggestion: TaskNameSuggestion;
  displayText: string;
}

export class TaskNameAutocomplete {
  private plugin: Plugin;
  private inputElement: HTMLInputElement;
  private containerElement: HTMLElement;
  private taskSuggestions: TaskNameSuggestion[] = [];
  private projectSuggestions: TaskNameSuggestion[] = [];
  private visibleMatches: AutocompleteMatch[] = [];
  private selectedIndex: number = -1;
  private suggestionsElement: HTMLElement | null = null;
  private modalResizeObserver?: ResizeObserver;
  private viewportMutationObserver?: MutationObserver;
  private debounceTimer: number | null = null;
  private blurTimer: number | null = null;
  private touchReleaseTimer: number | null = null;
  private settleTimers: number[] = [];
  private positionFrameId: number | null = null;
  private isTouchingSuggestions: boolean = false;
  private isVisible: boolean = false;
  private suppressNextShow: boolean = false;
  private fileEventRefs: EventRef[] = [];
  private view?: TaskChuteView;
  private doc: Document;
  private win: Window;

  private handleInput = (event: Event) => {
    if (this.debounceTimer) {
      this.win.clearTimeout(this.debounceTimer);
    }

    if (this.suppressNextShow) {
      if (!event.isTrusted) {
        return;
      }
      this.suppressNextShow = false;
    }

    this.debounceTimer = this.win.setTimeout(() => {
      this.showSuggestions();
    }, 100);
  };

  private handleFocus = () => {
    if (this.blurTimer) {
      this.win.clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }

    if (this.suppressNextShow) {
      this.suppressNextShow = false;
      return;
    }

    this.showSuggestions();
  };

  private handleBlur = () => {
    if (this.blurTimer) {
      this.win.clearTimeout(this.blurTimer);
    }

    this.blurTimer = this.win.setTimeout(() => {
      this.blurTimer = null;

      if (this.isTouchingSuggestions) {
        return;
      }

      if (
        this.suggestionsElement &&
        this.suggestionsElement.contains(this.doc.activeElement)
      ) {
        return;
      }

      this.hideSuggestions();
    }, 200);
  };

  private handleKeydown = (e: KeyboardEvent) => {
    if (!this.isVisible) return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.selectNext();
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.selectPrevious();
        break;
      case 'Enter':
        if (this.selectedIndex >= 0) {
          e.preventDefault();
          this.applySuggestion();
        }
        break;
      case 'Escape':
        this.hideSuggestions();
        break;
      case 'Tab':
        if (this.selectedIndex >= 0) {
          e.preventDefault();
          this.applySuggestion();
        }
        break;
    }
  };

  private handleWindowResize = () => {
    if (this.doc.body?.classList.contains('is-mobile')) {
      this.positionSuggestions();
    } else {
      this.hideSuggestions();
    }
  };

  private resolveEventNode(target: EventTarget | null): Node | null {
    const NodeCtor: typeof Node | undefined =
      (this.win as Window & { Node?: typeof Node }).Node ??
      this.doc.defaultView?.Node ??
      (typeof Node !== 'undefined' ? Node : undefined);
    return NodeCtor && target instanceof NodeCtor ? target : null;
  }

  private resetTouchGuard(): void {
    if (this.touchReleaseTimer !== null) {
      this.win.clearTimeout(this.touchReleaseTimer);
      this.touchReleaseTimer = null;
    }
    this.isTouchingSuggestions = false;
  }

  private handleWindowScroll = (event: Event) => {
    if (!this.suggestionsElement) {
      return;
    }

    if (event.target === this.suggestionsElement) {
      return;
    }

    const target = this.resolveEventNode(event.target);
    if (target && this.suggestionsElement.contains(target)) {
      return;
    }

    if (event.target === this.win || target?.contains(this.inputElement)) {
      this.handleWindowResize();
      return;
    }

    this.hideSuggestions();
  };

  private handleDocumentOutsidePress = (event: Event) => {
    if (!this.isVisible) {
      return;
    }
    if (event.target === this.inputElement || event.target === this.suggestionsElement) {
      return;
    }
    const target = this.resolveEventNode(event.target);
    if (
      target &&
      (this.inputElement.contains(target) ||
        (this.suggestionsElement && this.suggestionsElement.contains(target)))
    ) {
      return;
    }
    if (this.blurTimer !== null) {
      this.win.clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
    this.resetTouchGuard();
    this.hideSuggestions();
  };

  private handleSuggestionsTouchStart = () => {
    this.isTouchingSuggestions = true;
    if (this.touchReleaseTimer !== null) {
      this.win.clearTimeout(this.touchReleaseTimer);
      this.touchReleaseTimer = null;
    }
    if (this.blurTimer !== null) {
      this.win.clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
  };

  private handleSuggestionsTouchEnd = () => {
    if (this.touchReleaseTimer !== null) {
      this.win.clearTimeout(this.touchReleaseTimer);
    }
    this.touchReleaseTimer = this.win.setTimeout(() => {
      this.touchReleaseTimer = null;
      this.isTouchingSuggestions = false;
      if (
        this.isVisible &&
        this.doc.activeElement !== this.inputElement &&
        !(this.suggestionsElement && this.suggestionsElement.contains(this.doc.activeElement))
      ) {
        this.hideSuggestions();
      }
    }, 300);
  };

  private schedulePositionSuggestions = () => {
    if (!this.suggestionsElement) {
      return;
    }
    if (typeof this.win.requestAnimationFrame === 'function') {
      if (this.positionFrameId !== null) {
        return;
      }
      this.positionFrameId = this.win.requestAnimationFrame(() => {
        this.positionFrameId = null;
        this.positionSuggestions();
      });
    } else {
      this.positionSuggestions();
    }
  };

  constructor(
    plugin: Plugin,
    inputElement: HTMLInputElement,
    containerElement: HTMLElement,
    options?: TaskNameAutocompleteOptions,
  ) {
    this.plugin = plugin;
    this.inputElement = inputElement;
    this.containerElement = containerElement;
    this.view = options?.view;
    this.doc = options?.doc ?? activeDocument;
    this.win = options?.win ?? window;
  }

  initialize(): void {
    this.loadTaskNames();
    this.loadProjectNames();
    this.setupEventListeners();
    this.setupFileEventListeners();
  }

  private loadTaskNames(): void {
    const taskFolderPath = peekTaskFolder(this.plugin.pathManager);
    if (!taskFolderPath) return;
    const taskFolder = this.plugin.app.vault.getAbstractFileByPath(taskFolderPath);

    if (!(taskFolder instanceof TFolder)) return;

    const suggestions: TaskNameSuggestion[] = [];

    const processFolder = (folder: TFolder) => {
      for (const child of folder.children) {
        if (child instanceof TFile && child.extension === 'md') {
          const cache = this.plugin.app.metadataCache.getFileCache(child);
          const targetDate =
            typeof cache?.frontmatter?.target_date === 'string'
              ? cache.frontmatter.target_date
              : undefined;
          suggestions.push({
            type: 'task',
            name: child.basename,
            path: child.path,
            targetDate,
            modified: child.stat?.mtime ?? child.stat?.ctime ?? undefined,
          });
        } else if (child instanceof TFolder) {
          processFolder(child);
        }
      }
    };

    processFolder(taskFolder);
    this.taskSuggestions = suggestions;
  }

  private loadProjectNames(): void {
    const projectFolderPath = this.plugin.pathManager.getProjectFolderPath();
    if (!projectFolderPath) { this.projectSuggestions = []; return; }
    const projectFolder = this.plugin.app.vault.getAbstractFileByPath(projectFolderPath);
    
    if (!(projectFolder instanceof TFolder)) { this.projectSuggestions = []; return; }
    
    const suggestions: TaskNameSuggestion[] = [];
    
    const processFolder = (folder: TFolder) => {
      for (const child of folder.children) {
        if (
          child instanceof TFile &&
          child.extension === 'md' &&
          !isProjectInstructionsFrontmatter(
            this.plugin.app.metadataCache.getFileCache(child)?.frontmatter,
          )
        ) {
          suggestions.push({
            type: 'project',
            name: child.basename,
            path: child.path,
            modified: child.stat?.mtime ?? child.stat?.ctime ?? undefined,
          });
        } else if (child instanceof TFolder) {
          processFolder(child);
        }
      }
    };
    
    processFolder(projectFolder);
    this.projectSuggestions = suggestions;
  }

  private setupEventListeners(): void {
    this.inputElement.addEventListener('input', this.handleInput);
    this.inputElement.addEventListener('focus', this.handleFocus);
    this.inputElement.addEventListener('blur', this.handleBlur);
    this.inputElement.addEventListener('keydown', this.handleKeydown);

    this.win.addEventListener('resize', this.handleWindowResize as EventListener);
    this.win.addEventListener('scroll', this.handleWindowScroll, true);
    this.win.visualViewport?.addEventListener('resize', this.positionSuggestions);
    this.win.visualViewport?.addEventListener('scroll', this.positionSuggestions);
    this.doc.addEventListener('mousedown', this.handleDocumentOutsidePress, true);
    this.doc.addEventListener('touchstart', this.handleDocumentOutsidePress, {
      capture: true,
      passive: true,
    });

    const modal = this.inputElement.closest('.taskchute-name-modal');
    const modalContainer = this.inputElement.closest('.modal-container');
    const ResizeObs = this.doc.defaultView?.ResizeObserver;
    if (ResizeObs && (modal || modalContainer)) {
      this.modalResizeObserver = new ResizeObs(this.positionSuggestions);
      if (modal) this.modalResizeObserver.observe(modal);
      if (modalContainer && modalContainer !== modal) {
        this.modalResizeObserver.observe(modalContainer);
      }
    }

    // Observe style/class changes on body and documentElement so Capacitor /
    // Obsidian updates to `--keyboard-height` or mobile layout classes re-clamp
    // the dropdown even when visualViewport does not emit a resize event.
    const MutationObs = this.doc.defaultView?.MutationObserver;
    if (MutationObs) {
      this.viewportMutationObserver = new MutationObs(this.schedulePositionSuggestions);
      const observeOpts: MutationObserverInit = {
        attributes: true,
        attributeFilter: ['style', 'class'],
      };
      if (this.doc.body) {
        this.viewportMutationObserver.observe(this.doc.body, observeOpts);
      }
      if (this.doc.documentElement) {
        this.viewportMutationObserver.observe(this.doc.documentElement, observeOpts);
      }
    }
  }

  private setupFileEventListeners(): void {
    // Listen for file changes
    const fileCreated = this.plugin.app.vault.on('create', (file: TAbstractFile) => {
      const taskFolderPath = peekTaskFolder(this.plugin.pathManager);
      const projectFolderPath = this.plugin.pathManager.getProjectFolderPath();
      if (taskFolderPath && file instanceof TFile && file.path.startsWith(taskFolderPath)) {
        this.loadTaskNames();
      } else if (projectFolderPath && file instanceof TFile && file.path.startsWith(projectFolderPath)) {
        this.loadProjectNames();
      }
    });

    const fileDeleted = this.plugin.app.vault.on('delete', (file: TAbstractFile) => {
      const taskFolderPath = peekTaskFolder(this.plugin.pathManager);
      const projectFolderPath = this.plugin.pathManager.getProjectFolderPath();
      if (taskFolderPath && file instanceof TFile && file.path.startsWith(taskFolderPath)) {
        this.loadTaskNames();
      } else if (projectFolderPath && file instanceof TFile && file.path.startsWith(projectFolderPath)) {
        this.loadProjectNames();
      }
    });

    const fileRenamed = this.plugin.app.vault.on('rename', (file: TAbstractFile) => {
      const taskFolderPath = peekTaskFolder(this.plugin.pathManager);
      const projectFolderPath = this.plugin.pathManager.getProjectFolderPath();
      if (
        file instanceof TFile &&
        ((taskFolderPath ? file.path.startsWith(taskFolderPath) : false) ||
          (projectFolderPath ? file.path.startsWith(projectFolderPath) : false))
      ) {
        this.loadTaskNames();
        this.loadProjectNames();
      }
    });
    
    this.fileEventRefs.push(fileCreated, fileDeleted, fileRenamed);
  }

  private showSuggestions(): void {
    const rawValue = this.inputElement.value.trim();
    const lowerValue = rawValue.toLowerCase();

    if (!lowerValue) {
      this.hideSuggestions();
      return;
    }

    const isProjectSearch = rawValue.includes('@');
    let searchTerm = lowerValue;
    let prefix = '';

    if (isProjectSearch) {
      const [beforeAt, afterAt] = rawValue.split('@');
      prefix = `${beforeAt}@`;
      searchTerm = (afterAt || '').toLowerCase();
    }

    const source = isProjectSearch
      ? this.projectSuggestions
      : this.taskSuggestions;

    const filtered = source.filter((suggestion) =>
      suggestion.name.toLowerCase().includes(searchTerm),
    );

    filtered.sort((a, b) => {
      if (isProjectSearch) {
        return a.name.localeCompare(b.name);
      }
      const aMod = a.modified ?? 0;
      const bMod = b.modified ?? 0;
      if (aMod === bMod) {
        return a.name.localeCompare(b.name);
      }
      return bMod - aMod;
    });

    const matches: AutocompleteMatch[] = filtered.slice(0, 15).map((suggestion) => ({
      suggestion,
      displayText: `${prefix}${suggestion.name}`,
    }));

    if (matches.length === 0) {
      this.hideSuggestions();
      return;
    }

    this.visibleMatches = matches;
    this.selectedIndex = -1;

    this.resetTouchGuard();
    if (this.suggestionsElement) {
      this.suggestionsElement.remove();
    }
    this.suggestionsElement = this.doc.win.createDiv();
    this.suggestionsElement.className = 'taskchute-autocomplete-suggestions';
    this.suggestionsElement.addEventListener('touchstart', this.handleSuggestionsTouchStart, { passive: true });
    this.suggestionsElement.addEventListener('touchend', this.handleSuggestionsTouchEnd, { passive: true });
    this.suggestionsElement.addEventListener('touchcancel', this.handleSuggestionsTouchEnd, { passive: true });

    matches.forEach((match, index) => {
      const item = this.doc.win.createDiv();
      item.className = 'suggestion-item';

      const title = this.doc.win.createDiv();
      title.className = 'suggestion-title';

      const titleLabel = this.doc.win.createSpan();
      titleLabel.textContent = match.displayText;
      title.appendChild(titleLabel);

      if (match.suggestion.type === 'project') {
        const badge = this.doc.win.createSpan();
        badge.className = 'suggestion-badge';
        badge.textContent = t('taskChuteView.addTask.suggestionTemplateBadge', 'Template');
        title.appendChild(badge);
      }

      item.appendChild(title);

      item.addEventListener('mouseenter', () => {
        this.selectedIndex = index;
        this.updateSelection(
          this.suggestionsElement!.querySelectorAll('.suggestion-item'),
        );
      });

      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
      });

      item.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.applySuggestionForMatch(match);
      });

      this.suggestionsElement!.appendChild(item);
    });

    const body = this.doc.body ?? activeDocument.body;
    body.appendChild(this.suggestionsElement);
    this.positionSuggestions();
    this.isVisible = true;

    // On iOS, keyboard slide-up and modal open animations settle over ~300ms
    // and may update layout/insets without emitting a trailing resize event.
    this.clearSettleTimers();
    if (body?.classList.contains('is-mobile')) {
      for (const delay of [120, 350]) {
        const timer = this.win.setTimeout(() => {
          this.positionSuggestions();
        }, delay);
        this.settleTimers.push(timer);
      }
    }
  }

  private clearSettleTimers(): void {
    for (const timer of this.settleTimers) {
      this.win.clearTimeout(timer);
    }
    this.settleTimers = [];
  }

  private getCssPixelProperty(el: Element | null | undefined, property: string): number {
    if (!el) return 0;
    const view = this.doc.defaultView ?? this.win;
    if (typeof view.getComputedStyle !== 'function') return 0;
    const raw = view.getComputedStyle(el).getPropertyValue(property).trim();
    if (!raw) return 0;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  private getVisibleViewportBounds(): { top: number; bottom: number } {
    const viewport = this.win.visualViewport;
    const innerHeight = this.win.innerHeight || 0;
    const clientHeight = this.doc.documentElement?.clientHeight || 0;
    const fullHeight = Math.max(innerHeight, clientHeight);
    const baseHeight = innerHeight > 0 && clientHeight > 0
      ? Math.min(innerHeight, clientHeight)
      : fullHeight;

    // On iOS WKWebView, when WebKit pans UIScrollView (`window.scrollY > 0`) to
    // keep a focused input above the software keyboard, `getBoundingClientRect()`
    // is ALREADY shifted by `-scrollY`, yet WebKit ALSO reports
    // `visualViewport.offsetTop === scrollY` (with `pageTop === scrollY`).
    // Adding `offsetTop + height` double-counts `scrollY` and places the bottom
    // deep behind the keyboard. In standard W3C Visual Viewport,
    // `pageTop === scrollY + offsetTop`, so `pageTop - scrollY === offsetTop`;
    // in iOS WebKit, `pageTop === scrollY`, so `pageTop - scrollY === 0`.
    let vvTop = 0;
    if (viewport) {
      if (this.win.scrollY > 0 && typeof viewport.pageTop === 'number') {
        vvTop = Math.max(0, viewport.pageTop - this.win.scrollY);
      } else {
        vvTop = Math.max(0, viewport.offsetTop || 0);
      }
    }
    const vvBottom = viewport ? vvTop + viewport.height : baseHeight;

    // Obsidian Mobile (Capacitor KeyboardResize.None) exposes `--keyboard-height`
    // on body / :root even when `visualViewport.height` does not shrink or omits
    // the IME candidate bar. Reference `fullHeight` (not `innerHeight`, which
    // shrinks by `scrollY` on iOS WebKit) so the keyboard top matches UIKit.
    const keyboardHeight = Math.max(
      this.getCssPixelProperty(this.doc.body, '--keyboard-height'),
      this.getCssPixelProperty(this.doc.documentElement, '--keyboard-height'),
    );
    const kbBottom = keyboardHeight > 0 && fullHeight > 0
      ? Math.max(0, fullHeight - keyboardHeight)
      : Number.POSITIVE_INFINITY;

    const safeTop = Math.max(
      this.getCssPixelProperty(this.doc.body, '--safe-area-inset-top'),
      this.getCssPixelProperty(this.doc.documentElement, '--safe-area-inset-top'),
    );
    const top = Math.max(vvTop, safeTop);
    const bottom = Math.min(vvBottom, kbBottom);

    return { top, bottom: Math.max(top, bottom) };
  }

  private positionSuggestions = () => {
    const list = this.suggestionsElement;
    const lastRow = list?.lastElementChild;
    if (!list || !lastRow) return;

    const rect = this.inputElement.getBoundingClientRect();
    const isMobile = this.doc.body?.classList.contains('is-mobile') ?? false;
    const { top: visibleTop, bottom: visibleBottom } = this.getVisibleViewportBounds();
    const edgeMargin = isMobile ? 4 : 0;
    const topBound = visibleTop + edgeMargin;
    const bottomBound = Math.max(topBound, visibleBottom - edgeMargin);

    const belowStart = Math.max(topBound, rect.bottom + 2);
    const aboveEnd = Math.min(bottomBound, rect.top - 2);
    const below = Math.max(0, bottomBound - belowStart);
    const above = Math.max(0, aboveEnd - topBound);

    list.style.width = `${rect.width}px`;
    const rowHeight = lastRow.getBoundingClientRect().height;
    const borders = Math.max(0, list.offsetHeight - list.clientHeight);
    const placeAbove = below < rowHeight + borders && above > below;
    const available = Math.max(0, placeAbove ? above : below);

    list.style.setProperty('--tc-task-name-space', `${available}px`);
    list.classList.toggle('taskchute-autocomplete-suggestions--above', placeAbove);

    const targetLeft = rect.left;
    const targetY = placeAbove ? aboveEnd : belowStart;
    list.style.left = `${targetLeft}px`;
    list.style.top = `${targetY}px`;

    // Compensate for any containing-block or iOS WKWebView UIScrollView pan
    // offset between CSS `position: fixed` coordinates and `getBoundingClientRect()`.
    const placed = list.getBoundingClientRect();
    if (placed.width > 0 || placed.height > 0) {
      const driftX = placed.left - targetLeft;
      const driftY = placeAbove ? placed.bottom - targetY : placed.top - targetY;
      if (Math.abs(driftX) > 0.5) {
        list.style.left = `${targetLeft - driftX}px`;
      }
      if (Math.abs(driftY) > 0.5) {
        list.style.top = `${targetY - driftY}px`;
      }
    }
  };

  private hideSuggestions(): void {
    this.clearSettleTimers();
    if (this.positionFrameId !== null && typeof this.win.cancelAnimationFrame === 'function') {
      this.win.cancelAnimationFrame(this.positionFrameId);
      this.positionFrameId = null;
    }
    this.resetTouchGuard();
    if (this.suggestionsElement) {
      this.suggestionsElement.remove();
      this.suggestionsElement = null;
    }
    this.isVisible = false;
    this.selectedIndex = -1;
    this.visibleMatches = [];
  }

  private selectNext(): void {
    if (!this.suggestionsElement) return;

    const items = this.suggestionsElement.querySelectorAll('.suggestion-item');
    if (items.length === 0) return;

    this.selectedIndex = (this.selectedIndex + 1) % items.length;
    this.updateSelection(items, true);
  }

  private selectPrevious(): void {
    if (!this.suggestionsElement) return;

    const items = this.suggestionsElement.querySelectorAll('.suggestion-item');
    if (items.length === 0) return;

    this.selectedIndex = this.selectedIndex <= 0 ? items.length - 1 : this.selectedIndex - 1;
    this.updateSelection(items, true);
  }

  private updateSelection(items: NodeListOf<Element>, scrollSelectedIntoView = false): void {
    items.forEach((item, index) => {
      if (index === this.selectedIndex) {
        item.classList.add('suggestion-item-selected');
        if (
          scrollSelectedIntoView &&
          typeof (item as HTMLElement).scrollIntoView === 'function'
        ) {
          (item as HTMLElement).scrollIntoView({ block: 'nearest' });
        }
      } else {
        item.classList.remove('suggestion-item-selected');
      }
    });
  }

  private applySuggestion(): void {
    if (this.selectedIndex < 0) return;
    const match = this.visibleMatches[this.selectedIndex];
    if (match) {
      this.applySuggestionForMatch(match);
    }
  }

  private applySuggestionForMatch(match: AutocompleteMatch): void {
    if (this.view) {
      const validator: TaskNameValidator | null =
        typeof this.view.getTaskNameValidator === 'function'
          ? this.view.getTaskNameValidator()
          : null

      if (validator && typeof validator.validate === 'function') {
        const validation = validator.validate(match.displayText);
        if (!validation.isValid) {
          const message =
            typeof validator.getErrorMessage === 'function'
              ? validator.getErrorMessage(validation.invalidChars)
              : t(
                  'taskChuteView.validator.invalidChars',
                  'Task name contains invalid characters: {chars}',
                  { chars: validation.invalidChars?.join(', ') ?? '' },
                );
          new Notice(message);
          return;
        }
      }
    }

    const value = match.displayText
    this.inputElement.value = value
    this.suppressNextShow = true
    this.hideSuggestions()
    // Trigger input and change events to align with spec
    this.inputElement.dispatchEvent(new Event('input', { bubbles: true }))
    this.inputElement.dispatchEvent(new Event('change', { bubbles: true }))
    // Custom event to notify selection
    this.inputElement.dispatchEvent(
      new CustomEvent<TaskNameSelectionDetail>('autocomplete-selected', {
        detail: { value, suggestion: match.suggestion },
        bubbles: true,
      }),
    )
    // Keep focus on input
    this.inputElement.focus()
  }

  public isSuggestionsVisible(): boolean {
    return this.isVisible;
  }

  public hasActiveSelection(): boolean {
    return this.selectedIndex >= 0;
  }

  destroy(): void {
    if (this.debounceTimer) {
      this.win.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.blurTimer) {
      this.win.clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }

    this.inputElement.removeEventListener('input', this.handleInput);
    this.inputElement.removeEventListener('focus', this.handleFocus);
    this.inputElement.removeEventListener('blur', this.handleBlur);
    this.inputElement.removeEventListener('keydown', this.handleKeydown);
    this.win.removeEventListener('resize', this.handleWindowResize as EventListener);
    this.win.removeEventListener('scroll', this.handleWindowScroll, true);
    this.win.visualViewport?.removeEventListener('resize', this.positionSuggestions);
    this.win.visualViewport?.removeEventListener('scroll', this.positionSuggestions);
    this.doc.removeEventListener('mousedown', this.handleDocumentOutsidePress, true);
    this.doc.removeEventListener('touchstart', this.handleDocumentOutsidePress, true);
    this.modalResizeObserver?.disconnect();
    this.viewportMutationObserver?.disconnect();

    this.fileEventRefs.forEach((ref) => {
      this.plugin.app.vault.offref(ref);
    });

    this.hideSuggestions();
  }
}
