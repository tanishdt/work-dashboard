import { App, Component, FuzzySuggestModal, getFrontMatterInfo, MarkdownRenderer, Modal, Notice, Setting, TFile, setIcon } from "obsidian";
import type WorkDashboardPlugin from "./main";
import type { DashboardInfo, Session, StreakCounts, WorkKind, WorkTask } from "./types";
import { dayKey, formatDuration, sessionMs, timeKey } from "./stats";
import { sessionsToCsv } from "./logic";
import { ALL_KINDS, KIND_LABELS, NO_SUBJECT, NO_TASK, STREAK_COUNTS_LABELS } from "./types";

export class PromptModal extends Modal {
	constructor(
		app: App,
		private heading: string,
		private placeholder: string,
		private initial: string,
		private cta: string,
		private onSubmit: (value: string) => void
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.heading);
		let value = this.initial;
		const input = this.contentEl.createEl("input", { type: "text", cls: "wd-input" });
		input.value = this.initial;
		input.placeholder = this.placeholder;
		input.addEventListener("input", () => (value = input.value));
		const submit = () => {
			const v = value.trim();
			if (!v) return;
			this.close();
			this.onSubmit(v);
		};
		input.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				submit();
			}
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(this.cta).setCta().onClick(submit))
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
		window.setTimeout(() => input.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class ConfirmModal extends Modal {
	constructor(
		app: App,
		private heading: string,
		private message: string,
		private cta: string,
		private onConfirm: () => void
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.heading);
		this.contentEl.createEl("p", { text: this.message });
		new Setting(this.contentEl)
			.addButton((b) =>
				b
					.setButtonText(this.cta)
					.setWarning()
					.onClick(() => {
						this.close();
						this.onConfirm();
					})
			)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Show task metadata and the current note body without leaving the dashboard. */
export class TaskDetailsModal extends Modal {
	private markdown: Component | null = null;

	constructor(private plugin: WorkDashboardPlugin, private task: WorkTask) {
		super(plugin.app);
	}

	onOpen(): void {
		const t = this.task;
		this.titleEl.setText(t.title);
		this.contentEl.addClass("wd-task-details");
		const file = this.app.vault.getAbstractFileByPath(t.path);
		const format = (stamp: string, oldDay = ""): string =>
			stamp ? new Date(stamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }) :
				oldDay ? `${oldDay} · time not recorded` : "Not recorded";
		const meta = this.contentEl.createEl("dl", { cls: "wd-task-details-meta" });
		const row = (label: string, value: string) => {
			meta.createEl("dt", { text: label });
			meta.createEl("dd", { text: value });
		};
		row("Status", t.done ? "Done" : "Open");
		row("Project", t.project || "No project");
		row("Due date", t.due || "No due date");
		row("Created", format(t.createdAt, t.created));
		row("Last dashboard update", format(t.updatedAt));
		row(t.done ? "Completed" : "Last completed", format(t.completedAt, t.doneOn));
		if (file instanceof TFile && file.stat.mtime > 0 && Number.isFinite(file.stat.mtime)) {
			row("Note last modified", format(new Date(file.stat.mtime).toISOString()));
		}
		this.contentEl.createEl("h3", { text: "Task note" });
		const preview = this.contentEl.createDiv({ cls: "wd-task-details-note", text: "Loading note…" });
		const a = new Setting(this.contentEl).addButton((b) => b.setButtonText("Close").onClick(() => this.close()));
		if (file instanceof TFile) {
			a.addButton((b) => b.setButtonText("Open note").setCta().onClick(() => {
				this.close();
				void this.plugin.openTask(t, true);
			}));
			const renderer = new Component();
			renderer.load();
			this.markdown = renderer;
			void this.loadNote(file, preview, renderer);
		} else {
			preview.setText("Task note not found.");
		}
	}

	private async loadNote(file: TFile, preview: HTMLElement, renderer: Component): Promise<void> {
		try {
			const raw = await this.app.vault.cachedRead(file);
			if (this.markdown !== renderer) return;
			const text = raw.slice(getFrontMatterInfo(raw).contentStart).trim();
			if (!text || text === "## Details") return preview.setText("No notes yet.");
			preview.empty();
			// A task note may contain a dashboard snippet. Show the code in this
			// preview rather than mounting an interactive dashboard inside its modal.
			const markdown = text.replace(/^([ >\t]*(?:`{3,}|~{3,}))work-(?:dashboard|timer|stats|tasks|graph|subjects|split|heatmap|sessions|data)(?=[ \t]*$)/gm, "$1");
			await MarkdownRenderer.render(this.app, markdown, preview, file.path, renderer);
		} catch {
			if (this.markdown === renderer) preview.setText("Couldn't preview the task note.");
		}
	}

	onClose(): void {
		this.markdown?.unload();
		this.markdown = null;
		this.contentEl.empty();
	}
}

/** Add and remove the entries of an editable list: projects/clients or task types. */
export class SubjectsModal extends Modal {
	constructor(
		app: App,
		private plugin: WorkDashboardPlugin,
		private dashId: string,
		private which: "projects" | "tasks" = "projects"
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.which === "projects" ? "Projects and clients" : "Task types");
		this.draw();
	}

	private draw(): void {
		const el = this.contentEl;
		el.empty();
		const dash = this.plugin.getDashboard(this.dashId);
		const projects = this.which === "projects";
		const list = projects ? dash.subjects : dash.tasks;
		el.createEl("p", {
			cls: "setting-item-description",
			text: `These appear in the ${projects ? "project" : "task type"} dropdown. Removing one does not change past sessions.`,
		});
		if (list.length === 0) el.createEl("p", { text: projects ? "No projects yet." : "No task types yet." });
		for (const item of list) {
			new Setting(el).setName(item).addExtraButton((b) =>
				b
					.setIcon("trash-2")
					.setTooltip("Remove")
					.onClick(async () => {
						if (projects) await this.plugin.removeSubject(this.dashId, item);
						else await this.plugin.removeTask(this.dashId, item);
						this.draw();
					})
			);
		}
		let value = "";
		const add = async () => {
			const v = value.trim();
			if (!v) return;
			if (projects) await this.plugin.ensureSubject(this.dashId, v);
			else await this.plugin.ensureTask(this.dashId, v);
			this.draw();
		};
		new Setting(el)
			.addText((t) => {
				t.setPlaceholder(projects ? "New project or client" : "New task type");
				t.onChange((v) => (value = v));
				t.inputEl.addEventListener("keydown", (e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						void add();
					}
				});
			})
			.addButton((b) => b.setButtonText("Add").setCta().onClick(() => void add()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class EditSessionModal extends Modal {
	constructor(
		app: App,
		private plugin: WorkDashboardPlugin,
		private session: Session,
		private opts: { mustSetEnd?: boolean } = {}
	) {
		super(app);
	}

	onOpen(): void {
		const s = this.session;
		this.titleEl.setText(`Edit Session ${s.session}`);
		const el = this.contentEl;

		let date = dayKey(s.start);
		let startTime = timeKey(s.start);
		let endTime = s.end && !this.opts.mustSetEnd ? timeKey(s.end) : "";
		let subject = s.subject;
		let kind: WorkKind = s.kind;
		let task = s.task;
		let note = s.note;

		if (this.opts.mustSetEnd) {
			el.createEl("p", {
				cls: "wd-warn",
				text: "This session has been running for a long time. Set the time it really ended.",
			});
		}
		el.createEl("p", {
			cls: "setting-item-description",
			text: "Changes are saved with a note in the session that records what it was before.",
		});

		new Setting(el).setName("Date").addText((t) => {
			t.inputEl.type = "date";
			t.setValue(date).onChange((v) => (date = v));
		});
		new Setting(el).setName("Start").addText((t) => {
			t.inputEl.type = "time";
			t.setValue(startTime).onChange((v) => (startTime = v));
		});
		new Setting(el)
			.setName("End")
			.setDesc(
				this.opts.mustSetEnd
					? "Required."
					: "Leave empty to keep the session running. If earlier than the start, it ends the next day."
			)
			.addText((t) => {
				t.inputEl.type = "time";
				t.setValue(endTime).onChange((v) => (endTime = v));
			});

		const dash = this.plugin.getDashboard(s.dashboardId);
		const uid = Math.random().toString(36).slice(2);
		new Setting(el).setName("Project / client").addText((t) => {
			t.setValue(subject).onChange((v) => (subject = v));
			t.inputEl.setAttribute("list", "wd-projects-" + uid);
			const dl = el.createEl("datalist");
			dl.id = "wd-projects-" + uid;
			for (const sub of dash.subjects) dl.createEl("option", { value: sub });
		});
		new Setting(el).setName("Type").addDropdown((d) => {
			for (const k of ALL_KINDS) d.addOption(k, KIND_LABELS[k]);
			d.setValue(kind).onChange((v) => (kind = v as WorkKind));
		});
		new Setting(el).setName("Task type").addText((t) => {
			t.setValue(task).onChange((v) => (task = v));
			t.inputEl.setAttribute("list", "wd-tasks-" + uid);
			const dl = el.createEl("datalist");
			dl.id = "wd-tasks-" + uid;
			for (const x of dash.tasks) dl.createEl("option", { value: x });
		});
		new Setting(el).setName("Note").addText((t) => {
			t.setValue(note).onChange((v) => (note = v));
		});

		const save = async () => {
			if (!date || !startTime) {
				new Notice("Date and start time are required.");
				return;
			}
			if (this.opts.mustSetEnd && !endTime) {
				new Notice("Set an end time to stop this session.");
				return;
			}
			if (endTime && endTime === startTime) {
				new Notice("End time must be different from the start time.");
				return;
			}
			try {
				const changed = await this.plugin.applyEdit(s, {
					date,
					startTime,
					endTime,
					subject: subject.trim(),
					kind,
					task: task.trim(),
					note: note.trim(),
				});
				new Notice(changed ? "Session updated." : "Nothing changed.");
				this.close();
			} catch (e) {
				console.error(e);
				new Notice("Could not save: " + (e as Error).message);
			}
		};

		new Setting(el)
			.addButton((b) => b.setButtonText("Save").setCta().onClick(() => void save()))
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class DashboardPicker extends FuzzySuggestModal<DashboardInfo> {
	constructor(app: App, private items: DashboardInfo[], private onPick: (d: DashboardInfo) => void) {
		super(app);
		this.setPlaceholder("Choose a work dashboard");
	}

	getItems(): DashboardInfo[] {
		return this.items;
	}

	getItemText(item: DashboardInfo): string {
		return item.name;
	}

	onChooseItem(item: DashboardInfo): void {
		this.onPick(item);
	}
}

type SortKey = "date" | "session" | "duration" | "subject" | "kind" | "task";

/** Every session of one dashboard in a searchable, sortable table, with CSV export. */
export class DataModal extends Modal {
	private query = "";
	private sortKey: SortKey = "date";
	private asc = false;

	constructor(app: App, private plugin: WorkDashboardPlugin, private dashId: string) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass("wd-data-modal");
		this.render();
	}

	private rows(): Session[] {
		const now = new Date();
		const q = this.query.trim().toLowerCase();
		let list = this.plugin.store.list(this.dashId);
		if (q) {
			list = list.filter((s) =>
				[dayKey(s.start), s.subject, KIND_LABELS[s.kind], s.task, s.note, `session ${s.session}`].join(" ").toLowerCase().includes(q)
			);
		}
		const dir = this.asc ? 1 : -1;
		const key = this.sortKey;
		return [...list].sort((a, b) => {
			let r = 0;
			if (key === "date") r = a.start.getTime() - b.start.getTime();
			else if (key === "session") r = a.session - b.session || a.start.getTime() - b.start.getTime();
			else if (key === "duration") r = sessionMs(a, now) - sessionMs(b, now);
			else if (key === "kind") r = KIND_LABELS[a.kind].localeCompare(KIND_LABELS[b.kind]);
			else if (key === "task") r = (a.task || NO_TASK).localeCompare(b.task || NO_TASK);
			else r = (a.subject || NO_SUBJECT).localeCompare(b.subject || NO_SUBJECT);
			return r * dir;
		});
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const dash = this.plugin.getDashboard(this.dashId);
		const now = new Date();
		const rows = this.rows();
		const total = rows.reduce((n, s) => n + sessionMs(s, now), 0);

		contentEl.createEl("h2", { text: `${dash.name}: all data` });

		const bar = contentEl.createDiv("wd-data-bar");
		const search = bar.createEl("input", { type: "text", cls: "wd-data-search" });
		search.placeholder = "Search date, project, type, task or note";
		search.value = this.query;
		search.addEventListener("input", () => {
			this.query = search.value;
			this.renderTable(table, foot);
		});
		const copy = bar.createEl("button", { text: "Copy CSV" });
		copy.addEventListener("click", () => {
			void navigator.clipboard.writeText(sessionsToCsv(this.rows())).then(
				() => new Notice("CSV copied to the clipboard."),
				() => new Notice("Could not copy. Use Save CSV instead.")
			);
		});
		const save = bar.createEl("button", { cls: "mod-cta", text: "Save CSV to vault" });
		save.addEventListener("click", () => void this.saveCsv());

		const wrap = contentEl.createDiv("wd-data-wrap");
		const table = wrap.createEl("table", { cls: "wd-data-table" });
		const foot = contentEl.createDiv("wd-data-foot");
		this.renderTable(table, foot);
		void total;
	}

	private renderTable(table: HTMLElement, foot: HTMLElement): void {
		table.empty();
		foot.empty();
		const now = new Date();
		const rows = this.rows();
		const head = table.createEl("thead").createEl("tr");
		const cols: [string, SortKey | null][] = [
			["Date", "date"],
			["#", "session"],
			["Start", null],
			["End", null],
			["Duration", "duration"],
			["Project", "subject"],
			["Type", "kind"],
			["Task", "task"],
			["Note", null],
		];
		for (const [label, key] of cols) {
			const th = head.createEl("th", { text: label });
			if (!key) continue;
			th.addClass("is-sortable");
			if (this.sortKey === key) th.setText(label + (this.asc ? " ▲" : " ▼"));
			th.addEventListener("click", () => {
				if (this.sortKey === key) this.asc = !this.asc;
				else {
					this.sortKey = key;
					this.asc = key === "subject" || key === "kind" || key === "task";
				}
				this.render();
			});
		}
		const body = table.createEl("tbody");
		for (const s of rows) {
			const tr = body.createEl("tr");
			tr.createEl("td", { text: dayKey(s.start) });
			tr.createEl("td", { text: String(s.session) });
			tr.createEl("td", { text: timeKey(s.start) });
			tr.createEl("td", { text: s.end ? timeKey(s.end) : "running" });
			tr.createEl("td", { text: formatDuration(sessionMs(s, now)) });
			tr.createEl("td", { text: s.subject || NO_SUBJECT });
			tr.createEl("td", { text: KIND_LABELS[s.kind] });
			tr.createEl("td", { text: s.task || NO_TASK });
			tr.createEl("td", { text: s.note + (s.edited ? " (edited)" : "") });
			tr.addEventListener("click", () => {
				const f = this.app.vault.getAbstractFileByPath(s.path);
				if (f instanceof TFile) {
					void this.app.workspace.getLeaf(false).openFile(f);
					this.close();
				}
			});
		}
		if (rows.length === 0) {
			const tr = body.createEl("tr");
			tr.createEl("td", { text: "No sessions match.", attr: { colspan: "9" } });
		}
		const total = rows.reduce((n, s) => n + sessionMs(s, now), 0);
		const icon = foot.createSpan("wd-data-foot-icon");
		setIcon(icon, "table");
		foot.createSpan({
			text: `${rows.length} session${rows.length === 1 ? "" : "s"} · ${formatDuration(total)} total. Click a row to open its note.`,
		});
	}

	private async saveCsv(): Promise<void> {
		const root = this.plugin.settings.rootFolder.replace(/\/+$/, "");
		const path = `${root}/${this.dashId}-export.csv`;
		const csv = sessionsToCsv(this.rows());
		try {
			await this.plugin.store.ensureFolder(root);
			const existing = this.app.vault.getAbstractFileByPath(path);
			if (existing instanceof TFile) await this.app.vault.modify(existing, csv);
			else await this.app.vault.create(path, csv);
			new Notice(`Saved ${path}`);
		} catch (e) {
			new Notice(`Could not save the CSV: ${(e as Error).message}`);
		}
	}
}

/** Streak minimum, what counts towards it, and whether weekends are skipped. */
export class StreakModal extends Modal {
	constructor(app: App, private plugin: WorkDashboardPlugin, private dashId: string) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("Streak settings");
		const el = this.contentEl;
		let minutes = String(this.plugin.streakMinutes(this.dashId));
		let counts: StreakCounts = this.plugin.streakCounts(this.dashId);
		let skip = this.plugin.skipWeekends(this.dashId);

		new Setting(el)
			.setName("Minimum per day")
			.setDesc("Minutes of work a day needs to count towards the streak.")
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.min = "1";
				t.setValue(minutes).onChange((v) => (minutes = v));
			});
		new Setting(el)
			.setName("What counts")
			.setDesc("Self tasks are neither billable nor non-billable.")
			.addDropdown((d) => {
				for (const k of Object.keys(STREAK_COUNTS_LABELS) as StreakCounts[]) d.addOption(k, STREAK_COUNTS_LABELS[k]);
				d.setValue(counts).onChange((v) => (counts = v as StreakCounts));
			});
		new Setting(el)
			.setName("Skip weekends")
			.setDesc("A Saturday or Sunday without work does not break the streak.")
			.addToggle((t) => t.setValue(skip).onChange((v) => (skip = v)));
		new Setting(el)
			.addButton((b) =>
				b
					.setButtonText("Save")
					.setCta()
					.onClick(() => {
						this.close();
						void this.plugin.setStreakOptions(this.dashId, Number(minutes), counts, skip);
					})
			)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
