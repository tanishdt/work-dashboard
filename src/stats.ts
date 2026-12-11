import type { Session, StreakCounts, WorkKind } from "./types";
import { ALL_KINDS, NO_SUBJECT, NO_TASK } from "./types";

type S = Pick<Session, "start" | "end" | "subject">;
type K = Pick<Session, "start" | "end" | "kind" | "task">;

const pad = (n: number): string => String(n).padStart(2, "0");

export function dayKey(d: Date): string {
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function timeKey(d: Date): string {
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Local time stamp without a time zone, e.g. 2026-12-09T18:30:00 */
export function localStamp(d: Date): string {
	return `${dayKey(d)}T${timeKey(d)}:${pad(d.getSeconds())}`;
}

export function parseStamp(v: unknown): Date | null {
	if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
	if (typeof v !== "string") return null;
	const m = v.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
	if (!m) return null;
	return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
}

export function startOfDay(d: Date): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

export function startOfWeek(d: Date, weekStart: 0 | 1): Date {
	const diff = (d.getDay() - weekStart + 7) % 7;
	return addDays(d, -diff);
}

function ordinal(key: string): number {
	const [y, m, d] = key.split("-").map(Number);
	return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

export function sessionMs(s: Pick<Session, "start" | "end">, now: Date): number {
	return Math.max(0, (s.end ?? now).getTime() - s.start.getTime());
}

/** Total milliseconds per local day. A session counts on the day it started. */
export function totalsByDay(sessions: S[], now: Date): Map<string, number> {
	const totals = new Map<string, number>();
	for (const s of sessions) {
		const k = dayKey(s.start);
		totals.set(k, (totals.get(k) ?? 0) + sessionMs(s, now));
	}
	return totals;
}

/** Sum of days from..to inclusive. null means unbounded. */
export function sumRange(totals: Map<string, number>, from: Date | null, to: Date | null): number {
	const f = from ? dayKey(from) : "";
	const t = to ? dayKey(to) : "9999-99-99";
	let sum = 0;
	for (const [k, v] of totals) if (k >= f && k <= t) sum += v;
	return sum;
}

/** Day number since 1970-01-01 (a Thursday). 0 = Sunday ... 6 = Saturday. */
const isWeekend = (ord: number): boolean => {
	const dow = (((ord + 4) % 7) + 7) % 7;
	return dow === 0 || dow === 6;
};

/** Sessions that count towards the streak, depending on the dashboard's setting. */
export function streakSessions<T extends Pick<Session, "kind">>(sessions: T[], counts: StreakCounts): T[] {
	if (counts === "billable") return sessions.filter((s) => s.kind === "billable");
	if (counts === "client") return sessions.filter((s) => s.kind !== "self");
	return sessions;
}

export function streaks(
	totals: Map<string, number>,
	today: Date,
	minMs: number,
	skipWeekends = false
): { current: number; best: number } {
	const days = [...totals.entries()]
		.filter(([, ms]) => ms >= minMs && ms > 0)
		.map(([k]) => ordinal(k))
		.sort((a, b) => a - b);
	const set = new Set(days);

	// Walk back from today. Today not being done yet never breaks the streak,
	// and with skipWeekends a weekend without work doesn't either.
	const todayOrd = ordinal(dayKey(today));
	let t = todayOrd;
	let current = 0;
	for (;;) {
		if (set.has(t)) {
			current++;
			t--;
		} else if (t === todayOrd || (skipWeekends && isWeekend(t))) {
			t--;
		} else break;
	}

	let best = 0;
	let run = 0;
	let prev = -Infinity;
	const bridged = (from: number, to: number): boolean => {
		if (to === from + 1) return true;
		if (!skipWeekends) return false;
		for (let k = from + 1; k < to; k++) if (!isWeekend(k)) return false;
		return true;
	};
	for (const d of days) {
		run = bridged(prev, d) ? run + 1 : 1;
		if (run > best) best = run;
		prev = d;
	}
	return { current, best };
}

export interface KindRow {
	kind: WorkKind;
	ms: number;
	sessions: number;
}

/** Time per kind of work (billable, non-billable, self task) since `from`. */
export function kindBreakdown(sessions: K[], from: Date | null, now: Date): KindRow[] {
	const f = from ? dayKey(from) : "";
	const map = new Map<WorkKind, KindRow>(ALL_KINDS.map((k) => [k, { kind: k, ms: 0, sessions: 0 }]));
	for (const s of sessions) {
		if (dayKey(s.start) < f) continue;
		const row = map.get(s.kind) ?? map.get("billable");
		if (!row) continue;
		row.ms += sessionMs(s, now);
		row.sessions += 1;
	}
	return ALL_KINDS.map((k) => map.get(k) as KindRow);
}

export interface TaskRow {
	task: string;
	ms: number;
	days: number;
	sessions: number;
}

/** Time per task type since `from`. */
export function taskBreakdown(sessions: K[], from: Date | null, now: Date): TaskRow[] {
	const f = from ? dayKey(from) : "";
	const map = new Map<string, { ms: number; days: Set<string>; sessions: number }>();
	for (const s of sessions) {
		const k = dayKey(s.start);
		if (k < f) continue;
		const name = s.task.trim() || NO_TASK;
		const row = map.get(name) ?? { ms: 0, days: new Set<string>(), sessions: 0 };
		row.ms += sessionMs(s, now);
		row.days.add(k);
		row.sessions += 1;
		map.set(name, row);
	}
	return [...map.entries()]
		.map(([task, r]) => ({ task, ms: r.ms, days: r.days.size, sessions: r.sessions }))
		.sort((a, b) => b.ms - a.ms);
}

/** Fixed colors for the three kinds of work (HSL hues, same family as the accents). */
export const KIND_COLORS: Record<WorkKind, string> = {
	billable: "hsl(142 65% 42%)",
	nonbillable: "hsl(24 94% 56%)",
	self: "hsl(262 83% 66%)",
};

export interface SubjectRow {
	subject: string;
	ms: number;
	days: number;
	sessions: number;
}

export function subjectBreakdown(sessions: S[], from: Date | null, now: Date): SubjectRow[] {
	const f = from ? dayKey(from) : "";
	const map = new Map<string, { ms: number; days: Set<string>; sessions: number }>();
	for (const s of sessions) {
		const k = dayKey(s.start);
		if (k < f) continue;
		const name = s.subject.trim() || NO_SUBJECT;
		const row = map.get(name) ?? { ms: 0, days: new Set<string>(), sessions: 0 };
		row.ms += sessionMs(s, now);
		row.days.add(k);
		row.sessions += 1;
		map.set(name, row);
	}
	return [...map.entries()]
		.map(([subject, r]) => ({ subject, ms: r.ms, days: r.days.size, sessions: r.sessions }))
		.sort((a, b) => b.ms - a.ms);
}

export function lastNDays(
	totals: Map<string, number>,
	n: number,
	today: Date
): { key: string; date: Date; ms: number }[] {
	const out: { key: string; date: Date; ms: number }[] = [];
	for (let i = n - 1; i >= 0; i--) {
		const date = addDays(today, -i);
		const key = dayKey(date);
		out.push({ key, date, ms: totals.get(key) ?? 0 });
	}
	return out;
}

export function formatDuration(ms: number): string {
	const minutes = Math.round(ms / 60000);
	if (ms > 0 && minutes === 0) return "<1m";
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return h > 0 ? `${h}h ${pad(m)}m` : `${m}m`;
}

export function formatClock(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

// ---------- colors, comparisons, heatmap ----------

const HUES = [217, 262, 340, 25, 142, 188, 48, 290, 8, 165];

/** Stable hue for a subject (case-insensitive). null = no subject. */
export function subjectHue(name: string): number | null {
	const n = name.trim().toLowerCase();
	if (!n) return null;
	let h = 0;
	for (let i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
	return HUES[h % HUES.length];
}

export function subjectColor(name: string): string {
	const h = subjectHue(name);
	return h === null ? "var(--text-faint)" : `hsl(${h} 68% 56%)`;
}

/** Color for a display label, where NO_SUBJECT means "no subject". */
export function labelColor(label: string): string {
	return label === NO_SUBJECT ? subjectColor("") : subjectColor(label);
}

/** day -> (subject label -> ms) */
export function daySubjectMs(sessions: S[], now: Date): Map<string, Map<string, number>> {
	const out = new Map<string, Map<string, number>>();
	for (const s of sessions) {
		const k = dayKey(s.start);
		const name = s.subject.trim() || NO_SUBJECT;
		const m = out.get(k) ?? new Map<string, number>();
		m.set(name, (m.get(name) ?? 0) + sessionMs(s, now));
		out.set(k, m);
	}
	return out;
}

/** This week so far versus the same stretch of last week. */
export function weekToDate(
	totals: Map<string, number>,
	now: Date,
	weekStart: 0 | 1
): { cur: number; prev: number } {
	const ws = startOfWeek(now, weekStart);
	const elapsed = ordinal(dayKey(now)) - ordinal(dayKey(ws)) + 1;
	const prevFrom = addDays(ws, -7);
	const prevTo = addDays(prevFrom, elapsed - 1);
	return { cur: sumRange(totals, ws, now), prev: sumRange(totals, prevFrom, prevTo) };
}

/** This month so far versus the same stretch of last month. */
export function monthToDate(totals: Map<string, number>, now: Date): { cur: number; prev: number } {
	const first = new Date(now.getFullYear(), now.getMonth(), 1);
	const prevFirst = new Date(now.getFullYear(), now.getMonth() - 1, 1);
	const prevDays = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
	const prevTo = new Date(now.getFullYear(), now.getMonth() - 1, Math.min(now.getDate(), prevDays));
	return { cur: sumRange(totals, first, now), prev: sumRange(totals, prevFirst, prevTo) };
}

/** Percent change, or null when there is nothing to compare with. */
export function pctChange(cur: number, prev: number): number | null {
	if (prev <= 0) return null;
	return Math.round(((cur - prev) / prev) * 100);
}

/** 0 = nothing, 1..4 = share of the daily goal reached. */
export function heatLevel(ms: number, goalMs: number): 0 | 1 | 2 | 3 | 4 {
	if (ms <= 0) return 0;
	const r = ms / Math.max(1, goalMs);
	if (r < 0.25) return 1;
	if (r < 0.5) return 2;
	if (r < 1) return 3;
	return 4;
}
