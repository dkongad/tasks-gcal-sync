/**
 * Tasks to Google Calendar — Google Apps Script Web App
 *
 * Syncs tasks sent from the Obsidian "Tasks to Google Calendar" plugin into a
 * Google Calendar without creating duplicates.
 *
 * Setup instructions:
 * 1. Go to https://script.google.com and create a new project.
 * 2. Replace the contents of Code.gs with this file and save.
 * 3. Configure your secret token:
 *    - Either open Project Settings (gear icon) -> Script Properties and add:
 *        Property: SYNC_TOKEN
 *        Value:    <a strong random secret string>
 *    - Or select `generateSyncToken` in the toolbar and click Run once to
 *      create and log a random token (this also triggers the Calendar permission prompt).
 * 4. Click Deploy -> New deployment -> Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone (requests are still protected by SYNC_TOKEN)
 * 5. Copy the Web app URL and your SYNC_TOKEN into the plugin settings in Obsidian.
 *
 * Expected POST JSON payload:
 * {
 *   "token": "your-sync-token",
 *   "action": "sync",               // optional: "sync" (default) or "ping"
 *   "calendarName": "Obsidian Tasks", // optional: calendar name, or "primary" for default calendar
 *   "completedMode": "mark",        // optional: "mark" (prefix title with "✅ ") or "delete"
 *   "deleteRemoved": true,          // optional: delete events whose task ID is no longer sent (default: true)
 *   "tasks": [
 *     {
 *       "id": "unique-task-id",     // required: stable ID stored in event tag "obsidianTaskId"
 *       "title": "Submit report",   // required: task title
 *       "completed": false,         // optional: boolean (default: false)
 *       "allDay": true,             // optional: boolean (default: true)
 *       "startDate": "2026-12-15",  // required: "YYYY-MM-DD" for allDay, or ISO-8601 for timed
 *       "endDate": "2026-12-16",    // optional: exclusive "YYYY-MM-DD" for multi-day allDay, or ISO-8601 for timed
 *       "description": "Source: Notes/Todo.md", // optional
 *       "colorId": ""               // optional: Google Calendar event color ID ("1"-"11")
 *     }
 *   ]
 * }
 */

const TOKEN_PROPERTY_KEY = 'SYNC_TOKEN';
const TASK_ID_TAG = 'obsidianTaskId';
const DEFAULT_CALENDAR_NAME = 'Obsidian Tasks';
const DEFAULT_TIMED_DURATION_MINUTES = 30;
const DEFAULT_LOOKBACK_DAYS = 90;
const DEFAULT_LOOKAHEAD_DAYS = 365;
const COMPLETED_PREFIX = '✅ ';

/**
 * Optional helper you can run once from the Apps Script editor.
 * Generates a SYNC_TOKEN if one does not already exist and triggers Calendar authorization.
 */
function generateSyncToken() {
	const props = PropertiesService.getScriptProperties();
	let token = props.getProperty(TOKEN_PROPERTY_KEY);

	if (!token) {
		token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
		props.setProperty(TOKEN_PROPERTY_KEY, token);
		Logger.log('Created new SYNC_TOKEN: %s', token);
	} else {
		Logger.log('SYNC_TOKEN is already set in Script Properties (not overwritten).');
	}

	// Touch CalendarApp so Google prompts for calendar permissions during setup.
	const defaultCal = CalendarApp.getDefaultCalendar();
	Logger.log('Calendar authorization verified. Default calendar: %s', defaultCal.getName());
}

/**
 * Health-check endpoint (does not expose calendar data or secrets).
 */
function doGet() {
	return jsonResponse({
		ok: true,
		service: 'tasks-gcal-sync',
		message: 'Web app is running. Send a POST request with JSON payload to sync tasks.',
	});
}

/**
 * Main webhook endpoint invoked by Obsidian via HTTP POST.
 *
 * @param {GoogleAppsScript.Events.DoPost} e
 */
