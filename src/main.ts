import {
	MarkdownPostProcessorContext,
	MarkdownView,
	Notice,
	Platform,
	Plugin,
	TFile,
	normalizePath,
} from "obsidian";
import {
	ALL_SECTIONS,
	CURRENT_DATA_VERSION,
	DEFAULT_SETTINGS,
	DashboardFilter,
	DashboardInfo,
	Layout,
	PluginSettings,
	Section,
	Session,
	StreakCounts,
	WorkKind,
} from "./types";
import { SessionStore } from "./store";
import { DashboardBlock } from "./ui";
import { DashboardPicker, EditSessionModal, PromptModal } from "./modals";
import { WorkSettingTab } from "./settings";
import { formatClock } from "./stats";
import {
	EditInput,
	blockText,
	convertToCustom,
	customLayout,
	findMissing,
	parseId,
	resolveLayout,
	slugify,
} from "./logic";

export default class WorkDashboardPlugin extends Plugin {
	settings!: PluginSettings;
	store!: SessionStore;
	private listeners = new Set<() => void>();
	private statusEl: HTMLElement | null = null;
	private indexedOnce = false;
	private filters: Record<string, DashboardFilter> = {};

	async onload(): Promise<void> {
		await this.loadSettings();
		this.store = new SessionStore(
			this.app,
			() => this.settings,
			() => this.refresh()
		);

		this.addSettingTab(new WorkSettingTab(this.app, this));

		// lets the Page preview core plugin show a popup when hovering a task (no Ctrl needed by default)
		this.registerHoverLinkSource("work-dashboard", { display: "Work Dashboard tasks", defaultMod: false });

		// Option A: one block that draws the whole dashboard (updates with the plugin).
		this.registerMarkdownCodeBlockProcessor("work-dashboard", (src, el, ctx) =>
			this.mount(src, el, ctx, ALL_SECTIONS, true)
		);
		// Option B: separate blocks for people who want their own layout.
		for (const sec of ALL_SECTIONS) {
			this.registerMarkdownCodeBlockProcessor(`work-${sec}`, (src, el, ctx) =>
				this.mount(src, el, ctx, [sec])
			);
		}

		this.addCommand({
			id: "create-dashboard",
			name: "Create work dashboard",
			callback: () => this.createDashboardFlow(),
		});
		this.addCommand({
			id: "toggle-session",
			name: "Start or stop work session",
			callback: () =>
				this.pickDashboard((d) => {
					const running = this.store.getRunning(d.id);
					if (running) void this.stopSession(running);
					else void this.startSession(d.id, d.lastSubject, d.lastKind, d.lastTask, "");
				}),
		});
		this.addCommand({
			id: "add-task",
			name: "Add work task",
			callback: () =>
				this.pickDashboard((d) => {
					new PromptModal(this.app, "Add work task", "What needs doing?", "", "Add", (title) => {
						void this.addTask(d.id, title, "", "");
					}).open();
				}),
		});
		this.addCommand({
			id: "convert-to-custom",
			name: "Convert dashboard to custom blocks",
			callback: () => void this.convertActiveNote(),
		});
		this.addCommand({
			id: "update-custom",
			name: "Update custom dashboard (add missing blocks)",
			callback: () => void this.updateActiveNote(),
		});

		this.app.workspace.onLayoutReady(() => {
			this.store.reindexAll();
			this.registerEvent(
				this.app.metadataCache.on("changed", (f) => this.store.upsertFromCache(f))
			);
			this.registerEvent(
				this.app.metadataCache.on("resolved", () => {
					if (this.indexedOnce) return;
					this.indexedOnce = true;
					this.store.reindexAll();
				})
			);
			this.registerEvent(this.app.vault.on("delete", (f) => this.store.drop(f.path)));
			this.registerEvent(this.app.vault.on("rename", (f, old) => this.store.moved(f, old)));
		});

		if (Platform.isDesktop) {
			this.statusEl = this.addStatusBarItem();
			this.statusEl.addClass("wd-status");
			this.registerInterval(window.setInterval(() => this.updateStatus(), 1000));
			this.onRefresh(() => this.updateStatus());
			this.updateStatus();
		}
	}

	onunload(): void {
		this.listeners.clear();
	}

