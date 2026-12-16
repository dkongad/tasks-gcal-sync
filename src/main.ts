import { Notice, Plugin } from 'obsidian';
import { extractTasksFromVault } from './parser';
import { AutoSyncScheduler } from './scheduler';
import { DEFAULT_SETTINGS, TasksGcalSyncSettingTab } from './settings';
import { syncTasksToGoogleCalendar } from './sync';
import { TasksGcalSyncSettings } from './types';

/**
 * Main entry point for the Tasks to Google Calendar plugin.
 * Handles plugin lifecycle, command registration, ribbon toggle, and auto-sync scheduling.
 */
export default class TasksGcalSyncPlugin extends Plugin {
	settings!: TasksGcalSyncSettings;

	private ribbonIconEl: HTMLElement | null = null;
	private scheduler: AutoSyncScheduler | null = null;
	private isSyncing = false;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.scheduler = new AutoSyncScheduler(
			() => this.settings,
			() => {
				void this.syncTasks(false);
			},
		);

		this.addCommand({
			id: 'sync-tasks',
			name: 'Sync tasks now',
			callback: () => {
				void this.syncTasks(true);
			},
		});

		this.addSettingTab(new TasksGcalSyncSettingTab(this.app, this));
		this.updateRibbonIcon();
		this.configureAutoSync();

		this.app.workspace.onLayoutReady(() => {
			this.scheduler?.scheduleStartupSync(this.settings);
		});

		this.register(() => {
			this.scheduler?.stop();
		});
	}

	onunload(): void {
		this.scheduler?.stop();
		this.removeRibbonIcon();
	}

	async loadSettings(): Promise<void> {
		const saved = (await this.loadData()) as Partial<TasksGcalSyncSettings> | null;
		this.settings = {
			...DEFAULT_SETTINGS,
			...(saved ?? {}),
		};

		// Preserve existing users' interval setting if saved before `autoSyncMode` existed.
		if (
			saved &&
			saved.autoSyncMode === undefined &&
			typeof saved.autoSyncIntervalMinutes === 'number' &&
			saved.autoSyncIntervalMinutes > 0
		) {
			this.settings.autoSyncMode = 'interval';
		}

		if (this.settings.autoSyncMode === 'interval' && this.settings.autoSyncIntervalMinutes <= 0) {
			this.settings.autoSyncIntervalMinutes = 60;
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** Adds or removes the left ribbon sync button based on settings. */
	updateRibbonIcon(): void {
		this.removeRibbonIcon();
		if (!this.settings.showRibbonIcon) {
			return;
		}
		this.ribbonIconEl = this.addRibbonIcon(
			'calendar-check',
			'Sync tasks to calendar',
			() => {
				void this.syncTasks(true);
			},
		);
	}

	/** Starts, updates, or stops the background auto-sync schedule. */
	configureAutoSync(): void {
		this.scheduler?.configure(this.settings);
	}

	/** Extracts tasks from the vault and syncs them to Google Calendar. */
	async syncTasks(showNotices: boolean): Promise<void> {
		if (this.isSyncing) {
			if (showNotices) {
				new Notice('Task sync is already in progress.');
			}
			return;
		}

		this.isSyncing = true;
		try {
			const tasks = await extractTasksFromVault(this.app, this.settings);
			const response = await syncTasksToGoogleCalendar(tasks, this.settings);
			this.scheduler?.recordSyncCompleted();

			if (showNotices) {
				const stats = response.stats;
				if (stats) {
					new Notice(
						`Synced ${tasks.length} tasks: ${stats.created} created, ${stats.updated} updated, ${stats.deleted} deleted.`,
					);
				} else {
					new Notice(`Synced ${tasks.length} tasks.`);
				}
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			console.error('Tasks to Google Calendar sync failed:', err);
			if (showNotices) {
				new Notice(`Task sync failed: ${message}`);
			}
		} finally {
			this.isSyncing = false;
		}
	}

	private removeRibbonIcon(): void {
		if (this.ribbonIconEl) {
			this.ribbonIconEl.remove();
			this.ribbonIconEl = null;
		}
	}
}
