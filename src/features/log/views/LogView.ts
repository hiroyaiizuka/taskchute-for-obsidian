import { App, Notice, TFile, WorkspaceLeaf, normalizePath } from 'obsidian'

import { getCurrentLocale, t, type ScopedKey, type Variables } from '@/i18n'

import type { DayComment, DayState, HeatmapDayDetail, HeatmapDayStats, HeatmapYearData, TaskChuteSettings } from '@/types'
import { visibleComments } from '@/services/dayState/comments'
import { formatCommentTime } from '@/features/comments/ui/commentDom'
import { HeatmapService } from '../services/HeatmapService'
import { LOG_HEATMAP_FOLDER, LOG_HEATMAP_LEGACY_FOLDER } from '../constants'
import { BackupRestoreService } from '../services/BackupRestoreService'
import { BackupRestoreModal } from '../modals/BackupRestoreModal'

interface LogPathManager {
  getLogDataPath(): string;
  getLogYearPath(year: number | string): string;
  ensureYearFolder(year: number | string): Promise<string>;
  ensureFolderExists(path: string): Promise<void>;
  getReviewDataPath(): string;
}

interface LogPlugin {
  app: App;
  pathManager: LogPathManager;
   settings?: TaskChuteSettings;
  /** Where a day's comments are kept; without it the log shows none (LEV-412). */
  dayStateService?: {
    loadDay(date: Date): Promise<DayState>;
    getDateFromKey(dateKey: string): Date;
  };
}

interface TaskChuteViewLike {
  currentDate?: Date;
  containerEl?: HTMLElement;
  loadTasks(): Promise<void>;
  reloadTasksAndRestore?(): Promise<void>;
  updateDateLabel?(element: Element): void;
}

