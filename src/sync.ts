import { requestUrl } from 'obsidian';
import {
	ParsedTask,
	SyncRequestPayload,
	SyncResponse,
	SyncTaskPayload,
	TasksGcalSyncSettings,
} from './types';

/**
 * Sends extracted vault tasks to the user's Google Apps Script Web App
 * using Obsidian's `requestUrl` (mobile-safe and avoids browser CORS restrictions).
 */
export async function syncTasksToGoogleCalendar(
	tasks: ParsedTask[],
	settings: TasksGcalSyncSettings,
): Promise<SyncResponse> {
	const payloadTasks: SyncTaskPayload[] = tasks.map((task) => {
		const item: SyncTaskPayload = {
			id: task.id,
			title: task.title,
			completed: task.completed,
			allDay: task.allDay,
			startDate: task.startDate,
			description: task.description,
		};
		if (task.endDate) {
			item.endDate = task.endDate;
		}
		return item;
	});

	const payload: SyncRequestPayload = {
		token: settings.secretToken.trim(),
		action: 'sync',
		calendarName: settings.calendarName.trim() || 'Obsidian Tasks',
		completedMode: settings.completedBehavior,
		deleteRemoved: settings.deleteRemovedTasks,
		tasks: payloadTasks,
	};

	return postToAppsScript(settings, payload);
}

/**
 * Verifies the Web App URL, secret token, and calendar access without modifying events.
 */
export async function testConnection(
	settings: TasksGcalSyncSettings,
): Promise<SyncResponse> {
	const payload: SyncRequestPayload = {
		token: settings.secretToken.trim(),
		action: 'ping',
		calendarName: settings.calendarName.trim() || 'Obsidian Tasks',
	};

	return postToAppsScript(settings, payload);
}

async function postToAppsScript(
	settings: TasksGcalSyncSettings,
	payload: SyncRequestPayload,
): Promise<SyncResponse> {
	const url = settings.webAppUrl.trim();
	if (!url) {
		throw new Error('Web app URL is not configured in settings.');
	}
	if (!url.startsWith('https://')) {
		throw new Error('Web app URL must start with https://.');
	}
	if (!settings.secretToken.trim()) {
		throw new Error('Secret token is not configured in settings.');
	}

	const response = await requestUrl({
		url,
		method: 'POST',
		contentType: 'application/json',
		body: JSON.stringify(payload),
		throw: false,
	});

	if (response.status < 200 || response.status >= 300) {
		throw new Error(`Sync request failed with status ${response.status}.`);
	}

	const parsed = parseSyncResponse(response.text);
	if (!parsed.ok) {
		throw new Error(parsed.error || 'Sync failed with an unknown server error.');
	}

	return parsed;
}

function parseSyncResponse(responseText: string): SyncResponse {
	const trimmed = responseText.trim();
	if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) {
		throw new Error(
			'Received an HTML page instead of JSON. Ensure the web app is deployed with access set to anyone.',
		);
	}

	let raw: unknown;
	try {
		raw = JSON.parse(trimmed);
	} catch {
		throw new Error('Web app returned invalid JSON.');
	}

	if (!raw || typeof raw !== 'object') {
		throw new Error('Web app returned an unexpected response.');
	}

	const record = raw as Record<string, unknown>;
	const result: SyncResponse = {
		ok: Boolean(record.ok),
	};

	if (typeof record.action === 'string') {
		result.action = record.action;
	}
	if (typeof record.calendarName === 'string') {
		result.calendarName = record.calendarName;
	}
	if (typeof record.calendarId === 'string') {
		result.calendarId = record.calendarId;
	}
	if (typeof record.error === 'string') {
		result.error = record.error;
	}

	if (record.stats && typeof record.stats === 'object') {
		const statsRecord = record.stats as Record<string, unknown>;
		result.stats = {
			created: toCount(statsRecord.created),
			updated: toCount(statsRecord.updated),
			deleted: toCount(statsRecord.deleted),
			unchanged: toCount(statsRecord.unchanged),
			skipped: toCount(statsRecord.skipped),
		};
	}

	return result;
}

function toCount(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
