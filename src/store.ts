import { App, TAbstractFile, TFile, normalizePath } from "obsidian";
import type { PluginSettings, Session, WorkKind, WorkTask } from "./types";
import { ALL_KINDS } from "./types";
import { dayKey, localStamp, parseStamp, timeKey } from "./stats";
import {
	appendHistory,
	buildContent,
	buildTaskContent,
	taskFileName,
	taskTimestamp,
	EditInput,
	minutesBetween,
	nextSessionNumber,
	planEdit,
} from "./logic";

/**
 * Keeps every session note in memory so dashboards render instantly.
 * The notes in the vault are the single source of truth: this index is
 * rebuilt from their frontmatter whenever Obsidian starts.
 */
export class SessionStore {
	private sessions = new Map<string, Session>();
	private tasks = new Map<string, WorkTask>();

	constructor(
		private app: App,
		private getSettings: () => PluginSettings,
		private notify: () => void
	) {}

	// ---------- paths ----------

	rootPrefix(): string {
		return normalizePath(this.getSettings().rootFolder) + "/";
	}

	folderFor(dashId: string): string {
		return normalizePath(`${this.getSettings().rootFolder}/${dashId}`);
	}

	private inRoot(path: string): boolean {
		return path.startsWith(this.rootPrefix());
	}

	async ensureFolder(path: string): Promise<void> {
		const target = normalizePath(path);
		if (this.app.vault.getAbstractFileByPath(target)) return;
		let current = "";
		for (const part of target.split("/")) {
			current = current ? `${current}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(current)) {
				await this.app.vault.createFolder(current);
			}
		}
	}

	private fileFor(path: string): TFile | null {
		const f = this.app.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? f : null;
	}

	private freePath(folder: string, date: string, number: number): { path: string; number: number } {
		let n = number;
		let path = normalizePath(`${folder}/${date} Session ${n}.md`);
		while (this.app.vault.getAbstractFileByPath(path)) {
			n++;
			path = normalizePath(`${folder}/${date} Session ${n}.md`);
		}
		return { path, number: n };
	}

	// ---------- index ----------

	reindexAll(): void {
		this.sessions.clear();
		this.tasks.clear();
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (!this.inRoot(f.path)) continue;
			const s = this.parse(f);
			if (s) this.sessions.set(f.path, s);
			else {
				const t = this.parseTask(f);
				if (t) this.tasks.set(f.path, t);
			}
		}
		this.notify();
	}

	upsertFromCache(f: TFile): void {
		if (!this.inRoot(f.path)) return;
		const s = this.parse(f);
		if (s) this.sessions.set(f.path, s);
		else this.sessions.delete(f.path);
		const t = s ? null : this.parseTask(f);
		if (t) this.tasks.set(f.path, t);
		else this.tasks.delete(f.path);
		this.notify();
	}

	drop(path: string): void {
		const a = this.sessions.delete(path);
		const b = this.tasks.delete(path);
		if (a || b) this.notify();
	}

	private parseTask(f: TFile): WorkTask | null {
		const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
		if (!fm || fm.work_task !== true || typeof fm.dashboard !== "string" || !fm.dashboard) return null;
		const day = (v: unknown): string => {
			if (v instanceof Date) return dayKey(v);
			const m = typeof v === "string" ? v.trim().match(/^\d{4}-\d{2}-\d{2}/) : null;
			return m ? m[0] : "";
		};
		return {
			path: f.path,
			dashboardId: fm.dashboard,
			title: f.basename,
			done: String(fm.status ?? "").toLowerCase() === "done",
			project: fm.project ? String(fm.project) : "",
			due: day(fm.due),
			created: day(fm.created),
			doneOn: day(fm.done),
			createdAt: taskTimestamp(fm.created_at),
			updatedAt: taskTimestamp(fm.updated_at),
			completedAt: taskTimestamp(fm.completed_at),
		};
	}

	moved(file: TAbstractFile, oldPath: string): void {
		const task = this.tasks.get(oldPath);
		if (task) {
			this.tasks.delete(oldPath);
			task.path = file.path;
			task.title = file.name.replace(/\.md$/, "");
			this.tasks.set(file.path, task);
			this.notify();
			return;
		}
		const s = this.sessions.get(oldPath);
		if (s) {
			this.sessions.delete(oldPath);
			s.path = file.path;
			this.sessions.set(file.path, s);
			this.notify();
		} else if (file instanceof TFile) {
			this.upsertFromCache(file);
		}
	}

	private parse(f: TFile): Session | null {
		const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
		if (!fm || typeof fm.dashboard !== "string" || !fm.dashboard) return null;
		const start = parseStamp(fm.start);
		if (!start) return null;
		return {
			path: f.path,
			dashboardId: fm.dashboard,
			session: Number(fm.session) || 0,
			start,
			end: parseStamp(fm.end),
			subject: fm.project ? String(fm.project) : "",
			kind: ALL_KINDS.includes(fm.type) ? (fm.type as WorkKind) : "billable",
			task: fm.task ? String(fm.task) : "",
			note: fm.note ? String(fm.note) : "",
			edited: fm.edited === true,
		};
	}

	// ---------- queries ----------

	list(dashId: string): Session[] {
		return [...this.sessions.values()]
			.filter((s) => s.dashboardId === dashId)
			.sort((a, b) => b.start.getTime() - a.start.getTime());
	}

	getRunning(dashId: string): Session | null {
		return this.list(dashId).find((s) => !s.end) ?? null;
	}

	allRunning(): Session[] {
		return [...this.sessions.values()]
			.filter((s) => !s.end)
			.sort((a, b) => b.start.getTime() - a.start.getTime());
	}

	nextNumber(dashId: string, date: string): number {
		return nextSessionNumber(this.list(dashId), date);
	}

	// ---------- tasks ----------

	listTasks(dashId: string): WorkTask[] {
		return [...this.tasks.values()].filter((t) => t.dashboardId === dashId);
	}

	taskFolder(dashId: string): string {
		return normalizePath(`${this.folderFor(dashId)}/Tasks`);
	}

	async addTask(dashId: string, title: string, project: string, due: string): Promise<WorkTask> {
		const folder = this.taskFolder(dashId);
		await this.ensureFolder(folder);
		const base = taskFileName(title);
		let path = normalizePath(`${folder}/${base}.md`);
		let n = 2;
		while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${folder}/${base} ${n++}.md`);
		const now = new Date();
		const created = dayKey(now), createdAt = now.toISOString();
		await this.app.vault.create(path, buildTaskContent({ dashboardId: dashId, project, due, created, createdAt }));
		const task: WorkTask = {
			path,
			dashboardId: dashId,
			title: path.slice(folder.length + 1).replace(/\.md$/, ""),
			done: false,
			project,
			due,
			created,
			doneOn: "",
			createdAt,
			updatedAt: createdAt,
			completedAt: "",
		};
		this.tasks.set(path, task);
		this.notify();
		return task;
	}

