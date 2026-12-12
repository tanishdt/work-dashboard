import type { Layout, Section, Session, TaskFilter, WorkKind, WorkTask } from "./types";
import { ALL_SECTIONS, KIND_LABELS } from "./types";
import { dayKey, localStamp, timeKey } from "./stats";

export interface EditInput {
	date: string; // YYYY-MM-DD
	startTime: string; // HH:MM
	endTime: string; // HH:MM or "" for still running
	subject: string;
	kind: WorkKind;
	task: string;
	note: string;
}

export interface EditPlan {
	start: Date;
	end: Date | null;
	subject: string;
	kind: WorkKind;
	task: string;
	note: string;
	dateChanged: boolean;
	changes: string[];
}

const sameMinute = (a: Date, b: Date): boolean =>
	Math.floor(a.getTime() / 60000) === Math.floor(b.getTime() / 60000);

const clip = (s: string): string => {
	const t = s.trim();
	if (!t) return "(empty)";
	return `"${t.length > 40 ? t.slice(0, 37) + "..." : t}"`;
};

export function planEdit(
	s: Pick<Session, "start" | "end" | "subject" | "kind" | "task" | "note">,
	c: EditInput
): EditPlan {
	const [y, mo, d] = c.date.split("-").map(Number);
	const [sh, sm] = c.startTime.split(":").map(Number);
	let start = new Date(y, mo - 1, d, sh, sm, 0);
	if (sameMinute(start, s.start)) start = s.start; // keep the original seconds

	let end: Date | null = null;
	if (c.endTime) {
		const [eh, em] = c.endTime.split(":").map(Number);
		end = new Date(y, mo - 1, d, eh, em, 0);
		if (end.getTime() <= start.getTime()) end = new Date(y, mo - 1, d + 1, eh, em, 0);
		if (s.end && sameMinute(end, s.end)) end = s.end;
	}

	const changes: string[] = [];
	const dateChanged = dayKey(start) !== dayKey(s.start);
	if (dateChanged) changes.push(`date: ${dayKey(s.start)} → ${dayKey(start)}`);
	if (timeKey(start) !== timeKey(s.start)) {
		changes.push(`start: ${timeKey(s.start)} → ${timeKey(start)}`);
	}
	const oldEnd = s.end ? timeKey(s.end) : "running";
	const newEnd = end ? timeKey(end) : "running";
	if (oldEnd !== newEnd) changes.push(`end: ${oldEnd} → ${newEnd}`);
	if (c.subject !== s.subject) changes.push(`project: ${clip(s.subject)} → ${clip(c.subject)}`);
	if (c.kind !== s.kind) changes.push(`type: ${KIND_LABELS[s.kind]} → ${KIND_LABELS[c.kind]}`);
	if (c.task !== s.task) changes.push(`task: ${clip(s.task)} → ${clip(c.task)}`);
	if (c.note !== s.note) changes.push(`note: ${clip(s.note)} → ${clip(c.note)}`);

	return { start, end, subject: c.subject, kind: c.kind, task: c.task, note: c.note, dateChanged, changes };
}

export function minutesBetween(start: Date, end: Date): number {
	return Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000));
}

export function buildContent(s: Omit<Session, "path">): string {
	const q = (v: string): string => JSON.stringify(v);
	return [
		"---",
		`dashboard: ${q(s.dashboardId)}`,
		`session: ${s.session}`,
		`date: ${dayKey(s.start)}`,
		`start: ${q(localStamp(s.start))}`,
		`end: ${s.end ? q(localStamp(s.end)) : '""'}`,
		`duration: ${s.end ? minutesBetween(s.start, s.end) : '""'}`,
		`project: ${q(s.subject)}`,
		`type: ${q(s.kind)}`,
		`task: ${q(s.task)}`,
		`note: ${q(s.note)}`,
		`edited: ${s.edited ? "true" : "false"}`,
		"---",
		"",
		"",
	].join("\n");
}

export function appendHistory(text: string, line: string): string {
	const heading = "## Edit history";
	const body = text.replace(/\s*$/, "");
	if (text.includes(heading)) return `${body}\n${line}\n`;
	return `${body}\n\n${heading}\n\n${line}\n`;
}

/** Next session number for one day: highest existing number + 1. */
export function nextSessionNumber(sessions: { start: Date; session: number }[], date: string): number {
	let max = 0;
	for (const s of sessions) if (dayKey(s.start) === date) max = Math.max(max, s.session);
	return max + 1;
}

