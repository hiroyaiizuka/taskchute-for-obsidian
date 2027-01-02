import { TaskChuteSettings } from '../types';

export const DEFAULT_SETTINGS: TaskChuteSettings = {
  // New storage model defaults
  locationMode: 'vaultRoot',
  specifiedFolder: undefined,
  projectsFolder: null, // unset by default
  projectTitlePrefix: 'Project - ',
  projectTemplatePath: null,
  projectBoardView: 'board',
  pinnedProjects: [],
  goalFeatureEnabled: false,
  goalsFolder: null,
  goalTitlePrefix: 'Goal - ',
  issueFeatureEnabled: false,
  issuesFolder: null,

  useOrderBasedSort: true,
  slotKeys: {},
  aiRobotButtonEnabled: false,
  recipeFeatureEnabled: false,
  showTaskCreationAdvancedSettings: false,
  estimateEnabled: false,
  reviewTemplatePath: null,
  reviewFileNamePattern: 'Review - {{date}}.md',
  backupIntervalHours: 2,
  backupRetentionDays: 1,

  // Reminder defaults
  defaultReminderMinutes: 5,

  // Collapsible time slots
  collapsibleTimeSlots: false,

  // The day's comments box (off until the user turns it on)
  dayCommentsEnabled: false,
  projectCommentsEnabled: false,

  // A task's comments (while running and after completion), under its row (off until turned on)
  rowCommentsEnabled: false,

  // AI Task defaults
  aiTaskEnabled: false,
  aiTaskLogRetentionDays: 30,
  aiTaskDefaultHost: 'claude',
  aiProjectTemplatePath: null,
  aiGoalTemplatePath: null,

  // Google Calendar export (URL scheme push-only)
  googleCalendar: {
    enabled: false,
    defaultDurationMinutes: 60,
    includeNoteContent: true,
  },
};
