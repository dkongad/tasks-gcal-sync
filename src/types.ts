export type CompletedTaskBehavior = 'mark' | 'delete';
export type AutoSyncMode = 'manual' | 'interval' | 'daily';

/** Plugin configuration persisted in `data.json`. */
export interface TasksGcalSyncSettings {
	/** Deployed Google Apps Script Web App URL (ends with `/exec`). */
	webAppUrl: string;
	/** Secret token matching `SYNC_TOKEN` in Apps Script Properties. */
	secretToken: string;
	/** Target Google Calendar name, or `"primary"` for the default calendar. */
	calendarName: string;
	/** Comma-separated vault folder paths to include; empty scans the entire vault. */
	folderFilter: string;
	/** Comma-separated tags (e.g. `#gcal`); empty syncs all dated tasks. */
	tagFilter: string;
	/** How completed tasks are handled on Google Calendar. */
	completedBehavior: CompletedTaskBehavior;
	/** Whether to delete calendar events when the matching task is removed from Obsidian. */
	deleteRemovedTasks: boolean;
	/** Default duration in minutes for timed tasks without an explicit end time. */
	defaultDurationMinutes: number;
	/** Automatic sync mode: manual, fixed interval, or specific daily times. */
	autoSyncMode: AutoSyncMode;
	/** Auto-sync interval in minutes when `autoSyncMode` is `'interval'`. */
	autoSyncIntervalMinutes: number;
	/** Comma-separated 24-hour local times (e.g. `09:00, 14:00, 20:00`) when `autoSyncMode` is `'daily'`. */
	dailySyncTimes: string;
	/** Whether to run a background sync shortly after Obsidian starts. */
	syncOnStartup: boolean;
	/** Whether to display a sync button in the left ribbon. */
	showRibbonIcon: boolean;
}

/** A task extracted from a Markdown file in the vault. */
export interface ParsedTask {
	id: string;
	title: string;
	completed: boolean;
	allDay: boolean;
	startDate: string;
	endDate?: string;
	description: string;
	filePath: string;
	lineNumber: number;
	tags: string[];
}

/** Task item sent in the JSON payload to `apps-script/Code.gs`. */
export interface SyncTaskPayload {
	id: string;
	title: string;
	completed: boolean;
	allDay: boolean;
	startDate: string;
	endDate?: string;
	description: string;
}

/** JSON request body sent via POST to the Google Apps Script Web App. */
export interface SyncRequestPayload {
	token: string;
	action: 'sync' | 'ping';
	calendarName: string;
	completedMode?: CompletedTaskBehavior;
	deleteRemoved?: boolean;
	tasks?: SyncTaskPayload[];
}

/** Per-sync counters returned by `apps-script/Code.gs`. */
export interface SyncStats {
	created: number;
	updated: number;
	deleted: number;
	unchanged: number;
	skipped: number;
}

/** JSON response envelope returned by `apps-script/Code.gs`. */
export interface SyncResponse {
	ok: boolean;
	action?: string;
	calendarName?: string;
	calendarId?: string;
	stats?: SyncStats;
	error?: string;
}
