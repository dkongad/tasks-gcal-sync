import { App, TFile } from 'obsidian';
import { ParsedTask, TasksGcalSyncSettings } from './types';

const TASK_LINE_REGEX = /^\s*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+(.+)$/;
const FENCE_REGEX = /^\s*(```|~~~)/;

// Emoji date markers (Obsidian Tasks plugin convention)
const DUE_EMOJI_DATE_REGEX = /📅\s*(\d{4}-\d{2}-\d{2})/;
const SCHEDULED_EMOJI_DATE_REGEX = /⏳\s*(\d{4}-\d{2}-\d{2})/;
const START_EMOJI_DATE_REGEX = /🛫\s*(\d{4}-\d{2}-\d{2})/;

// Dataview inline fields: [due:: 2026-12-15] or (scheduled:: 2026-12-15)
const DATAVIEW_DATE_REGEX =
	/[[(]\s*(?:due|scheduled|start)\s*::\s*(\d{4}-\d{2}-\d{2})\s*[\])]/i;

// Fallback plain date after stripping created/completed metadata dates
const PLAIN_DATE_REGEX = /(?:^|[\s@(])(\d{4}-\d{2}-\d{2})(?=$|[\sT),.;\]])/;

// Optional time range (e.g. "09:00-10:30", "⏰ 9:00 - 10:30", "@14:00-15:00")
const TIME_RANGE_REGEX =
	/(?:^|\s)(?:⏰\s*|@)?(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})(?=$|[\s),.;\]])/;

// Optional single time (e.g. "⏰ 14:30", "@14:30", "2026-12-15 14:30", "2026-12-15T14:30")
const SINGLE_TIME_REGEX =
	/(?:(?:⏰\s*|@)|(?:\d{4}-\d{2}-\d{2}[T\s]))(\d{1,2}):(\d{2})(?=$|[\s),.;\]])/;

// Explicit task ID (Obsidian Tasks 🆔 or Markdown block ID ^block-id)
const EXPLICIT_TASK_ID_REGEX = /🆔\s*([A-Za-z0-9_-]+)/;
const BLOCK_ID_REGEX = /\s\^([A-Za-z0-9_-]+)\s*$/;

// Inline tags (no regex lookbehind for iOS Safari compatibility)
const INLINE_TAG_REGEX = /(?:^|\s)#([A-Za-z0-9_/-]+)/g;

interface ExtractedTime {
	startHour: number;
	startMinute: number;
	endHour?: number;
	endMinute?: number;
}

/**
 * Scans eligible Markdown files in the vault using `vault.cachedRead()` and
 * extracts dated tasks matching the configured folder and tag filters.
 */
export async function extractTasksFromVault(
	app: App,
	settings: TasksGcalSyncSettings,
): Promise<ParsedTask[]> {
	const folderPrefixes = parseListSetting(settings.folderFilter)
		.map(normalizeFolderPrefix)
		.filter((prefix) => prefix.length > 0);
	const requiredTags = parseListSetting(settings.tagFilter).map(normalizeTag);
	const defaultDuration = sanitizeDuration(settings.defaultDurationMinutes);

	const markdownFiles = app.vault.getMarkdownFiles();
	const allTasks: ParsedTask[] = [];

	for (const file of markdownFiles) {
		if (!matchesFolderFilter(file, folderPrefixes)) {
			continue;
		}

		const content = await app.vault.cachedRead(file);
		const fileTasks = parseTasksFromMarkdown(
			content,
			file.path,
			requiredTags,
			defaultDuration,
		);
		for (const task of fileTasks) {
			allTasks.push(task);
		}
	}

	return allTasks;
}

/**
 * Extracts dated tasks from a single Markdown file's contents.
 */
export function parseTasksFromMarkdown(
	content: string,
	filePath: string,
	requiredTags: string[],
	defaultDurationMinutes: number,
): ParsedTask[] {
	const lines = content.split(/\r?\n/);
	const tasks: ParsedTask[] = [];
	const titleOccurrences = new Map<string, number>();

	let inFrontmatter = false;
	let inCodeBlock = false;
	let fenceChar = '';

	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? '';

		// Skip YAML frontmatter at top of file
		if (index === 0 && line.trim() === '---') {
			inFrontmatter = true;
			continue;
		}
		if (inFrontmatter) {
			if (line.trim() === '---' || line.trim() === '...') {
				inFrontmatter = false;
			}
			continue;
		}

		// Skip fenced code blocks
		const fenceMatch = line.match(FENCE_REGEX);
		if (fenceMatch && fenceMatch[1]) {
			if (!inCodeBlock) {
				inCodeBlock = true;
				fenceChar = fenceMatch[1].charAt(0);
			} else if (fenceMatch[1].charAt(0) === fenceChar) {
				inCodeBlock = false;
				fenceChar = '';
			}
			continue;
		}
		if (inCodeBlock) {
			continue;
		}

		const taskMatch = line.match(TASK_LINE_REGEX);
		if (!taskMatch) {
			continue;
		}

		const checkboxChar = taskMatch[1] ?? ' ';
		const rawBody = (taskMatch[2] ?? '').trim();
		if (!rawBody) {
			continue;
		}

		const tags = extractInlineTags(rawBody);
		if (requiredTags.length > 0 && !hasMatchingTag(tags, requiredTags)) {
			continue;
		}

		const dateStr = extractTaskDate(rawBody);
		if (!dateStr) {
			continue;
		}

		const completed = checkboxChar.toLowerCase() === 'x';
		const timeInfo = extractTaskTime(rawBody);
		const title = cleanTaskTitle(rawBody);
		if (!title) {
			continue;
		}

		const id = generateStableTaskId(filePath, rawBody, title, titleOccurrences);
		const lineNumber = index + 1;

		let allDay = true;
		let startDate = dateStr;
		let endDate: string | undefined;

		if (timeInfo) {
			allDay = false;
			startDate = formatLocalDateTimeWithOffset(
				dateStr,
				timeInfo.startHour,
				timeInfo.startMinute,
			);
			if (timeInfo.endHour !== undefined && timeInfo.endMinute !== undefined) {
				const startMinutes = timeInfo.startHour * 60 + timeInfo.startMinute;
				const endMinutes = timeInfo.endHour * 60 + timeInfo.endMinute;
				const endDatePart = endMinutes <= startMinutes ? addOneDay(dateStr) : dateStr;
				endDate = formatLocalDateTimeWithOffset(
					endDatePart,
					timeInfo.endHour,
					timeInfo.endMinute,
				);
			} else {
				endDate = addMinutesToLocalDateTime(
					dateStr,
					timeInfo.startHour,
					timeInfo.startMinute,
					defaultDurationMinutes,
				);
			}
		}

		const descriptionLines = [`Source: ${filePath} (line ${lineNumber})`];
		if (tags.length > 0) {
			descriptionLines.push(`Tags: ${tags.map((tag) => `#${tag}`).join(' ')}`);
		}

		tasks.push({
			id,
			title,
			completed,
			allDay,
			startDate,
			endDate,
			description: descriptionLines.join('\n'),
			filePath,
			lineNumber,
			tags,
		});
	}

	return tasks;
}

/**
 * Generates a deterministic ID for a task.
 * Prefers explicit Obsidian Tasks IDs (`🆔 abc`) or block IDs (`^block-id`),
 * and otherwise hashes `filePath + normalizedTitle + occurrenceIndex` so edits
 * elsewhere in the note do not break event deduplication.
 */
function generateStableTaskId(
	filePath: string,
	rawBody: string,
	cleanedTitle: string,
	titleOccurrences: Map<string, number>,
): string {
	const explicitMatch = rawBody.match(EXPLICIT_TASK_ID_REGEX);
	if (explicitMatch && explicitMatch[1]) {
		return `id-${explicitMatch[1]}`;
	}

	const blockMatch = rawBody.match(BLOCK_ID_REGEX);
	if (blockMatch && blockMatch[1]) {
		return `blk-${fnv1a64Hex(`${filePath}::^${blockMatch[1]}`)}`;
	}

	const normalizedTitle = cleanedTitle.toLowerCase().replace(/\s+/g, ' ').trim();
	const occurrence = titleOccurrences.get(normalizedTitle) ?? 0;
	titleOccurrences.set(normalizedTitle, occurrence + 1);

	const seed = `${filePath}::${normalizedTitle}::${occurrence}`;
	return `tsk-${fnv1a64Hex(seed)}`;
}

/**
 * Pure-JS 64-bit hash (two independent 32-bit FNV-1a passes) formatted as 16 hex chars.
 * Uses no Node.js crypto modules so it runs identically on desktop and mobile.
 */
function fnv1a64Hex(input: string): string {
	let hash1 = 0x811c9dc5;
	let hash2 = 0x050c5d1f;

	for (let i = 0; i < input.length; i++) {
		const code = input.charCodeAt(i);
		hash1 ^= code;
		hash1 = Math.imul(hash1, 0x01000193);

		hash2 ^= code + i;
		hash2 = Math.imul(hash2, 0x01000193);
	}

	const part1 = (hash1 >>> 0).toString(16).padStart(8, '0');
	const part2 = (hash2 >>> 0).toString(16).padStart(8, '0');
	return `${part1}${part2}`;
}

function extractTaskDate(rawBody: string): string | null {
	const dueMatch = rawBody.match(DUE_EMOJI_DATE_REGEX);
	if (dueMatch && dueMatch[1] && isValidCalendarDate(dueMatch[1])) {
		return dueMatch[1];
	}

	const scheduledMatch = rawBody.match(SCHEDULED_EMOJI_DATE_REGEX);
	if (scheduledMatch && scheduledMatch[1] && isValidCalendarDate(scheduledMatch[1])) {
		return scheduledMatch[1];
	}

	const startMatch = rawBody.match(START_EMOJI_DATE_REGEX);
	if (startMatch && startMatch[1] && isValidCalendarDate(startMatch[1])) {
		return startMatch[1];
	}

	const dataviewMatch = rawBody.match(DATAVIEW_DATE_REGEX);
	if (dataviewMatch && dataviewMatch[1] && isValidCalendarDate(dataviewMatch[1])) {
		return dataviewMatch[1];
	}

	// Remove completed (✅) and created (➕) dates before looking for a plain date
	const withoutMetadataDates = rawBody
		.replace(/[✅➕❌]\s*\d{4}-\d{2}-\d{2}/gu, ' ')
		.replace(/[[(]\s*(?:completion|created|cancelled)\s*::\s*\d{4}-\d{2}-\d{2}\s*[\])]/gi, ' ');

	const plainMatch = withoutMetadataDates.match(PLAIN_DATE_REGEX);
	if (plainMatch && plainMatch[1] && isValidCalendarDate(plainMatch[1])) {
		return plainMatch[1];
	}

	return null;
}

function extractTaskTime(rawBody: string): ExtractedTime | null {
	const rangeMatch = rawBody.match(TIME_RANGE_REGEX);
	if (rangeMatch && rangeMatch[1] && rangeMatch[2] && rangeMatch[3] && rangeMatch[4]) {
		const startHour = Number(rangeMatch[1]);
		const startMinute = Number(rangeMatch[2]);
		const endHour = Number(rangeMatch[3]);
		const endMinute = Number(rangeMatch[4]);
		if (isValidClockTime(startHour, startMinute) && isValidClockTime(endHour, endMinute)) {
			return { startHour, startMinute, endHour, endMinute };
		}
	}

	const singleMatch = rawBody.match(SINGLE_TIME_REGEX);
	if (singleMatch && singleMatch[1] && singleMatch[2]) {
		const startHour = Number(singleMatch[1]);
		const startMinute = Number(singleMatch[2]);
		if (isValidClockTime(startHour, startMinute)) {
			return { startHour, startMinute };
		}
	}

	return null;
}

function cleanTaskTitle(rawBody: string): string {
	return rawBody
		// Strip Obsidian Tasks metadata emojis and their values (including optional inline time)
		.replace(
			/[📅⏳🛫✅➕❌]\s*\d{4}-\d{2}-\d{2}(?:[T\s]\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?)?/gu,
			' ',
		)
		.replace(/🆔\s*[A-Za-z0-9_-]+/gu, ' ')
		.replace(/⛔\s*[A-Za-z0-9_,-]+/gu, ' ')
		.replace(/🔁\s*[^📅⏳🛫✅➕❌🆔⛔⏰#[\]()]+/gu, ' ')
		.replace(/[🔺⏫🔼🔽⏬]/gu, ' ')
		// Strip Dataview inline date/priority fields
		.replace(
			/[[(]\s*(?:due|scheduled|start|completion|created|cancelled|priority)\s*::\s*[^\])]+[\])]/gi,
			' ',
		)
		// Strip explicit time range or single time tokens
		.replace(TIME_RANGE_REGEX, ' ')
		.replace(/(?:^|\s)(?:⏰\s*|@)\d{1,2}:\d{2}(?=$|[\s),.;\]])/g, ' ')
		.replace(/(?:^|\s)@?\d{4}-\d{2}-\d{2}(?:[T\s]\d{1,2}:\d{2})?(?=$|[\s),.;\]])/g, ' ')
		// Strip trailing block ID and inline tags
		.replace(BLOCK_ID_REGEX, '')
		.replace(INLINE_TAG_REGEX, ' ')
		// Unwrap Markdown links and wikilinks for readable event titles
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
		.replace(/\[\[([^\]]+)\]\]/g, '$1')
		.replace(/\s+/g, ' ')
		.trim();
}

function extractInlineTags(rawBody: string): string[] {
	const tags = new Set<string>();
	INLINE_TAG_REGEX.lastIndex = 0;

	let match: RegExpExecArray | null = INLINE_TAG_REGEX.exec(rawBody);
	while (match !== null) {
		if (match[1]) {
			tags.add(match[1].toLowerCase());
		}
		match = INLINE_TAG_REGEX.exec(rawBody);
	}

	return Array.from(tags);
}

function hasMatchingTag(taskTags: string[], requiredTags: string[]): boolean {
	for (const required of requiredTags) {
		for (const tag of taskTags) {
			if (tag === required || tag.startsWith(`${required}/`)) {
				return true;
			}
		}
	}
	return false;
}

function matchesFolderFilter(file: TFile, folderPrefixes: string[]): boolean {
	if (folderPrefixes.length === 0) {
		return true;
	}
	const filePathLower = file.path.toLowerCase();
	return folderPrefixes.some((prefix) => filePathLower.startsWith(prefix));
}

function parseListSetting(raw: string): string[] {
	return raw
		.split(/[,\n]/)
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
}

function normalizeFolderPrefix(folder: string): string {
	const trimmed = folder.replace(/^\/+|\/+$/g, '').toLowerCase();
	return trimmed ? `${trimmed}/` : '';
}

function normalizeTag(tag: string): string {
	return tag.replace(/^#+/, '').trim().toLowerCase();
}

function sanitizeDuration(value: number): number {
	return Number.isFinite(value) && value >= 5 && value <= 720 ? Math.round(value) : 30;
}

function isValidCalendarDate(dateStr: string): boolean {
	const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!match || !match[1] || !match[2] || !match[3]) {
		return false;
	}
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const check = new Date(year, month - 1, day);
	return (
		check.getFullYear() === year &&
		check.getMonth() === month - 1 &&
		check.getDate() === day
	);
}

function isValidClockTime(hour: number, minute: number): boolean {
	return (
		Number.isInteger(hour) &&
		Number.isInteger(minute) &&
		hour >= 0 &&
		hour <= 23 &&
		minute >= 0 &&
		minute <= 59
	);
}

function addOneDay(dateStr: string): string {
	const parts = dateStr.split('-');
	const year = Number(parts[0] ?? 0);
	const month = Number(parts[1] ?? 1);
	const day = Number(parts[2] ?? 1);
	const date = new Date(year, month - 1, day + 1);
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatLocalDateTimeWithOffset(dateStr: string, hour: number, minute: number): string {
	const parts = dateStr.split('-');
	const year = Number(parts[0] ?? 0);
	const month = Number(parts[1] ?? 1);
	const day = Number(parts[2] ?? 1);
	const date = new Date(year, month - 1, day, hour, minute);
	return formatDateWithTimezoneOffset(date);
}

function addMinutesToLocalDateTime(
	dateStr: string,
	hour: number,
	minute: number,
	minutesToAdd: number,
): string {
	const parts = dateStr.split('-');
	const year = Number(parts[0] ?? 0);
	const month = Number(parts[1] ?? 1);
	const day = Number(parts[2] ?? 1);
	const date = new Date(year, month - 1, day, hour, minute + minutesToAdd);
	return formatDateWithTimezoneOffset(date);
}

function formatDateWithTimezoneOffset(date: Date): string {
	const y = date.getFullYear();
	const m = pad2(date.getMonth() + 1);
	const d = pad2(date.getDate());
	const h = pad2(date.getHours());
	const min = pad2(date.getMinutes());
	const offsetMinutes = -date.getTimezoneOffset();
	const sign = offsetMinutes >= 0 ? '+' : '-';
	const absOffset = Math.abs(offsetMinutes);
	const offsetHours = pad2(Math.floor(absOffset / 60));
	const offsetMins = pad2(absOffset % 60);
	return `${y}-${m}-${d}T${h}:${min}:00${sign}${offsetHours}:${offsetMins}`;
}

function pad2(num: number): string {
	return String(num).padStart(2, '0');
}