// ---- dashboard layout helpers (text transforms) ----

const CUSTOM_TITLES: Record<Section, string> = {
	timer: "Timer",
	stats: "Overview",
	tasks: "Tasks",
	graph: "Work time",
	subjects: "Projects",
	split: "Time split",
	heatmap: "Activity",
	sessions: "Sessions",
	data: "Data",
};

export function blockText(kind: string, id: string): string {
	return "```" + kind + "\nid: " + id + "\n```";
}

export function customLayout(id: string, sections: Section[] = ALL_SECTIONS): string {
	return sections.map((sec) => `## ${CUSTOM_TITLES[sec]}\n\n${blockText("work-" + sec, id)}\n`).join("\n");
}

export function parseId(source: string): string | null {
	const m = source.match(/^\s*id\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/im);
	return m ? m[1] : null;
}

/** Replace every `work-dashboard` block with separate blocks. */
export function convertToCustom(text: string): { text: string; count: number } {
	let count = 0;
	const out = text.replace(/```work-dashboard[ \t]*\n([\s\S]*?)```/g, (whole, body: string) => {
		const id = parseId(body);
		if (!id) return whole;
		count++;
		return customLayout(id).replace(/\n+$/, "\n");
	});
	return { text: out, count };
}

/** For custom layouts: which standard blocks are missing for each dashboard id. */
export function findMissing(text: string): { id: string; missing: Section[] }[] {
	const present = new Map<string, Set<Section>>();
	const re = /```work-(timer|stats|tasks|graph|subjects|split|heatmap|sessions|data)[ \t]*\n([\s\S]*?)```/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		const id = parseId(m[2]);
		if (!id) continue;
		const set = present.get(id) ?? new Set<Section>();
		set.add(m[1] as Section);
		present.set(id, set);
	}
	const result: { id: string; missing: Section[] }[] = [];
	for (const [id, set] of present) {
		const missing = ALL_SECTIONS.filter((s) => !set.has(s));
		if (missing.length) result.push({ id, missing });
	}
	return result;
}

export function slugify(name: string): string {
	const s = name
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return s || "work";
}

// ---- dashboard layout (rearranging the all-in-one dashboard) ----

export const DEFAULT_HALF: Section[] = ["graph", "subjects"];

const uniq = (a: Section[]): Section[] => [...new Set(a)];

/**
 * Turns a saved (possibly old or partial) layout into a complete one.
 * Unknown sections are dropped. Sections added by a newer plugin version are
 * slotted in after the section that precedes them by default, so updates still
 * show up in a customized dashboard.
 */
export function resolveLayout(saved?: Partial<Layout>): Layout {
	const known = new Set<Section>(ALL_SECTIONS);
	const order = uniq((saved?.order ?? []).filter((s) => known.has(s)));
	const added = ALL_SECTIONS.filter((s) => !order.includes(s));
	for (const s of added) {
		const idx = ALL_SECTIONS.indexOf(s);
		const prev = idx > 0 ? ALL_SECTIONS[idx - 1] : null;
		const pos = prev ? order.indexOf(prev) : -1;
		if (prev && pos === -1) order.push(s);
		else order.splice(pos + 1, 0, s);
	}
	const hidden = uniq((saved?.hidden ?? []).filter((s) => known.has(s)));
	const half = saved?.half ? uniq(saved.half.filter((s) => known.has(s))) : [...DEFAULT_HALF];
	if (saved?.half) {
		for (const s of added) if (DEFAULT_HALF.includes(s) && !half.includes(s)) half.push(s);
	}
	const spans = {} as Record<Section, number>;
	for (const s of ALL_SECTIONS) {
		const own = saved?.spans?.[s];
		spans[s] = own !== undefined ? snapSpan(own) : half.includes(s) ? 6 : 12;
	}
	return { order, hidden, half: ALL_SECTIONS.filter((s) => spans[s] === 6 && order.includes(s)), spans };
}

/** Sizes a block can take, in twelfths of the row. */
export const SPAN_CHOICES = [3, 4, 6, 8, 9, 12];

export function snapSpan(n: number): number {
	let best = 12;
	for (const c of SPAN_CHOICES) if (Math.abs(c - n) < Math.abs(best - n)) best = c;
	return best;
}

export function setSpan(l: Layout, s: Section, n: number): Layout {
	const span = snapSpan(n);
	const spans = { ...l.spans, [s]: span };
	return { ...l, spans, half: ALL_SECTIONS.filter((x) => spans[x] === 6) };
}

