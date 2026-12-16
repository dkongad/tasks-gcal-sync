import { TasksGcalSyncSettings } from './types';

export interface DailySyncSlot {
	hour: number;
	minute: number;
	label: string;
}

const HEARTBEAT_MS = 30_000;
const STARTUP_DELAY_MS = 3_000;
const TIME_TOKEN_REGEX = /^(\d{1,2}):(\d{2})$/;

/**
 * Parses comma- or newline-separated 24-hour local times (e.g. `09:00, 14:30, 20:00`)
 * into sorted, deduplicated daily schedule slots.
 */
export function parseDailySyncTimes(raw: string): DailySyncSlot[] {
	const seen = new Set<number>();
	const slots: DailySyncSlot[] = [];

	const tokens = raw
		.split(/[,;\n]/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);

	for (const token of tokens) {
		const match = token.match(TIME_TOKEN_REGEX);
		if (!match || !match[1] || !match[2]) {
			continue;
		}
		const hour = Number(match[1]);
		const minute = Number(match[2]);
		if (
			!Number.isInteger(hour) ||
			!Number.isInteger(minute) ||
			hour < 0 ||
			hour > 23 ||
			minute < 0 ||
			minute > 59
		) {
			continue;
		}
		const totalMinutes = hour * 60 + minute;
		if (seen.has(totalMinutes)) {
			continue;
		}
		seen.add(totalMinutes);
		slots.push({
			hour,
			minute,
			label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
		});
	}

	slots.sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
	return slots;
}

/**
 * Returns true if at least one daily slot occurred in the half-open interval `(sinceMs, nowMs]`.
 * Handles both normal ticks and waking from laptop sleep across midnight or multiple days.
 */
export function hasScheduledSlotPassed(
	slots: DailySyncSlot[],
	sinceMs: number,
	nowMs: number,
): boolean {
	if (slots.length === 0 || nowMs <= sinceMs) {
		return false;
	}

	// Any elapsed gap >= 26 hours crosses every daily slot even across DST transitions.
	if (nowMs - sinceMs >= 26 * 60 * 60 * 1000) {
		return true;
	}

	const startDate = new Date(sinceMs);
	const endDate = new Date(nowMs);
	const dayCursor = new Date(
		startDate.getFullYear(),
		startDate.getMonth(),
		startDate.getDate(),
	);
	const endDay = new Date(
		endDate.getFullYear(),
		endDate.getMonth(),
		endDate.getDate(),
	);

	while (dayCursor.getTime() <= endDay.getTime()) {
		const year = dayCursor.getFullYear();
		const month = dayCursor.getMonth();
		const day = dayCursor.getDate();

		for (const slot of slots) {
			const slotTime = new Date(year, month, day, slot.hour, slot.minute, 0, 0).getTime();
			if (slotTime > sinceMs && slotTime <= nowMs) {
				return true;
			}
		}

		dayCursor.setDate(dayCursor.getDate() + 1);
	}

	return false;
}

/**
 * Manages background auto-sync timers for fixed intervals, specific times of day,
 * and optional startup syncs. Uses a lightweight heartbeat so schedules recover
 * cleanly after laptop sleep.
 */
export class AutoSyncScheduler {
	private heartbeatId: number | null = null;
	private startupTimeoutId: number | null = null;
	private lastCheckMs = Date.now();
	private lastIntervalSyncMs = Date.now();
	private dailySlots: DailySyncSlot[] = [];

	constructor(
		private readonly getSettings: () => TasksGcalSyncSettings,
		private readonly onTriggerSync: () => void,
	) {}

	/** Reconfigures the background timer to match current plugin settings. */
	configure(settings: TasksGcalSyncSettings): void {
		this.clearHeartbeat();

		const now = Date.now();
		this.lastCheckMs = now;
		this.lastIntervalSyncMs = now;
		this.dailySlots = [];

		if (settings.autoSyncMode === 'manual') {
			return;
		}

		if (settings.autoSyncMode === 'interval') {
			if (settings.autoSyncIntervalMinutes <= 0) {
				return;
			}
		} else if (settings.autoSyncMode === 'daily') {
			this.dailySlots = parseDailySyncTimes(settings.dailySyncTimes);
			if (this.dailySlots.length === 0) {
				return;
			}
		}

		this.heartbeatId = window.setInterval(() => {
			this.tick();
		}, HEARTBEAT_MS);
	}

	/** Schedules a one-shot background sync shortly after startup when enabled. */
	scheduleStartupSync(settings: TasksGcalSyncSettings): void {
		this.clearStartupTimeout();
		if (!settings.syncOnStartup || !this.isConfigured(settings)) {
			return;
		}

		this.startupTimeoutId = window.setTimeout(() => {
			this.startupTimeoutId = null;
			const current = this.getSettings();
			if (current.syncOnStartup && this.isConfigured(current)) {
				this.lastIntervalSyncMs = Date.now();
				this.onTriggerSync();
			}
		}, STARTUP_DELAY_MS);
	}

	/** Resets the interval countdown after a sync finishes. */
	recordSyncCompleted(timestampMs = Date.now()): void {
		this.lastIntervalSyncMs = timestampMs;
	}

	/** Clears all active timers for safe plugin unload. */
	stop(): void {
		this.clearHeartbeat();
		this.clearStartupTimeout();
	}

	private tick(): void {
		const settings = this.getSettings();
		const now = Date.now();
		const previousCheck = this.lastCheckMs;
		this.lastCheckMs = now;

		if (!this.isConfigured(settings)) {
			return;
		}

		if (settings.autoSyncMode === 'interval') {
			const intervalMs = settings.autoSyncIntervalMinutes * 60 * 1000;
			if (intervalMs > 0 && now - this.lastIntervalSyncMs >= intervalMs) {
				this.lastIntervalSyncMs = now;
				this.onTriggerSync();
			}
			return;
		}

		if (settings.autoSyncMode === 'daily') {
			if (hasScheduledSlotPassed(this.dailySlots, previousCheck, now)) {
				this.lastIntervalSyncMs = now;
				this.onTriggerSync();
			}
		}
	}

	private isConfigured(settings: TasksGcalSyncSettings): boolean {
		return Boolean(settings.webAppUrl.trim() && settings.secretToken.trim());
	}

	private clearHeartbeat(): void {
		if (this.heartbeatId !== null) {
			window.clearInterval(this.heartbeatId);
			this.heartbeatId = null;
		}
	}

	private clearStartupTimeout(): void {
		if (this.startupTimeoutId !== null) {
			window.clearTimeout(this.startupTimeoutId);
			this.startupTimeoutId = null;
		}
	}
}
