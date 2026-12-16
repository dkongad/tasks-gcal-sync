import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type TasksGcalSyncPlugin from './main';
import { parseDailySyncTimes } from './scheduler';
import { testConnection } from './sync';
import { AutoSyncMode, CompletedTaskBehavior, TasksGcalSyncSettings } from './types';

export const DEFAULT_SETTINGS: TasksGcalSyncSettings = {
	webAppUrl: '',
	secretToken: '',
	calendarName: 'Obsidian Tasks',
	folderFilter: '',
	tagFilter: '',
	completedBehavior: 'mark',
	deleteRemovedTasks: true,
	defaultDurationMinutes: 30,
	autoSyncMode: 'manual',
	autoSyncIntervalMinutes: 60,
	dailySyncTimes: '09:00, 14:00, 20:00',
	syncOnStartup: false,
	showRibbonIcon: true,
};

/** Settings tab for configuring the sync endpoint, filters, and schedule. */
export class TasksGcalSyncSettingTab extends PluginSettingTab {
	plugin: TasksGcalSyncPlugin;

	constructor(app: App, plugin: TasksGcalSyncPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		this.renderSettings();
	}

	private renderSettings(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName('Connection').setHeading();

		new Setting(containerEl)
			.setName('Web app URL')
			.setDesc('Deployed Google script web app URL (ends with /exec).')
			.addText((text) =>
				text
					.setPlaceholder('Paste your web app URL')
					.setValue(this.plugin.settings.webAppUrl)
					.onChange(async (value) => {
						this.plugin.settings.webAppUrl = value.trim();
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Secret token')
			.setDesc('Must match the secret token saved in your script properties.')
			.addText((text) => {
				text.inputEl.type = 'password';
				text
					.setPlaceholder('Enter your secret token')
					.setValue(this.plugin.settings.secretToken)
					.onChange(async (value) => {
						this.plugin.settings.secretToken = value.trim();
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName('Target calendar name')
			.setDesc('Calendar to sync tasks into. Use "primary" for your default calendar.')
			.addText((text) =>
				text
					.setPlaceholder('Obsidian tasks')
					.setValue(this.plugin.settings.calendarName)
					.onChange(async (value) => {
						this.plugin.settings.calendarName = value.trim() || 'Obsidian Tasks';
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Test connection')
			.setDesc('Verify your web app URL, token, and calendar access.')
			.addButton((button) =>
				button.setButtonText('Test connection').onClick(async () => {
					button.setDisabled(true);
					try {
						const result = await testConnection(this.plugin.settings);
						const calName = result.calendarName ?? this.plugin.settings.calendarName;
						new Notice(`Connected to calendar: ${calName}.`);
					} catch (err) {
						const message = err instanceof Error ? err.message : String(err);
						new Notice(`Connection failed: ${message}`);
					} finally {
						button.setDisabled(false);
					}
				}),
			);

		new Setting(containerEl).setName('Filtering').setHeading();

		new Setting(containerEl)
			.setName('Folders to scan')
			.setDesc(
				'Comma-separated folder paths to include. Leave empty to scan the entire vault.',
			)
			.addText((text) =>
				text
					.setPlaceholder('Projects, daily')
					.setValue(this.plugin.settings.folderFilter)
					.onChange(async (value) => {
						this.plugin.settings.folderFilter = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Tag filter')
			.setDesc(
				'Only sync tasks with one of these comma-separated tags. Leave empty to sync all dated tasks.',
			)
			.addText((text) =>
				text
					.setPlaceholder('Example: #gcal, #calendar')
					.setValue(this.plugin.settings.tagFilter)
					.onChange(async (value) => {
						this.plugin.settings.tagFilter = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl).setName('Sync behavior').setHeading();

		new Setting(containerEl)
			.setName('Completed tasks')
			.setDesc('Choose how completed tasks appear on your calendar.')
			.addDropdown((dropdown) =>
				dropdown
					.addOption('mark', 'Mark with checkmark')
					.addOption('delete', 'Delete event')
					.setValue(this.plugin.settings.completedBehavior)
					.onChange(async (value) => {
						this.plugin.settings.completedBehavior = value as CompletedTaskBehavior;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Delete removed tasks')
			.setDesc('Remove calendar events when their matching task is deleted from your vault.')
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.deleteRemovedTasks)
					.onChange(async (value) => {
						this.plugin.settings.deleteRemovedTasks = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Default event duration')
			.setDesc('Duration in minutes for timed tasks without an explicit end time.')
			.addText((text) =>
				text
					.setPlaceholder('30')
					.setValue(String(this.plugin.settings.defaultDurationMinutes))
					.onChange(async (value) => {
						const parsed = Number.parseInt(value, 10);
						if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 720) {
							this.plugin.settings.defaultDurationMinutes = parsed;
							await this.plugin.saveSettings();
						}
					}),
			);

		new Setting(containerEl).setName('Schedule').setHeading();

		new Setting(containerEl)
			.setName('Auto-sync schedule')
			.setDesc('Automatically sync tasks in the background while the app is open.')
			.addDropdown((dropdown) =>
				dropdown
					.addOption('manual', 'Manual only')
					.addOption('interval', 'Fixed interval')
					.addOption('daily', 'Specific times of day')
					.setValue(this.plugin.settings.autoSyncMode)
					.onChange(async (value) => {
						const mode = value as AutoSyncMode;
						this.plugin.settings.autoSyncMode = mode;
						if (mode === 'interval' && this.plugin.settings.autoSyncIntervalMinutes <= 0) {
							this.plugin.settings.autoSyncIntervalMinutes = 60;
						}
						await this.plugin.saveSettings();
						this.plugin.configureAutoSync();
						this.renderSettings();
					}),
			);

		if (this.plugin.settings.autoSyncMode === 'interval') {
			const intervalValue =
				this.plugin.settings.autoSyncIntervalMinutes > 0
					? String(this.plugin.settings.autoSyncIntervalMinutes)
					: '60';

			new Setting(containerEl)
				.setName('Auto-sync interval')
				.setDesc('How often to run a background sync.')
				.addDropdown((dropdown) =>
					dropdown
						.addOption('5', 'Every 5 minutes')
						.addOption('15', 'Every 15 minutes')
						.addOption('30', 'Every 30 minutes')
						.addOption('60', 'Every 1 hour')
						.addOption('120', 'Every 2 hours')
						.addOption('180', 'Every 3 hours')
						.addOption('240', 'Every 4 hours')
						.addOption('360', 'Every 6 hours')
						.addOption('720', 'Every 12 hours')
						.setValue(intervalValue)
						.onChange(async (value) => {
							this.plugin.settings.autoSyncIntervalMinutes =
								Number.parseInt(value, 10) || 60;
							await this.plugin.saveSettings();
							this.plugin.configureAutoSync();
						}),
				);
		}

		if (this.plugin.settings.autoSyncMode === 'daily') {
			const dailySetting = new Setting(containerEl).setName('Daily sync times');
			const updateDailyDesc = (raw: string): void => {
				const slots = parseDailySyncTimes(raw);
				const summary =
					slots.length > 0
						? `Active times: ${slots.map((slot) => slot.label).join(', ')}.`
						: 'No valid times set yet.';
				dailySetting.setDesc(
					`Comma-separated 24-hour local times (runs while the app is open). ${summary}`,
				);
			};

			updateDailyDesc(this.plugin.settings.dailySyncTimes);
			dailySetting.addText((text) =>
				text
					.setPlaceholder('09:00, 14:00, 20:00')
					.setValue(this.plugin.settings.dailySyncTimes)
					.onChange(async (value) => {
						this.plugin.settings.dailySyncTimes = value;
						updateDailyDesc(value);
						await this.plugin.saveSettings();
						this.plugin.configureAutoSync();
					}),
			);
		}

		new Setting(containerEl)
			.setName('Sync on startup')
			.setDesc('Automatically sync tasks shortly after opening your vault.')
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.syncOnStartup)
					.onChange(async (value) => {
						this.plugin.settings.syncOnStartup = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Show ribbon icon')
			.setDesc('Display a sync button in the left ribbon.')
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showRibbonIcon)
					.onChange(async (value) => {
						this.plugin.settings.showRibbonIcon = value;
						await this.plugin.saveSettings();
						this.plugin.updateRibbonIcon();
					}),
			);
	}
}