function doPost(e) {
	if (!e || !e.postData || !e.postData.contents) {
		return jsonResponse({ ok: false, error: 'Missing JSON request body.' });
	}

	let payload;
	try {
		payload = JSON.parse(e.postData.contents);
	} catch (err) {
		return jsonResponse({ ok: false, error: 'Invalid JSON payload: ' + err.message });
	}

	if (!payload || typeof payload !== 'object') {
		return jsonResponse({ ok: false, error: 'Payload must be a JSON object.' });
	}

	// 1. Authenticate request against SYNC_TOKEN in Script Properties.
	const expectedToken = PropertiesService.getScriptProperties().getProperty(TOKEN_PROPERTY_KEY);
	if (!expectedToken) {
		return jsonResponse({
			ok: false,
			error: 'Server is not configured: set SYNC_TOKEN in Script Properties (or run generateSyncToken).',
		});
	}

	const providedToken = typeof payload.token === 'string' ? payload.token : '';
	if (!timingSafeEqual(providedToken, expectedToken)) {
		return jsonResponse({ ok: false, error: 'Unauthorized: invalid token.' });
	}

	const action = typeof payload.action === 'string' ? payload.action : 'sync';
	const calendarName =
		typeof payload.calendarName === 'string' && payload.calendarName.trim()
			? payload.calendarName.trim()
			: DEFAULT_CALENDAR_NAME;

	// Allow the Obsidian plugin to test connectivity and calendar access without modifying events.
	if (action === 'ping') {
		try {
			const calendar = getOrCreateCalendar(calendarName);
			return jsonResponse({
				ok: true,
				action: 'ping',
				calendarName: calendar.getName(),
				calendarId: calendar.getId(),
			});
		} catch (err) {
			return jsonResponse({ ok: false, error: 'Calendar error: ' + err.message });
		}
	}

	if (!Array.isArray(payload.tasks)) {
		return jsonResponse({ ok: false, error: 'Payload must include a "tasks" array.' });
	}

	const completedMode = payload.completedMode === 'delete' ? 'delete' : 'mark';
	const deleteRemoved = payload.deleteRemoved !== false;
	const lookbackDays = parsePositiveInt(payload.lookbackDays, DEFAULT_LOOKBACK_DAYS);
	const lookaheadDays = parsePositiveInt(payload.lookaheadDays, DEFAULT_LOOKAHEAD_DAYS);

	// Serialize concurrent syncs (e.g. desktop + mobile syncing simultaneously) to prevent duplicates.
	const lock = LockService.getScriptLock();
	if (!lock.tryLock(30000)) {
		return jsonResponse({ ok: false, error: 'Another sync is currently in progress. Please retry.' });
	}

	try {
		const calendar = getOrCreateCalendar(calendarName);
		const stats = syncTasksToCalendar(calendar, payload.tasks, {
			completedMode: completedMode,
			deleteRemoved: deleteRemoved,
			lookbackDays: lookbackDays,
			lookaheadDays: lookaheadDays,
		});

		return jsonResponse({
			ok: true,
			action: 'sync',
			calendarName: calendar.getName(),
			stats: stats,
		});
	} catch (err) {
		return jsonResponse({ ok: false, error: err.message || String(err) });
	} finally {
		lock.releaseLock();
	}
}

/**
 * Looks up a calendar by name, or creates it if it does not exist.
 * Pass "primary" to use the user's default Google Calendar.
 *
 * @param {string} calendarName
 * @returns {GoogleAppsScript.Calendar.Calendar}
 */
function getOrCreateCalendar(calendarName) {
	if (calendarName.toLowerCase() === 'primary') {
		return CalendarApp.getDefaultCalendar();
	}

	const existing = CalendarApp.getCalendarsByName(calendarName);
	if (existing.length > 0) {
		return existing[0];
	}

	return CalendarApp.createCalendar(calendarName, {
		summary: 'Tasks synced from Obsidian',
	});
}

