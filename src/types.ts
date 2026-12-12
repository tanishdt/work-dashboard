/** What kind of work a session was. Self tasks are neither billable nor non-billable. */
export type WorkKind = "billable" | "nonbillable" | "self";
export const ALL_KINDS: WorkKind[] = ["billable", "nonbillable", "self"];
export const KIND_LABELS: Record<WorkKind, string> = {
	billable: "Billable",
	nonbillable: "Non-billable",
	self: "Self task",
};
/** Which sessions count towards a day's streak. */
export type StreakCounts = "all" | "billable" | "client";
export const STREAK_COUNTS_LABELS: Record<StreakCounts, string> = {
	all: "All work time",
	billable: "Billable time only",
	client: "Billable + non-billable (not self tasks)",
};

export interface Session {
	/** Vault path of the session note. */
	path: string;
	dashboardId: string;
	session: number;
	start: Date;
	/** null while the session is still running. */
	end: Date | null;
	/** Project or client. */
	subject: string;
	kind: WorkKind;
	/** Task type, e.g. Meeting, Development, Admin. */
	task: string;
	note: string;
	edited: boolean;
}

/** How the all-in-one dashboard is arranged (saved per dashboard). */
export interface Layout {
	order: Section[];
	hidden: Section[];
	/** Sections shown at half width on wide screens (side by side). */
	half: Section[];
	/** Width of each section on wide screens, in twelfths of the row (3, 4, 6, 8, 9 or 12). */
	spans: Record<Section, number>;
}

export interface DashboardInfo {
	id: string;
	name: string;
	/** Projects or clients. */
	subjects: string[];
	lastSubject: string;
	/** Task types (editable list). */
	tasks: string[];
	lastTask: string;
	lastKind: WorkKind;
	/** Which sessions count towards the streak. Default: all work time. */
	streakCounts?: StreakCounts;
	/** Weekends never break the streak. */
	skipWeekends?: boolean;
	/** Minutes needed in a day to count towards the streak. Falls back to the global setting. */
	streakMinMinutes?: number;
	/** Daily goal in minutes for this dashboard. Falls back to the global setting. */
	dailyGoalMinutes?: number;
	/** How much of the window the dashboard uses on wide screens (50 to 100). */
	widthPct?: number;
	/** Custom arrangement of the all-in-one dashboard. Missing = default layout. */
	layout?: Partial<Layout>;
}

export interface PluginSettings {
	rootFolder: string;
	/** 0 = Sunday, 1 = Monday */
	weekStart: 0 | 1;
	streakMinMinutes: number;
	/** Daily work goal in minutes. 0 turns the goal ring and goal line off. */
	dailyGoalMinutes: number;
	/** Default width of the dashboard as a percentage of the window (50 to 100). */
	dashboardWidthPct: number;
	dashboards: Record<string, DashboardInfo>;
	dataVersion: number;
}

/** A work task. Each one is a note in the vault, so details can be written inside it. */
export interface WorkTask {
	/** Vault path of the task note. */
	path: string;
	dashboardId: string;
	/** The note's file name without .md. */
	title: string;
	done: boolean;
	/** Project / client (optional). */
	project: string;
	/** YYYY-MM-DD or "". */
	due: string;
	/** Legacy YYYY-MM-DD or "". */
	created: string;
	/** Legacy completion day while done. */
	doneOn: string;
	/** UTC timestamps with clock time, or "" if the old note did not record one. */
	createdAt: string;
	updatedAt: string;
	completedAt: string;
}

export type TaskFilter = "open" | "done" | "all";

/** Click-to-filter state shared by all blocks of one dashboard (kept in memory only). */
export interface DashboardFilter {
	day: string | null; // YYYY-MM-DD
	subject: string | null;
	kind: WorkKind | null;
	task: string | null;
}

export type Section = "timer" | "stats" | "tasks" | "graph" | "subjects" | "split" | "heatmap" | "sessions" | "data";
export const ALL_SECTIONS: Section[] = ["timer", "stats", "tasks", "graph", "subjects", "split", "heatmap", "sessions", "data"];

export const CURRENT_DATA_VERSION = 1;
export const NO_SUBJECT = "No project";
export const NO_TASK = "No task type";

export const DEFAULT_SETTINGS: PluginSettings = {
	rootFolder: "Work Logs",
	weekStart: 1,
	streakMinMinutes: 240,
	dailyGoalMinutes: 360,
	dashboardWidthPct: 75,
	dashboards: {},
	dataVersion: CURRENT_DATA_VERSION,
};