	async setTaskDone(t: WorkTask, done: boolean): Promise<void> {
		const file = this.fileFor(t.path);
		if (!file) throw new Error("Task note not found");
		const now = new Date();
		const today = dayKey(now), updatedAt = now.toISOString();
		const doneOn = done ? today : "";
		let changed = false;
		await this.app.fileManager.processFrontMatter(file, (fm) => {
			if ((String(fm.status ?? "").toLowerCase() === "done") === done) return;
			fm.status = done ? "done" : "open";
			fm.done = doneOn;
			fm.updated_at = updatedAt;
			if (done) fm.completed_at = updatedAt;
			changed = true;
		});
		if (changed) {
			const update = { done, doneOn, updatedAt, ...(done ? { completedAt: updatedAt } : {}) };
			Object.assign(t, update);
			const current = this.tasks.get(file.path);
			if (current) Object.assign(current, update);
			this.notify();
		}
	}

	async removeTask(t: WorkTask): Promise<void> {
		const file = this.fileFor(t.path);
		if (file) await this.app.fileManager.trashFile(file);
		this.tasks.delete(t.path);
		this.notify();
	}

	// ---------- changes ----------

	async start(dashId: string, subject: string, kind: WorkKind, task: string, note: string): Promise<Session> {
		const now = new Date();
		const date = dayKey(now);
		const folder = this.folderFor(dashId);
		await this.ensureFolder(folder);
		const { path, number } = this.freePath(folder, date, this.nextNumber(dashId, date));
		const data: Omit<Session, "path"> = {
			dashboardId: dashId,
			session: number,
			start: now,
			end: null,
			subject,
			kind,
			task,
			note,
			edited: false,
		};
		await this.app.vault.create(path, buildContent(data));
		const session: Session = { ...data, path };
		this.sessions.set(path, session);
		this.notify();
		return session;
	}

	async stop(s: Session, end: Date): Promise<void> {
		const file = this.fileFor(s.path);
		if (!file) throw new Error("Session note not found");
		await this.app.fileManager.processFrontMatter(file, (fm) => {
			fm.end = localStamp(end);
			fm.duration = minutesBetween(s.start, end);
		});
		s.end = end;
		this.notify();
	}

	/** Returns false when nothing changed. */
	async edit(s: Session, input: EditInput): Promise<boolean> {
		const file = this.fileFor(s.path);
		if (!file) throw new Error("Session note not found");
		const plan = planEdit(s, input);
		if (plan.changes.length === 0) return false;

		let number = s.session;
		let path = s.path;
		if (plan.dateChanged) {
			const others = this.list(s.dashboardId).filter((x) => x.path !== s.path);
			const wanted = nextSessionNumber(others, dayKey(plan.start));
			const free = this.freePath(this.folderFor(s.dashboardId), dayKey(plan.start), wanted);
			number = free.number;
			path = free.path;
			await this.app.fileManager.renameFile(file, path);
			plan.changes.push(`session: ${s.session} → ${number}`);
		}

		await this.app.fileManager.processFrontMatter(file, (fm) => {
			fm.session = number;
			fm.date = dayKey(plan.start);
			fm.start = localStamp(plan.start);
			fm.end = plan.end ? localStamp(plan.end) : "";
			fm.duration = plan.end ? minutesBetween(plan.start, plan.end) : "";
			fm.project = plan.subject;
			fm.type = plan.kind;
			fm.task = plan.task;
			fm.note = plan.note;
			fm.edited = true;
		});

		const now = new Date();
		const line = `- ${dayKey(now)} ${timeKey(now)} — ${plan.changes.join("; ")}`;
		await this.app.vault.process(file, (data) => appendHistory(data, line));

		this.sessions.delete(s.path);
		this.sessions.set(path, {
			path,
			dashboardId: s.dashboardId,
			session: number,
			start: plan.start,
			end: plan.end,
			subject: plan.subject,
			kind: plan.kind,
			task: plan.task,
			note: plan.note,
			edited: true,
		});
		this.notify();
		return true;
	}

	async remove(s: Session): Promise<void> {
		const file = this.fileFor(s.path);
		if (file) await this.app.fileManager.trashFile(file);
		this.sessions.delete(s.path);
		this.notify();
	}
}