/**
 * Reconciles incoming Obsidian tasks against tagged events in the target calendar.
 * Only events tagged with `obsidianTaskId` are modified or deleted; manually created
 * events in the same calendar are never touched.
 *
 * @param {GoogleAppsScript.Calendar.Calendar} calendar
 * @param {Array<Object>} rawTasks
 * @param {{ completedMode: 'mark' | 'delete', deleteRemoved: boolean, lookbackDays: number, lookaheadDays: number }} options
 */
function syncTasksToCalendar(calendar, rawTasks, options) {
	const stats = {
		created: 0,
		updated: 0,
		deleted: 0,
		unchanged: 0,
		skipped: 0,
	};

	// Normalize and deduplicate incoming tasks by ID.
	const incomingById = new Map();
	for (let i = 0; i < rawTasks.length; i++) {
		const normalized = normalizeTask(rawTasks[i]);
		if (!normalized) {
			stats.skipped++;
			continue;
		}
		incomingById.set(normalized.id, normalized);
	}

	// Compute scan window covering defaults plus any incoming tasks outside the default range.
	const windowBounds = computeScanWindow(incomingById, options.lookbackDays, options.lookaheadDays);
	const existingEvents = calendar.getEvents(windowBounds.start, windowBounds.end);

	// Index existing synced events by their obsidianTaskId tag.
	const eventsByTaskId = new Map();
	for (let i = 0; i < existingEvents.length; i++) {
		const event = existingEvents[i];
		const taskId = event.getTag(TASK_ID_TAG);
		if (!taskId) {
			continue; // Untouched manual event
		}

		if (eventsByTaskId.has(taskId)) {
			// Clean up any accidental duplicate carrying the same task ID.
			event.deleteEvent();
			stats.deleted++;
		} else {
			eventsByTaskId.set(taskId, event);
		}
	}

	// Create, update, or delete events for each incoming task.
	incomingById.forEach(function (task, taskId) {
		const existingEvent = eventsByTaskId.get(taskId) || null;
		eventsByTaskId.delete(taskId);

		// Handle completed tasks when configured to delete them.
		if (task.completed && options.completedMode === 'delete') {
			if (existingEvent) {
				existingEvent.deleteEvent();
				stats.deleted++;
			} else {
				stats.unchanged++;
			}
			return;
		}

		const desiredTitle = formatEventTitle(task.title, task.completed);

		if (!existingEvent) {
			createTaggedEvent(calendar, task, desiredTitle);
			stats.created++;
		} else {
			const changed = updateEventIfChanged(existingEvent, task, desiredTitle);
			if (changed) {
				stats.updated++;
			} else {
				stats.unchanged++;
			}
		}
	});

	// Delete calendar events whose task ID was removed from Obsidian.
	if (options.deleteRemoved) {
		eventsByTaskId.forEach(function (orphanEvent) {
			orphanEvent.deleteEvent();
			stats.deleted++;
		});
	}

	return stats;
}

/**
 * Validates and normalizes an incoming task object.
 *
 * @param {Object} raw
 * @returns {Object | null}
 */