type TooltipPosition = {
  left: number
  top: number
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_KEY_MAP = {
  sunday: 'Sun',
  monday: 'Mon',
  tuesday: 'Tue',
  wednesday: 'Wed',
  thursday: 'Thu',
  friday: 'Fri',
  saturday: 'Sat',
} as const;
const MAX_WEEKS = 53;
const DAYS_PER_WEEK = 7;
const HEATMAP_BATCH_SIZE = 50;

type DayDetailRenderState =
  | { status: 'placeholder' }
  | { status: 'loading'; dateKey: string }
  | { status: 'future'; dateKey: string }
  | { status: 'error'; dateKey: string }
  | { status: 'success'; detail: HeatmapDayDetail };

export class LogView {
  private readonly plugin: LogPlugin
  private readonly container: HTMLElement
  private readonly heatmapService: HeatmapService
  private readonly dataCache = new Map<number, HeatmapYearData>()

  private currentYear: number
  private heatmapData: HeatmapYearData | null = null
  private currentTooltip: HTMLElement | null = null
  private dayDetailCache = new Map<string, HeatmapDayDetail>()
  /** Each day's comments, read with its detail (LEV-412). */
  private dayCommentsCache = new Map<string, DayComment[]>()
  private dayDetailContainer: HTMLElement | null = null
  private selectedDateKey: string | null = null
  private readonly onRequestClose?: () => void

  /**
   * `onRequestClose` lets the view dismiss whatever is hosting it — navigating
   * to a date or opening the restore dialog both close the log first. The view
   * used to reach out and delete the overlay element itself, which only worked
   * while that overlay was a plain div.
   */
  constructor(plugin: LogPlugin, container: HTMLElement, onRequestClose?: () => void) {
    this.plugin = plugin
    this.container = container
    this.onRequestClose = onRequestClose
    this.currentYear = new Date().getFullYear()
    this.heatmapService = new HeatmapService({
      app: plugin.app,
      pathManager: plugin.pathManager,
      settings: plugin.settings,
    })
  }

  private tv(
    key: ScopedKey<"logView">,
    fallback: string,
    vars?: Variables,
  ): string {
    return t(`logView.${key}`, fallback, vars)
  }

  private getWeekdayLabel(index: number): string {
    const keys: Array<keyof typeof WEEKDAY_KEY_MAP> = [
      'sunday',
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
      'saturday',
    ];
    const key = keys[index] ?? 'sunday';
    return this.tv(`weekdays.${key}`, WEEKDAY_KEY_MAP[key]);
  }

  private getWeekdayLabels(): string[] {
    return Array.from({ length: 7 }, (_, idx) => this.getWeekdayLabel(idx));
  }

  async render(): Promise<void> {
    this.container.empty()
    this.createHeader()

    this.dayDetailCache.clear()
    this.selectedDateKey = null
    this.dayDetailContainer = null

    const loading = this.container.createDiv( {
      cls: 'heatmap-loading',
      text: this.tv('header.loading', 'Loading data...'),
    })

    try {
      if (this.currentYear === new Date().getFullYear()) {
        this.dataCache.delete(this.currentYear)
        await this.removeCachedYearFile(this.currentYear)
      }

      this.heatmapData = await this.loadYearlyData(this.currentYear)
      loading.remove()
      this.renderHeatmap()
    } catch (error) {
      console.error('Failed to render heatmap', error)
      loading.remove()
      new Notice(
        this.tv('notices.loadFailure', "Failed to load data for {year}", {
          year: this.currentYear,
        }),
      )
      this.renderEmptyHeatmap(this.currentYear)
    }
  }

  private createHeader(): void {
    const header = this.container.createDiv( { cls: 'taskchute-log-header' })
    header.createEl('h2', {
      text: this.tv('header.title', 'Task execution log'),
      cls: 'log-title',
    });

    const controls = header.createDiv( { cls: 'log-controls' })
    const yearSelector = controls.createEl('select', { cls: 'year-selector' })
    const currentYear = new Date().getFullYear()

    for (let year = currentYear + 1; year >= 2020; year -= 1) {
      const option = yearSelector.createEl('option', {
        value: String(year),
        text: this.tv('labels.yearOption', "{year}", { year }),
      })
      if (year === this.currentYear) {
        option.selected = true
      }
    }

    const restoreButton = controls.createEl('button', {
      cls: 'restore-button',
      text: this.tv('header.restoreButton', '🔄 Restore data'),
      attr: {
        title: this.tv('header.restoreTooltip', 'Restore log data from backup'),
      },
    })

    restoreButton.addEventListener('click', () => {
      void this.openRestoreModal()
    })

    yearSelector.addEventListener('change', (event) => {
      void (async () => {
        const target = event.currentTarget as HTMLSelectElement
        this.currentYear = Number.parseInt(target.value, 10)
        await this.reloadCurrentYear(
          this.tv('header.loading', 'Loading data...'),
          false,
        )
      })()
    })
  }

  private async removeCachedYearFile(year: number): Promise<void> {
    try {
      const logBase = this.plugin.pathManager.getLogDataPath()
      const visiblePath = normalizePath(`${logBase}/${LOG_HEATMAP_FOLDER}/${year}/yearly-heatmap.json`)
      const hiddenPath = normalizePath(`${logBase}/${LOG_HEATMAP_LEGACY_FOLDER}/${year}/yearly-heatmap.json`)
      const legacyPath = normalizePath(`${this.plugin.pathManager.getLogYearPath(year)}/yearly-heatmap.json`)
      for (const targetPath of [visiblePath, hiddenPath, legacyPath]) {
        const file = this.plugin.app.vault.getAbstractFileByPath(targetPath)
        if (file instanceof TFile) {
          await this.plugin.app.fileManager.trashFile(file)
        }
      }
    } catch (error) {
      console.warn('Failed to delete cached heatmap file', error)
    }
  }

  private async reloadCurrentYear(loadingText: string, showSuccessNotice: boolean): Promise<void> {
    const existing = this.container.querySelector('.heatmap-container')
    existing?.remove()

    this.dayDetailCache.clear()
    this.selectedDateKey = null
    this.dayDetailContainer = null

    const loading = this.container.createDiv( {
      cls: 'heatmap-loading',
      text: loadingText,
    })
    const year = this.currentYear
    try {
      const data = await this.loadYearlyData(year)
      loading.remove()
      if (year !== this.currentYear) return
      this.heatmapData = data
      this.renderHeatmap()
      if (showSuccessNotice) {
        new Notice(
          this.tv('notices.reloadSuccess', "Updated data for {year}", {
            year: this.currentYear,
          }),
        )
      }
    } catch (error) {
      console.error('Failed to reload heatmap', error)
      loading.remove()
      if (year !== this.currentYear) return
      new Notice(
        this.tv('notices.reloadFailure', "Failed to load data for {year}", {
          year: this.currentYear,
        }),
      )
      this.renderEmptyHeatmap(this.currentYear)
    }
  }

  private async loadYearlyData(year: number): Promise<HeatmapYearData> {
    const cached = this.dataCache.get(year);
    if (cached) return cached;

    const data = await this.heatmapService.loadYearlyData(year);
    this.dataCache.set(year, data);
    return data;
  }

  private renderHeatmap(): void {
    if (!this.heatmapData) return;

    const existing = this.container.querySelector('.heatmap-container');
    if (existing) existing.remove();

    const heatmapContainer = this.container.createDiv( { cls: 'heatmap-container' });
    const layout = heatmapContainer.createDiv( {
      cls: 'heatmap-modal-body',
    });

    const gridSection = layout.createDiv( { cls: 'heatmap-grid-section' });
    const grid = this.createHeatmapGrid(this.heatmapData.year);
    if (grid.querySelectorAll('.heatmap-cell').length > MAX_WEEKS * DAYS_PER_WEEK) {
      heatmapContainer.style.setProperty('--heatmap-total-weeks', String(MAX_WEEKS + 1));
    }
    gridSection.appendChild(grid);

    // Legend outside of scroll area, centered
    const legend = layout.createDiv( { cls: 'heatmap-legend' });
    legend.createSpan( { cls: 'legend-label', text: this.tv('labels.heatmapLegendLess', 'Less') });
    const legendScale = legend.createDiv( { cls: 'legend-scale' });
    for (let level = 0; level <= 4; level++) {
      legendScale.createDiv( { cls: 'legend-cell', attr: { 'data-level': String(level) } });
    }
    legend.createSpan( { cls: 'legend-label', text: this.tv('labels.heatmapLegendMore', 'More') });

    this.dayDetailContainer = layout.createDiv( {
      cls: 'heatmap-detail-section',
    });

    if (this.selectedDateKey) {
      this.renderDayDetail({ status: 'loading', dateKey: this.selectedDateKey });
    } else {
      this.renderDayDetail({ status: 'placeholder' });
    }

    this.applyDataToGrid(this.heatmapData);
    window.requestAnimationFrame(() => {
      void this.initializeDefaultSelection();
    });
  }

  private renderEmptyHeatmap(year: number): void {
    const existing = this.container.querySelector('.heatmap-container');
    if (existing) existing.remove();

    const heatmapContainer = this.container.createDiv( { cls: 'heatmap-container' });
    const layout = heatmapContainer.createDiv( {
      cls: 'heatmap-modal-body',
    });

    const gridSection = layout.createDiv( { cls: 'heatmap-grid-section' });
    gridSection.createDiv( {
      cls: 'heatmap-error',
      text: this.tv('notices.yearUnavailable', "No data available for {year}", {
        year,
      }),
    });
    const grid = this.createHeatmapGrid(year);
    gridSection.appendChild(grid);

    grid.querySelectorAll<HTMLElement>('.heatmap-cell').forEach((cell) => {
      delete cell.dataset.level;
      cell.dataset.tooltip = this.tv('labels.tooltipNoData', 'No data');
    });

    // Legend outside of scroll area, centered
    const legend = layout.createDiv( { cls: 'heatmap-legend' });
    legend.createSpan( { cls: 'legend-label', text: this.tv('labels.heatmapLegendLess', 'Less') });
    const legendScale = legend.createDiv( { cls: 'legend-scale' });
    for (let level = 0; level <= 4; level++) {
      legendScale.createDiv( { cls: 'legend-cell', attr: { 'data-level': String(level) } });
    }
    legend.createSpan( { cls: 'legend-label', text: this.tv('labels.heatmapLegendMore', 'More') });

    this.dayDetailContainer = layout.createDiv( {
      cls: 'heatmap-detail-section',
    });
    this.renderDayDetail({ status: 'placeholder' });
  }

  private createHeatmapGrid(year: number): HTMLElement {
    const container = createDiv();
    container.className = 'heatmap-grid-container';

    const monthLabels = container.createDiv( { cls: 'heatmap-months' });
    const weekdayWrapper = container.createDiv( { cls: 'heatmap-weekdays-container' });
    const weekdayColumn = weekdayWrapper.createDiv( { cls: 'heatmap-weekdays' });

    const weekdayLabels = this.getWeekdayLabels();
    weekdayLabels.forEach((labelText, index) => {
      const label = weekdayColumn.createSpan( { cls: 'weekday-label' });
      if (index % 2 !== 0) {
        label.textContent = labelText;
      }
    });

    const grid = weekdayWrapper.createDiv( { cls: 'heatmap-grid' });

    const firstDay = new Date(year, 0, 1);
    const firstSunday = new Date(firstDay);
    firstSunday.setDate(firstSunday.getDate() - firstDay.getDay());

    let currentDate = new Date(firstSunday);
    let weekIndex = 0;
    let lastMonthIndex = -1;

    for (let index = 0; index < MAX_WEEKS * DAYS_PER_WEEK || index % DAYS_PER_WEEK !== 0 || currentDate.getFullYear() === year; index++) {
      const dateString = this.formatDate(currentDate);
      const inYear = currentDate.getFullYear() === year;

      const cell = grid.createDiv( {
        cls: inYear ? 'heatmap-cell' : 'heatmap-cell empty',
        attr: { 'data-date': dateString },
      });

      if (inYear) {
        cell.setAttr('role', 'button');
        cell.setAttr('tabindex', '0');
        cell.setAttr(
          'aria-label',
          this.tv(
            'labels.openTaskListAria',
            "Open task list for {date}",
            { date: this.getAccessibleLabel(dateString) },
          ),
        );
        cell.dataset.selected = 'false';
        this.addCellEventListeners(cell, dateString);
        const monthIndex = currentDate.getMonth();
        if (monthIndex !== lastMonthIndex) {
          const monthLabel = monthLabels.createSpan( {
            cls: 'month-label',
            text: MONTH_LABELS[monthIndex],
          });
          monthLabel.style.setProperty('--heatmap-month-index', String(weekIndex));
          lastMonthIndex = monthIndex;
        }
      }

      currentDate = new Date(
        currentDate.getFullYear(),
        currentDate.getMonth(),
        currentDate.getDate() + 1,
      );
      if ((index + 1) % DAYS_PER_WEEK === 0) {
        weekIndex += 1;
      }
    }

    return container;
  }

  private applyDataToGrid(data: HeatmapYearData): void {
    if (!data.days) return;

    const entries = Object.entries(data.days);
    let index = 0;

    const processBatch = () => {
      const limit = Math.min(index + HEATMAP_BATCH_SIZE, entries.length);
      for (; index < limit; index++) {
        const [dateKey, stats] = entries[index];
        const cell = this.container.querySelector<HTMLElement>(`[data-date="${dateKey}"]`);
        if (!cell) continue;
        if (this.isFutureDate(dateKey)) {
          delete cell.dataset.level;
          delete cell.dataset.tooltip;
          continue;
        }
        const level = this.calculateLevel(stats);
        if (level === null) {
          delete cell.dataset.level;
        } else {
          cell.dataset.level = String(level);
        }
        cell.dataset.tooltip = this.createTooltipText(dateKey, stats);
      }
      if (index < entries.length) {
        window.requestAnimationFrame(processBatch);
      }
    };

    window.requestAnimationFrame(processBatch);
  }

  private async initializeDefaultSelection(): Promise<void> {
    if (!this.heatmapData) return;

    const currentYearPrefix = `${this.currentYear}-`;
    if (this.selectedDateKey && this.selectedDateKey.startsWith(currentYearPrefix)) {
      const existingCell = this.container.querySelector<HTMLElement>(
        `.heatmap-cell[data-date="${this.selectedDateKey}"]`,
      );
      if (existingCell && !existingCell.classList.contains('empty')) {
        await this.selectDate(this.selectedDateKey, { focusCell: false });
        return;
      }
    }

    const today = new Date();
    if (today.getFullYear() === this.currentYear) {
      const todayKey = this.formatDate(today);
      const todayCell = this.container.querySelector<HTMLElement>(
        `.heatmap-cell[data-date="${todayKey}"]`,
      );
      if (todayCell && !todayCell.classList.contains('empty')) {
        await this.selectDate(todayKey, { focusCell: false });
        return;
      }
    }

    this.selectedDateKey = null;
    this.renderDayDetail({ status: 'placeholder' });
  }

  private async selectDate(
    dateKey: string,
    options: { focusCell?: boolean } = {},
  ): Promise<void> {
    const cell = this.container.querySelector<HTMLElement>(
      `.heatmap-cell[data-date="${dateKey}"]`,
    );
    if (!cell || cell.classList.contains('empty')) {
      this.renderDayDetail({ status: 'placeholder' });
      return;
    }

    const previous = this.container.querySelector<HTMLElement>(
      '.heatmap-cell[data-selected="true"]',
    );
    if (previous && previous !== cell) {
      previous.dataset.selected = 'false';
    }
    cell.dataset.selected = 'true';
    if (options.focusCell) {
      cell.focus({ preventScroll: false });
    }

    this.selectedDateKey = dateKey;
    this.hideTooltip();

    if (this.isFutureDate(dateKey)) {
      this.renderDayDetail({ status: 'future', dateKey });
      return;
    }

    const cached = this.dayDetailCache.get(dateKey);
    if (cached) {
      this.renderDayDetail({ status: 'success', detail: cached });
      return;
    }

    this.renderDayDetail({ status: 'loading', dateKey });

    try {
      const [detail, comments] = await Promise.all([
        this.heatmapService.loadDayDetail(dateKey),
        this.loadDayComments(dateKey),
      ]);
      this.dayCommentsCache.set(dateKey, comments);
      if (this.selectedDateKey !== dateKey) {
        return;
      }
      if (!detail) {
        this.renderDayDetail({ status: 'error', dateKey });
        return;
      }
      this.dayDetailCache.set(dateKey, detail);
      this.renderDayDetail({ status: 'success', detail });
    } catch (error) {
      console.error('Failed to load day detail', error);
      if (this.selectedDateKey === dateKey) {
        this.renderDayDetail({ status: 'error', dateKey });
      }
    }
  }

  /**
   * The day's comments, deleted ones left out. A day that cannot be read
   * shows its log without them rather than failing.
   */
  private async loadDayComments(dateKey: string): Promise<DayComment[]> {
    const service = this.plugin.dayStateService;
    if (!service) return [];
    try {
      const state = await service.loadDay(service.getDateFromKey(dateKey));
      return (state.comments ?? []).filter((comment) => comment.deletedAt === undefined);
    } catch (error) {
      console.warn('[TaskChute] Failed to load comments for the log', error);
      return [];
    }
  }

  /**
   * Oldest first, read-only. In a task's row the execution-time column already
   * says when, so the time is left out there; the day's comments keep it.
   */
  private renderCommentList(parent: HTMLElement, comments: DayComment[], cls: string, withTime: boolean): void {
    const list = parent.createEl('ul', { cls: `heatmap-detail-comment-list ${cls}` });
    for (const comment of [...comments].reverse()) {
      const item = list.createEl('li');
      if (withTime) item.createEl('time', { text: formatCommentTime(comment.at) });
      item.createSpan({ cls: 'heatmap-detail-comment-text', text: comment.text });
    }
  }

  /**
   * The day's own comments, for someone who has them turned on (LEV-412):
   * the log is where the day is read back.
   */
  private renderDayComments(dateKey: string): void {
    if (!this.dayDetailContainer || this.plugin.settings?.dayCommentsEnabled !== true) return;
    const comments = visibleComments(this.dayCommentsCache.get(dateKey));
    if (comments.length === 0) return;
    const section = this.dayDetailContainer.createDiv({ cls: 'heatmap-detail-day-comments' });
    const heading = section.createEl('h4', { cls: 'heatmap-detail-day-comments__title' });
    heading.createSpan({ text: this.tv('labels.dayComments', "Today's comments") });
    heading.createSpan({
      cls: 'heatmap-detail-day-comments__count',
      text: this.tv('labels.commentCount', '{count} comments', { count: comments.length }),
    });
    this.renderCommentList(section, comments, 'is-day', true);
  }

  private renderDayDetail(state: DayDetailRenderState): void {
    if (!this.dayDetailContainer) {
      return;
    }
    this.dayDetailContainer.empty();

    switch (state.status) {
      case 'placeholder':
        this.dayDetailContainer.createDiv( {
          cls: 'heatmap-detail-placeholder',
          text: this.tv('labels.selectDate', 'Select a date'),
        });
        break;
      case 'loading':
        this.dayDetailContainer.createDiv( {
          cls: 'heatmap-detail-loading',
          text: this.tv('labels.loadingDate', "Loading data for {date}...", {
            date: state.dateKey,
          }),
        });
        break;
      case 'future':
        this.dayDetailContainer.createDiv( {
          cls: 'heatmap-detail-placeholder',
          text: this.tv('labels.futureDate', 'This is a future date. No records yet.'),
        });
        break;
      case 'error':
        this.dayDetailContainer.createDiv( {
          cls: 'heatmap-detail-error',
          text: this.tv('notices.loadFailedGeneric', 'Failed to load data.'),
        });
        break;
      case 'success':
        this.renderDayDetailContent(state.detail);
        break;
      default:
        this.dayDetailContainer.createDiv( {
          cls: 'heatmap-detail-placeholder',
          text: this.tv('labels.selectDatePrompt', 'Select a date'),
        });
    }
  }

  private renderDayDetailContent(detail: HeatmapDayDetail): void {
    if (!this.dayDetailContainer) return;

    const header = this.dayDetailContainer.createDiv( {
      cls: 'heatmap-detail-header',
    });

    const heading = header.createDiv( { cls: 'heatmap-detail-heading' });
    heading.createEl('h3', {
      cls: 'heatmap-detail-date',
      text: this.formatHeaderDate(detail.date),
    });

    const openButton = heading.createEl('button', {
      cls: 'heatmap-detail-open-button',
      text: this.tv('labels.openTaskList', 'Open ↗'),
      attr: {
        'aria-label': this.tv(
          'labels.openTaskListAria',
          "Open task list for {date}",
          { date: this.getAccessibleLabel(detail.date) },
        ),
      },
    });
    openButton.addEventListener('click', () => {
      void this.navigateToDate(detail.date);
    });

    const summary = this.dayDetailContainer.createDiv( {
      cls: 'heatmap-detail-summary',
    });

    this.createSummaryItem(
      summary,
      this.tv('labels.totalTasks', 'Total tasks'),
      String(detail.summary.totalTasks),
    );
    this.createSummaryItem(
      summary,
      this.tv('labels.completedTasks', 'Completed'),
      String(detail.summary.completedTasks),
    );
    if (detail.executions.length === 0) {
      this.dayDetailContainer.createDiv( {
        cls: 'heatmap-detail-empty',
        text: this.tv('labels.noEntries', 'No execution logs recorded for this day.'),
      });
      this.renderDayComments(detail.date);
      return;
    }
    const dayComments = this.dayCommentsCache.get(detail.date);

    const table = this.dayDetailContainer.createEl('table', {
      cls: 'heatmap-detail-table',
    });
    const thead = table.createEl('thead');
    const headerRow = thead.createEl('tr');
    const columns: Array<{ label: string; cls?: string }> = [
      {
        label: this.tv('labels.tableHeaders.taskNameWithCount', "Task name ({count})", {
          count: detail.executions.length,
        }),
      },
      { label: this.tv('labels.tableHeaders.executionTime', 'Execution time') },
      { label: this.tv('labels.tableHeaders.focus', 'Focus'), cls: 'heatmap-col-focus' },
      { label: this.tv('labels.tableHeaders.energy', 'Energy'), cls: 'heatmap-col-energy' },
      { label: this.tv('labels.tableHeaders.comment', 'Comment') },
    ];
    columns.forEach((col) => {
      headerRow.createEl('th', { text: col.label, cls: col.cls, attr: { scope: 'col' } });
    });

    const tbody = table.createEl('tbody');
    detail.executions.forEach((entry) => {
      const row = tbody.createEl('tr');

      const nameCell = row.createEl('td', { cls: 'heatmap-detail-name' });
      const titleRow = nameCell.createDiv( {
        cls: 'heatmap-detail-title-row',
      });
      titleRow.createSpan( {
        cls: 'heatmap-detail-status',
        text: entry.isCompleted ? '✅' : '⬜️',
      });
      titleRow.createSpan( {
        cls: 'heatmap-detail-title',
        text: entry.title,
      });

      row.createEl('td', {
        cls: 'heatmap-detail-time',
        text: this.formatExecutionTime(entry.startTime, entry.stopTime),
      });

      row.createEl('td', {
        cls: 'heatmap-detail-rating heatmap-col-focus',
        text: this.formatRating(entry.focusLevel, 'focus'),
      });

      row.createEl('td', {
        cls: 'heatmap-detail-rating heatmap-col-energy',
        text: this.formatRating(entry.energyLevel, 'energy'),
      });

      const commentCell = row.createEl('td', { cls: 'heatmap-detail-comment' });
      // The comments left while it ran, under the one written when it ended (LEV-412).
      const running = entry.instanceId ? visibleComments(dayComments, entry.instanceId) : [];
      if (entry.executionComment) {
        commentCell.createDiv({ cls: 'heatmap-detail-execution-comment', text: entry.executionComment });
      }
      if (running.length > 0) {
        this.renderCommentList(commentCell, running, 'is-running', false);
      }
      if (!entry.executionComment && running.length === 0) {
        commentCell.textContent = '-';
      }
    });
    this.renderDayComments(detail.date);
  }

  private createSummaryItem(parent: HTMLElement, label: string, value: string): void {
    const item = parent.createDiv( { cls: 'heatmap-summary-item' });
    item.createSpan( { cls: 'heatmap-summary-label', text: label });
    item.createSpan( { cls: 'heatmap-summary-value', text: value });
  }

  private formatHeaderDate(dateKey: string): string {
    const date = new Date(`${dateKey}T00:00:00`);
    if (Number.isNaN(date.getTime())) {
      return dateKey;
    }
    const weekday = this.getWeekdayLabel(date.getDay());
    return `${dateKey} (${weekday})`;
  }

  private getAccessibleLabel(dateKey: string): string {
    const date = new Date(`${dateKey}T00:00:00`);
    if (Number.isNaN(date.getTime())) {
      return dateKey;
    }
    const locale = getCurrentLocale() === 'ja' ? 'ja-JP' : 'en-US';
    return date.toLocaleDateString(locale, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'long',
    });
  }

  private formatMinutesValue(totalMinutes: number): string {
    if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) {
      return this.tv('durations.zeroMinutes', '0 minutes');
    }
    const minutes = Math.round(totalMinutes);
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    if (hours > 0) {
      return this.formatHoursMinutes(hours, mins);
    }
    return this.formatMinutesOnly(mins);
  }

  private formatCompletionRate(rate: number): string {
    if (!Number.isFinite(rate) || rate <= 0) {
      return '0%';
    }
    const value = Math.round(rate * 100);
    return `${value}%`;
  }

  private formatRating(level: number | undefined, type: 'focus' | 'energy'): string {
    if (!level || level <= 0) {
      return '-';
    }
    const clamped = Math.min(5, Math.max(1, Math.round(level)));
    const icon = type === 'focus' ? '⭐️' : '⚡️';
    return icon.repeat(clamped);
  }

  private formatDuration(durationSec: number | undefined): string {
    if (!durationSec || durationSec <= 0) {
      return this.tv('durations.lessThanMinute', 'Under 1 minute');
    }
    const minutes = Math.max(1, Math.round(durationSec / 60));
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    if (hours > 0) {
      return this.formatHoursMinutes(hours, mins);
    }
    return this.formatMinutesOnly(mins);
  }

  private formatExecutionTime(start?: string, stop?: string): string {
    const startText = this.formatTimeWithoutSeconds(start);
    const stopText = this.formatTimeWithoutSeconds(stop);
    if (startText && stopText) {
      return `${startText} - ${stopText}`;
    }
    if (startText) {
      return `${startText} -`;
    }
    if (stopText) {
      return `- ${stopText}`;
    }
    return '-';
  }

  /** Convert HH:MM:SS to HH:MM */
  private formatTimeWithoutSeconds(time?: string): string | null {
    const trimmed = time?.trim();
    if (!trimmed) return null;
    // Match HH:MM:SS or HH:MM format
    const match = trimmed.match(/^(\d{1,2}:\d{2})(:\d{2})?$/);
    if (match) {
      return match[1];
    }
    return trimmed;
  }

  private calculateLevel(stats: HeatmapDayStats): 0 | 1 | 2 | 3 | 4 | null {
    if (!stats || stats.totalTasks === 0) {
      return null;
    }

    if (!stats.completedTasks || stats.completedTasks <= 0) {
      return null;
    }

    const clampedRate = Number.isFinite(stats.completionRate)
      ? Math.min(1, Math.max(0, stats.completionRate))
      : 0;

    if (clampedRate <= 0.25) {
      return 0;
    }
    if (clampedRate < 0.5) {
      return 1;
    }
    if (clampedRate < 0.75) {
      return 2;
    }
    if (clampedRate < 0.95) {
      return 3;
    }
    return 4;
  }

  private createTooltipText(dateKey: string, stats: HeatmapDayStats): string {
    const date = new Date(`${dateKey}T00:00:00`);
    const locale = getCurrentLocale() === 'ja' ? 'ja-JP' : 'en-US';
    const formatted = date.toLocaleDateString(locale, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'long',
    });

    if (!stats || stats.totalTasks === 0) {
      return this.tv('summaries.noTasks', "{formatted}\nNo tasks", {
        formatted,
      });
    }

    const rate = Math.round((stats.completionRate ?? 0) * 100);
    return this.tv(
      'summaries.stats',
      "{formatted}\nTotal tasks: {total}\nCompleted: {completed}\nDeferred: {deferred}\nCompletion rate: {rate}%",
      {
        formatted,
        total: stats.totalTasks,
        completed: stats.completedTasks ?? 0,
        deferred: stats.procrastinatedTasks ?? 0,
        rate,
      },
    );
  }

  private formatHoursMinutes(hours: number, minutes: number): string {
    if (minutes > 0) {
      return this.tv('durations.hoursAndMinutes', "{hours}h {minutes}m", {
        hours,
        minutes,
      });
    }
    return this.tv('durations.hoursOnly', "{hours}h", { hours });
  }

  private formatMinutesOnly(minutes: number): string {
    return this.tv('durations.minutesOnly', "{minutes}m", { minutes });
  }

  private addCellEventListeners(cell: HTMLElement, dateKey: string): void {
    cell.addEventListener('mouseenter', () => this.showTooltip(cell));
    cell.addEventListener('mouseleave', () => this.hideTooltip());
    cell.addEventListener('click', (event) => {
      void (async () => {
        event.stopPropagation();
        event.preventDefault();
        await this.selectDate(dateKey);
      })()
    });
    cell.addEventListener('keydown', (event) => {
      void (async () => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          await this.selectDate(dateKey, { focusCell: false });
        }
      })()
    });
  }

  private isFutureDate(dateKey: string): boolean {
    const date = new Date(`${dateKey}T00:00:00`);
    if (Number.isNaN(date.getTime())) {
      return false;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    date.setHours(0, 0, 0, 0);
    return date.getTime() > today.getTime();
  }

  private showTooltip(cell: HTMLElement): void {
    this.hideTooltip();
    const tooltipText = cell.dataset.tooltip;
    if (!tooltipText) return;

    const tooltip = createDiv();
    tooltip.classList.add('heatmap-tooltip');
    tooltip.textContent = tooltipText;

    const position = this.computeTooltipPosition(cell);
    tooltip.style.setProperty('--heatmap-tooltip-left', `${position.left}px`);
    tooltip.style.setProperty('--heatmap-tooltip-top', `${position.top}px`);

    this.container.appendChild(tooltip);
    this.currentTooltip = tooltip;
  }

  private computeTooltipPosition(cell: HTMLElement): TooltipPosition {
    const cellRect = cell.getBoundingClientRect();
    const containerRect = this.container.getBoundingClientRect();
    const left = cellRect.left - containerRect.left;
    const top = cellRect.bottom - containerRect.top + 5;
    return { left, top };
  }

  private hideTooltip(): void {
    if (!this.currentTooltip) return;
    this.currentTooltip.remove();
    this.currentTooltip = null;
  }

  private async navigateToDate(dateKey: string): Promise<void> {
    try {
      const [year, month, day] = dateKey.split('-').map((value) => Number.parseInt(value, 10))
      const workspace = this.plugin.app.workspace
      let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType('taskchute-view')[0] ?? null

      if (!leaf) {
        leaf = workspace.getRightLeaf(false)
        if (!leaf) return
        await leaf.setViewState({ type: 'taskchute-view', active: true })
        await new Promise((resolve) => window.setTimeout(resolve, 300))
        leaf = workspace.getLeavesOfType('taskchute-view')[0] ?? leaf
      }

      const view = (leaf.view as unknown) as TaskChuteViewLike | undefined
      if (!view || typeof view.loadTasks !== 'function') return

      view.currentDate = new Date(year, month - 1, day)
      if (view.updateDateLabel && view.containerEl) {
        const dateLabel = view.containerEl.querySelector('.date-nav-label')
        if (dateLabel) {
          view.updateDateLabel(dateLabel)
        }
      }

      if (typeof view.reloadTasksAndRestore === 'function') {
        await view.reloadTasksAndRestore()
      } else {
        await view.loadTasks()
      }
      workspace.setActiveLeaf(leaf)

      this.onRequestClose?.()
    } catch (error) {
      console.error('Failed to navigate to date', error);
    }
  }

  private formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private openRestoreModal(): void {
    // Close the log dialog before stacking the restore dialog on top of it.
    this.onRequestClose?.()

    // BackupRestoreService expects TaskChutePluginLike, but LogPlugin has compatible structure
    const restoreService = new BackupRestoreService(
      this.plugin as unknown as Parameters<typeof BackupRestoreService['prototype']['restoreFromBackup']> extends never
        ? never
        : ConstructorParameters<typeof BackupRestoreService>[0]
    )
    const backups = restoreService.listBackups()

    const modal = new BackupRestoreModal(
      this.plugin.app,
      backups,
      {
        onRestore: async (monthKey: string, backupPath: string) => {
          await restoreService.restoreFromBackup(monthKey, backupPath)
          new Notice(this.tv('restore.success', 'Log data restored successfully'))
        },
        getPreview: async (backupPath: string, targetDate?: string) => {
          return restoreService.getBackupPreview(backupPath, targetDate)
        },
        getLatestDateInBackup: async (backupPath: string) => {
          return restoreService.getLatestDateInBackup(backupPath)
        },
      },
      (key, fallback, vars) => this.tv(`restore.${key}`, fallback, vars)
    )
    modal.open()
  }
}

export default LogView;