/** Move one step up or down, jumping over hidden sections. */
export function moveSection(l: Layout, s: Section, delta: -1 | 1): Layout {
	const order = [...l.order];
	const i = order.indexOf(s);
	if (i < 0) return l;
	let j = i + delta;
	while (j >= 0 && j < order.length && l.hidden.includes(order[j])) j += delta;
	if (j < 0 || j >= order.length) return l;
	[order[i], order[j]] = [order[j], order[i]];
	return { ...l, order };
}

/** Drag and drop: `from` takes the place of `target`. */
export function moveTo(l: Layout, from: Section, target: Section): Layout {
	const order = [...l.order];
	const fromIdx = order.indexOf(from);
	const toIdx = order.indexOf(target);
	if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return l;
	order.splice(fromIdx, 1);
	order.splice(toIdx, 0, from);
	return { ...l, order };
}

const toggle = (list: Section[], s: Section): Section[] =>
	list.includes(s) ? list.filter((x) => x !== s) : [...list, s];

export function toggleHidden(l: Layout, s: Section): Layout {
	return { ...l, hidden: toggle(l.hidden, s) };
}

export function toggleHalf(l: Layout, s: Section): Layout {
	return setSpan(l, s, l.spans[s] === 6 ? 12 : 6);
}

// ---- work tasks (each task is a note) ----

/** A safe file name for a task note: no characters Obsidian links or paths choke on. */
export function taskFileName(title: string): string {
	const clean = title
		.replace(/[\\/:*?"<>|#^[\]]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 120)
		.trim();
	return clean || "Task";
}

/** Parse only timestamps with an explicit offset, never legacy date-only values. */
export function taskTimestamp(value: unknown): string {
	const d = value instanceof Date ? value :
		typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
			? new Date(value) : null;
	return d && Number.isFinite(d.getTime()) ? d.toISOString() : "";
}

export function buildTaskContent(t: { dashboardId: string; project: string; due: string; created: string; createdAt?: string }): string {
	const q = (v: string): string => JSON.stringify(v);
	return [
		"---",
		"work_task: true",
		`dashboard: ${q(t.dashboardId)}`,
		'status: "open"',
		`project: ${q(t.project)}`,
		`due: ${q(t.due)}`,
		`created: ${q(t.created)}`,
		...(t.createdAt ? [`created_at: ${q(t.createdAt)}`, `updated_at: ${q(t.createdAt)}`] : []),
		'done: ""',
		"---",
		"",
		"## Details",
		"",
		"",
	].join("\n");
}

/** Open tasks first by due date (no date last), then newest; done tasks by completion, newest first. */
export function sortTasks(tasks: WorkTask[], filter: TaskFilter): WorkTask[] {
	const list = tasks.filter((t) => (filter === "all" ? true : filter === "done" ? t.done : !t.done));
	return [...list].sort((a, b) => {
		if (a.done !== b.done) return a.done ? 1 : -1;
		if (a.done) return b.doneOn.localeCompare(a.doneOn) || (b.completedAt ?? "").localeCompare(a.completedAt ?? "") || a.title.localeCompare(b.title);
		const ad = a.due || "9999-99-99";
		const bd = b.due || "9999-99-99";
		return ad.localeCompare(bd) || b.created.localeCompare(a.created) || (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || a.title.localeCompare(b.title);
	});
}

// ---- CSV export ----

const csvCell = (v: string | number): string => {
	const s = String(v);
	return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const CSV_HEADER = ["date", "session", "start", "end", "duration_min", "project", "type", "task", "note", "edited"];

/** Every session as CSV (oldest first when the caller sorts that way). */
export function sessionsToCsv(
	sessions: Pick<Session, "start" | "end" | "session" | "subject" | "kind" | "task" | "note" | "edited">[]
): string {
	const lines = [CSV_HEADER.join(",")];
	for (const s of sessions) {
		lines.push(
			[
				dayKey(s.start),
				s.session,
				localStamp(s.start),
				s.end ? localStamp(s.end) : "",
				s.end ? minutesBetween(s.start, s.end) : "",
				s.subject,
				KIND_LABELS[s.kind],
				s.task,
				s.note,
				s.edited ? "true" : "false",
			]
				.map(csvCell)
				.join(",")
		);
	}
	return lines.join("\n") + "\n";
}