function normalizeTask(raw) {
	if (!raw || typeof raw !== 'object') {
		return null;
	}

	const id = typeof raw.id === 'string' ? raw.id.trim() : '';
	const title = typeof raw.title === 'string' ? raw.title.trim() : '';
	if (!id || !title || typeof raw.startDate !== 'string' || !raw.startDate.trim()) {
		return null;
	}

	const allDay = raw.allDay !== false;
	const start = parseTaskDate(raw.startDate.trim(), allDay);
	if (!start) {
		return null;
	}

	let end = null;
	if (typeof raw.endDate === 'string' && raw.endDate.trim()) {
		end = parseTaskDate(raw.endDate.trim(), allDay);
	}

	if (allDay) {
		// For all-day events, keep end null for single-day events; only keep end if strictly after start.
		if (end && end.getTime() <= start.getTime()) {
			end = null;
		}
	} else {
		// For timed events, default to DEFAULT_TIMED_DURATION_MINUTES if end is missing or invalid.
		if (!end || end.getTime() <= start.getTime()) {
			end = new Date(start.getTime() + DEFAULT_TIMED_DURATION_MINUTES * 60 * 1000);
		}
	}

	return {
		id: id,
		title: title,
		completed: Boolean(raw.completed),
		allDay: allDay,
		start: start,
		end: end,
		description: typeof raw.description === 'string' ? raw.description : '',
		colorId: typeof raw.colorId === 'string' ? raw.colorId.trim() : '',
	};
}

/**
 * Creates a new calendar event and tags it with `obsidianTaskId`.
 *
 * @param {GoogleAppsScript.Calendar.Calendar} calendar
 * @param {Object} task
 * @param {string} title
 */
function createTaggedEvent(calendar, task, title) {
	const options = {};
	if (task.description) {
		options.description = task.description;
	}

	let event;
	if (task.allDay) {
		if (task.end) {
			event = calendar.createAllDayEvent(title, task.start, task.end, options);
		} else {
			event = calendar.createAllDayEvent(title, task.start, options);
		}
	} else {
		event = calendar.createEvent(title, task.start, task.end, options);
	}

	event.setTag(TASK_ID_TAG, task.id);

	if (task.colorId) {
		event.setColor(task.colorId);
	}

	return event;
}

/**
 * Updates an existing calendar event only for fields that actually changed.
 *
 * @param {GoogleAppsScript.Calendar.CalendarEvent} event
 * @param {Object} task
 * @param {string} desiredTitle
 * @returns {boolean} true if any property was updated
 */
function updateEventIfChanged(event, task, desiredTitle) {
	let changed = false;

	if (event.getTitle() !== desiredTitle) {
		event.setTitle(desiredTitle);
		changed = true;
	}

	const currentDescription = event.getDescription() || '';
	if (currentDescription !== task.description) {
		event.setDescription(task.description);
		changed = true;
	}

	if (task.allDay) {
		const isCurrentlyAllDay = event.isAllDayEvent();
		const expectedEnd = task.end || addDays(task.start, 1);

		if (
			!isCurrentlyAllDay ||
			!isSameCalendarDay(event.getAllDayStartDate(), task.start) ||
			!isSameCalendarDay(event.getAllDayEndDate(), expectedEnd)
		) {
			if (task.end) {
				event.setAllDayDates(task.start, task.end);
			} else {
				event.setAllDayDate(task.start);
			}
			changed = true;
		}
	} else {
		const isCurrentlyAllDay = event.isAllDayEvent();
		if (
			isCurrentlyAllDay ||
			event.getStartTime().getTime() !== task.start.getTime() ||
			event.getEndTime().getTime() !== task.end.getTime()
		) {
			event.setTime(task.start, task.end);
			changed = true;
		}
	}

	if (task.colorId && event.getColor() !== task.colorId) {
		event.setColor(task.colorId);
		changed = true;
	}

	return changed;
}

/**
 * Formats the event title with or without the completed prefix.
 *
 * @param {string} title
 * @param {boolean} completed
 * @returns {string}
 */
function formatEventTitle(title, completed) {
	const cleaned = title.replace(/^✅\s*/, '');
	return completed ? COMPLETED_PREFIX + cleaned : cleaned;
}

/**
 * Parses a date or datetime string without UTC midnight day-shift issues.
 *
 * @param {string} value
 * @param {boolean} allDay
 * @returns {Date | null}
 */