	// ---------- settings ----------

	async loadSettings(): Promise<void> {
		const saved = (await this.loadData()) as Partial<PluginSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
		this.settings.dashboards = { ...(saved?.dashboards ?? {}) };
		for (const d of Object.values(this.settings.dashboards)) {
			d.subjects = d.subjects ?? [];
			d.lastSubject = d.lastSubject ?? "";
			d.tasks = d.tasks ?? [];
			d.lastTask = d.lastTask ?? "";
			d.lastKind = d.lastKind ?? "billable";
		}
		this.migrate();
	}

	/** Place for future data migrations. Never deletes or rewrites session notes silently. */
	private migrate(): void {
		if (this.settings.dataVersion < CURRENT_DATA_VERSION) {
			this.settings.dataVersion = CURRENT_DATA_VERSION;
			void this.saveSettings();
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	// ---------- layout of the all-in-one dashboard ----------

	getLayout(dashId: string): Layout {
		return resolveLayout(this.getDashboard(dashId).layout);
	}

	async updateLayout(dashId: string, fn: (l: Layout) => Layout): Promise<void> {
		this.getDashboard(dashId).layout = fn(this.getLayout(dashId));
		await this.saveSettings();
		this.refresh();
	}

	async resetLayout(dashId: string): Promise<void> {
		delete this.getDashboard(dashId).layout;
		await this.saveSettings();
		this.refresh();
	}

	// ---------- click-to-filter (shared by every block of a dashboard) ----------

	getFilter(id: string): DashboardFilter {
		return this.filters[id] ?? { day: null, subject: null, kind: null, task: null };
	}

	setFilter(id: string, patch: Partial<DashboardFilter>): void {
		this.filters[id] = { ...this.getFilter(id), ...patch };
		this.refresh();
	}

	// ---------- refresh plumbing ----------

	onRefresh(cb: () => void): () => void {
		this.listeners.add(cb);
		return () => {
			this.listeners.delete(cb);
		};
	}

	refresh(): void {
		for (const cb of [...this.listeners]) cb();
	}

	private updateStatus(): void {
		if (!this.statusEl) return;
		const running = this.store.allRunning()[0];
		if (!running) {
			this.statusEl.style.display = "none";
			return;
		}
		const dash = this.settings.dashboards[running.dashboardId];
		this.statusEl.style.display = "";
		this.statusEl.setText(
			`● ${running.subject || dash?.name || "Work"} ${formatClock(Date.now() - running.start.getTime())}`
		);
	}

	// ---------- dashboards ----------

	private mount(
		src: string,
		el: HTMLElement,
		ctx: MarkdownPostProcessorContext,
		sections: Section[],
		full = false
	): void {
		const id = parseId(src);
		if (!id) {
			el.createDiv({
				cls: "wd-empty",
				text: "Work Dashboard: this block has no dashboard id. Run the command “Create work dashboard”.",
			});
			return;
		}
		this.getDashboard(id);
		ctx.addChild(new DashboardBlock(el, this, id, sections, full));
	}

	/** Returns the dashboard, registering it on first sight (e.g. a note copied from another vault). */
	getDashboard(id: string): DashboardInfo {
		let d = this.settings.dashboards[id];
		if (!d) {
			d = { id, name: id, subjects: [], lastSubject: "", tasks: [], lastTask: "", lastKind: "billable" };
			this.settings.dashboards[id] = d;
			void this.saveSettings();
		}
		return d;
	}

	async forgetDashboard(id: string): Promise<void> {
		delete this.settings.dashboards[id];
		await this.saveSettings();
		this.refresh();
	}

	async ensureSubject(dashId: string, subject: string): Promise<void> {
		const name = subject.trim();
		const d = this.getDashboard(dashId);
		if (!name || d.subjects.some((s) => s.toLowerCase() === name.toLowerCase())) return;
		d.subjects.push(name);
		await this.saveSettings();
		this.refresh();
	}

	async ensureTask(dashId: string, task: string): Promise<void> {
		const name = task.trim();
		const d = this.getDashboard(dashId);
		if (!name || d.tasks.some((s) => s.toLowerCase() === name.toLowerCase())) return;
		d.tasks.push(name);
		await this.saveSettings();
		this.refresh();
	}

	async removeTask(dashId: string, task: string): Promise<void> {
		const d = this.getDashboard(dashId);
		d.tasks = d.tasks.filter((s) => s !== task);
		if (d.lastTask === task) d.lastTask = "";
		await this.saveSettings();
		this.refresh();
	}

	streakCounts(dashId: string): StreakCounts {
		return this.settings.dashboards[dashId]?.streakCounts ?? "all";
	}

	skipWeekends(dashId: string): boolean {
		return this.settings.dashboards[dashId]?.skipWeekends ?? false;
	}

	async setStreakOptions(dashId: string, minutes: number, counts: StreakCounts, skipWeekends: boolean): Promise<void> {
		if (!Number.isFinite(minutes) || minutes < 1) {
			new Notice("Enter a whole number of minutes, 1 or more.");
			return;
		}
		const d = this.getDashboard(dashId);
		d.streakMinMinutes = Math.round(minutes);
		d.streakCounts = counts;
		d.skipWeekends = skipWeekends;
		await this.saveSettings();
		this.refresh();
	}

	/** Streak threshold for one dashboard: its own value, or the global default. */
	streakMinutes(dashId: string): number {
		return this.settings.dashboards[dashId]?.streakMinMinutes ?? this.settings.streakMinMinutes;
	}

	async setStreakMinutes(dashId: string, minutes: number): Promise<void> {
		if (!Number.isFinite(minutes) || minutes < 1) {
			new Notice("Enter a whole number of minutes, 1 or more.");
			return;
		}
		this.getDashboard(dashId).streakMinMinutes = Math.round(minutes);
		await this.saveSettings();
		this.refresh();
	}

	/** Daily goal for one dashboard: its own value, or the global default. */
	goalMinutes(dashId: string): number {
		return this.settings.dashboards[dashId]?.dailyGoalMinutes ?? this.settings.dailyGoalMinutes;
	}

	async setGoalMinutes(dashId: string, minutes: number): Promise<void> {
		if (!Number.isFinite(minutes) || minutes < 0) {
			new Notice("Enter a whole number of minutes (0 turns the goal off).");
			return;
		}
		this.getDashboard(dashId).dailyGoalMinutes = Math.round(minutes);
		await this.saveSettings();
		this.refresh();
	}

	/** How much of the window the dashboard uses on wide screens. */
	widthPct(dashId: string): number {
		const v = this.settings.dashboards[dashId]?.widthPct ?? this.settings.dashboardWidthPct;
		return Math.min(100, Math.max(50, Math.round(v)));
	}

	async setWidthPct(dashId: string, pct: number): Promise<void> {
		this.getDashboard(dashId).widthPct = Math.min(100, Math.max(50, Math.round(pct)));
		await this.saveSettings();
		this.refresh();
	}

	async removeSubject(dashId: string, subject: string): Promise<void> {
		const d = this.getDashboard(dashId);
		d.subjects = d.subjects.filter((s) => s !== subject);
		if (d.lastSubject === subject) d.lastSubject = "";
		await this.saveSettings();
		this.refresh();
	}

	// ---------- sessions ----------

	async startSession(dashId: string, subject: string, kind: WorkKind, task: string, note: string): Promise<void> {
		if (this.store.getRunning(dashId)) {
			new Notice("A session is already running on this dashboard.");
			return;
		}
		try {
			const d = this.getDashboard(dashId);
			await this.ensureSubject(dashId, subject);
			await this.ensureTask(dashId, task);
			d.lastSubject = subject.trim();
			d.lastTask = task.trim();
			d.lastKind = kind;
			await this.saveSettings();
			await this.store.start(dashId, subject.trim(), kind, task.trim(), note.trim());
		} catch (e) {
			console.error(e);
			new Notice("Could not start the session: " + (e as Error).message);
		}
	}

	async stopSession(s: Session): Promise<void> {
		const hours = (Date.now() - s.start.getTime()) / 3.6e6;
		if (hours >= 12) {
			new Notice("This session has been running a long time. Set when it really ended.");
			new EditSessionModal(this.app, this, s, { mustSetEnd: true }).open();
			return;
		}
		try {
			await this.store.stop(s, new Date());
		} catch (e) {
			console.error(e);
			new Notice("Could not stop the session: " + (e as Error).message);
		}
	}

	async addTask(dashId: string, title: string, project: string, due: string): Promise<void> {
		try {
			await this.ensureSubject(dashId, project);
			await this.store.addTask(dashId, title, project, due);
		} catch (e) {
			console.error(e);
			new Notice("Could not add the task: " + (e as Error).message);
		}
	}

	/** Opens a task note, in a new tab by default. */
	async openTask(t: { path: string }, newTab = true): Promise<void> {
		const f = this.app.vault.getAbstractFileByPath(t.path);
		if (!(f instanceof TFile)) {
			new Notice("That task note no longer exists.");
			return;
		}
		await this.app.workspace.getLeaf(newTab ? "tab" : false).openFile(f);
	}

	async applyEdit(s: Session, input: EditInput): Promise<boolean> {
		await this.ensureSubject(s.dashboardId, input.subject);
		await this.ensureTask(s.dashboardId, input.task);
		return this.store.edit(s, input);
	}

	private pickDashboard(run: (d: DashboardInfo) => void): void {
		const list = Object.values(this.settings.dashboards);
		if (list.length === 0) {
			new Notice("No work dashboards yet. Run “Create work dashboard” first.");
		} else if (list.length === 1) {
			run(list[0]);
		} else {
			new DashboardPicker(this.app, list, run).open();
		}
	}

	// ---------- commands ----------

	private createDashboardFlow(): void {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const suggested = view?.file ? view.file.basename : "Work Dashboard";
		new PromptModal(this.app, "Create work dashboard", "Dashboard name", suggested, "Create", (name) => {
			void this.createDashboard(name);
		}).open();
	}

	private async createDashboard(name: string): Promise<void> {
		try {
			let id = slugify(name);
			let n = 2;
			const base = id;
			while (this.settings.dashboards[id]) id = `${base}-${n++}`;
			this.settings.dashboards[id] = { id, name, subjects: [], lastSubject: "", tasks: [], lastTask: "", lastKind: "billable" };
			await this.saveSettings();
			await this.store.ensureFolder(this.store.folderFor(id));

			const block = blockText("work-dashboard", id) + "\n";
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (view?.file) {
				if (view.getMode() === "source") view.editor.replaceSelection(block);
				else await this.app.vault.append(view.file, "\n" + block);
			} else {
				const path = await this.freeNotePath(name);
				const file = await this.app.vault.create(path, block);
				await this.app.workspace.getLeaf(false).openFile(file);
			}
			this.refresh();
			new Notice(`Work dashboard “${name}” created.`);
		} catch (e) {
			console.error(e);
			new Notice("Could not create the dashboard: " + (e as Error).message);
		}
	}

	private async freeNotePath(name: string): Promise<string> {
		const clean = name.replace(/[\\/:*?"<>|#^[\]]/g, "").trim() || "Work Dashboard";
		let path = normalizePath(`${clean}.md`);
		let i = 2;
		while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${clean} ${i++}.md`);
		return path;
	}

	private activeNote(): TFile | null {
		const f = this.app.workspace.getActiveFile();
		if (!f || f.extension !== "md") {
			new Notice("Open the dashboard note first.");
			return null;
		}
		return f;
	}

	private async convertActiveNote(): Promise<void> {
		const file = this.activeNote();
		if (!file) return;
		let count = 0;
		await this.app.vault.process(file, (text) => {
			const r = convertToCustom(text);
			count = r.count;
			return r.text;
		});
		new Notice(
			count
				? "Converted to custom blocks. You can now rearrange them."
				: "No work-dashboard block found in this note."
		);
	}

	private async updateActiveNote(): Promise<void> {
		const file = this.activeNote();
		if (!file) return;
		let added = 0;
		await this.app.vault.process(file, (text) => {
			const missing = findMissing(text);
			if (missing.length === 0) return text;
			let out = text.replace(/\s*$/, "") + "\n";
			for (const m of missing) {
				added += m.missing.length;
				out += "\n" + customLayout(m.id, m.missing);
			}
			return out;
		});
		new Notice(
			added ? `Added ${added} new block${added === 1 ? "" : "s"} at the end of the note.` : "Already up to date."
		);
	}
}