function parseTaskDate(value, allDay) {
	// Match YYYY-MM-DD (date-only)
	const dateOnlyMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (dateOnlyMatch) {
		const year = Number(dateOnlyMatch[1]);
		const month = Number(dateOnlyMatch[2]);
		const day = Number(dateOnlyMatch[3]);
		const date = new Date(year, month - 1, day, 0, 0, 0, 0);
		if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) {
			return date;
		}
		return null;
	}

	if (allDay) {
		// If an ISO timestamp was passed for an all-day task, extract its YYYY-MM-DD prefix.
		const isoPrefixMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})T/);
		if (isoPrefixMatch) {
			return parseTaskDate(
				isoPrefixMatch[1] + '-' + isoPrefixMatch[2] + '-' + isoPrefixMatch[3],
				true,
			);
		}
	}

	// Match local datetime without timezone offset (YYYY-MM-DDTHH:mm[:ss])
	const localDateTimeMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
	if (localDateTimeMatch) {
		const date = new Date(
			Number(localDateTimeMatch[1]),
			Number(localDateTimeMatch[2]) - 1,
			Number(localDateTimeMatch[3]),
			Number(localDateTimeMatch[4]),
			Number(localDateTimeMatch[5]),
			localDateTimeMatch[6] ? Number(localDateTimeMatch[6]) : 0,
			0,
		);
		return isNaN(date.getTime()) ? null : date;
	}

	// Fall back to standard ISO-8601 parsing (with Z or ±HH:mm offset).
	const parsed = new Date(value);
	return isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Computes the calendar query range so all relevant existing events are fetched.
 *
 * @param {Map<string, Object>} incomingById
 * @param {number} lookbackDays
 * @param {number} lookaheadDays
 */
function computeScanWindow(incomingById, lookbackDays, lookaheadDays) {
	const now = new Date();
	let start = addDays(now, -lookbackDays);
	let end = addDays(now, lookaheadDays);

	incomingById.forEach(function (task) {
		const taskStartBuffer = addDays(task.start, -2);
		const taskEndBase = task.end || task.start;
		const taskEndBuffer = addDays(taskEndBase, 2);

		if (taskStartBuffer.getTime() < start.getTime()) {
			start = taskStartBuffer;
		}
		if (taskEndBuffer.getTime() > end.getTime()) {
			end = taskEndBuffer;
		}
	});

	return { start: start, end: end };
}

/**
 * Returns a new Date offset by the given number of days.
 *
 * @param {Date} date
 * @param {number} days
 * @returns {Date}
 */
function addDays(date, days) {
	const result = new Date(date.getTime());
	result.setDate(result.getDate() + days);
	return result;
}

/**
 * Compares two Dates by calendar year, month, and day.
 *
 * @param {Date} a
 * @param {Date} b
 * @returns {boolean}
 */
function isSameCalendarDay(a, b) {
	return (
		a.getFullYear() === b.getFullYear() &&
		a.getMonth() === b.getMonth() &&
		a.getDate() === b.getDate()
	);
}

/**
 * Constant-time string comparison to avoid token timing leaks.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeEqual(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string') {
		return false;
	}
	const maxLen = Math.max(a.length, b.length);
	let mismatch = a.length ^ b.length;
	for (let i = 0; i < maxLen; i++) {
		const charA = i < a.length ? a.charCodeAt(i) : 0;
		const charB = i < b.length ? b.charCodeAt(i) : 0;
		mismatch |= charA ^ charB;
	}
	return mismatch === 0;
}

/**
 * Parses a positive integer or returns the fallback.
 *
 * @param {*} value
 * @param {number} fallback
 * @returns {number}
 */
function parsePositiveInt(value, fallback) {
	const num = Number(value);
	return Number.isInteger(num) && num > 0 ? num : fallback;
}

/**
 * Builds a JSON TextOutput response for Google Apps Script Web Apps.
 *
 * @param {Object} data
 * @returns {GoogleAppsScript.Content.TextOutput}
 */
function jsonResponse(data) {
	return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(
		ContentService.MimeType.JSON,
	);
}
