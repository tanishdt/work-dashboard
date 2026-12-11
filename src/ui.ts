import { MarkdownRenderChild, setIcon } from "obsidian";
import type WorkDashboardPlugin from "./main";
import type { Layout, Section, Session, TaskFilter, WorkKind, WorkTask } from "./types";
import { ALL_KINDS, KIND_LABELS, NO_SUBJECT, NO_TASK } from "./types";
import {
	addDays,
	dayKey,
	daySubjectMs,
	formatClock,
	formatDuration,
	heatLevel,
	KIND_COLORS,
	kindBreakdown,
	labelColor,
	lastNDays,
	monthToDate,
	pctChange,
	sessionMs,
	startOfWeek,
	streakSessions,
	streaks,
	subjectBreakdown,
	taskBreakdown,
	subjectColor,
	totalsByDay,
	weekToDate,
} from "./stats";
import { moveSection, moveTo, setSpan, sortTasks, toggleHidden } from "./logic";
import { ConfirmModal, DataModal, EditSessionModal, PromptModal, StreakModal, SubjectsModal } from "./modals";

type Range = "week" | "month" | "all";
type GraphDays = 7 | 14 | 30;

const SVG_NS = "http://www.w3.org/2000/svg";
const SESSIONS_SHOWN = 10;
const HEATMAP_WEEKS = 26;

const SECTION_NAMES: Record<Section, string> = {
	timer: "Timer",
	stats: "Overview",
	tasks: "Tasks",
	graph: "Work time graph",
	subjects: "By project",
	split: "Time split",
	heatmap: "Activity",
	sessions: "Sessions",
	data: "Data",
};

const goalLabel = (min: number): string =>
	min >= 60 && min % 60 === 0 ? `${min / 60}h` : min > 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;

const snapSpanLocal = (n: number): number => [3, 4, 6, 8, 9, 12].reduce((b, c) => (Math.abs(c - n) < Math.abs(b - n) ? c : b), 12);

const fmtTime = (d: Date): string => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function greeting(now: Date): string {
	const h = now.getHours();
	if (h < 5) return "Burning the midnight oil";
	if (h < 12) return "Good morning";
	if (h < 17) return "Good afternoon";
	return "Good evening";
}

function dayLabel(d: Date, now: Date): string {
	if (dayKey(d) === dayKey(now)) return "Today";
	if (dayKey(d) === dayKey(addDays(now, -1))) return "Yesterday";
	return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
}

function dateFromKey(key: string): Date {
	const [y, m, d] = key.split("-").map(Number);
	return new Date(y, m - 1, d);
}

export class DashboardBlock extends MarkdownRenderChild {
	private range: Range = "month";
	private graphDays: GraphDays = 14;
	private showAll = false;
	private clockEl: HTMLElement | null = null;
	private runningStart: Date | null = null;
	private lastMinute = -1;
	private draftSubject: string;
	private draftKind: WorkKind;
	private draftTask: string;
	private splitRange: Range = "month";
	private taskFilter: TaskFilter = "open";
	private draftTaskTitle = "";
	private draftTaskProject = "";
	private draftTaskDue = "";
	/** Obsidian's page preview wants this on whatever hosts the hovered link. */
	hoverPopover: unknown = null;
	private draftNote = "";
	private pending = 0;
	private animate = true; // grow-in animation on the first draw only
	private editing = false; // layout editing mode (all-in-one dashboard only)
	private dragging: Section | null = null;
	private resizer: ResizeObserver | null = null;
	private justChanged: Section | null = null; // gets a little "pop" after it is moved or resized

	constructor(
		el: HTMLElement,
		private plugin: WorkDashboardPlugin,
		private dashId: string,
		private sections: Section[],
		private full = false
	) {
		super(el);
		const d = plugin.getDashboard(dashId);
		this.draftSubject = d.lastSubject;
		this.draftKind = d.lastKind;
		this.draftTask = d.lastTask;
	}

	onload(): void {
		this.render();
		this.register(this.plugin.onRefresh(() => this.schedule()));
		this.registerInterval(window.setInterval(() => this.tick(), 1000));
		this.register(() => window.clearTimeout(this.pending));
		if (this.full) {
			const pane = this.containerEl.closest(".view-content") as HTMLElement | null;
			if (pane && typeof ResizeObserver !== "undefined") {
				this.resizer = new ResizeObserver(() => this.applyWidth());
				this.resizer.observe(pane);
				this.register(() => this.resizer?.disconnect());
			}
		}
	}

	/**
	 * On wide panes, make the dashboard use `widthPct` of the pane and centre it,
	 * even when Obsidian's readable line width would squeeze it into a narrow column.
	 */
	private applyWidth(pct = this.plugin.widthPct(this.dashId)): void {
		const el = this.containerEl;
		const pane = el.closest(".view-content") as HTMLElement | null;
		if (!this.full || !pane) return;
		el.style.width = "";
		el.style.marginLeft = "";
		el.style.marginRight = "";
		const paneW = pane.clientWidth;
		if (paneW < 700 || pct >= 100 && paneW < 700) return; // phones and narrow panes: natural width
		const target = Math.round((paneW * pct) / 100);
		const paneRect = pane.getBoundingClientRect();
		const rect = el.getBoundingClientRect();
		const wantLeft = paneRect.left + (paneW - target) / 2;
		el.style.width = `${target}px`;
		el.style.maxWidth = "none";
		el.style.marginLeft = `${Math.round(wantLeft - rect.left)}px`;
		el.style.marginRight = "0";
	}

	private schedule(): void {
		window.clearTimeout(this.pending);
		this.pending = window.setTimeout(() => this.render(), 60);
	}

	private tick(): void {
		if (!this.runningStart || !this.containerEl.isConnected) return;
		const now = Date.now();
		this.clockEl?.setText(formatClock(now - this.runningStart.getTime()));
		const minute = Math.floor(now / 60000);
		if (minute !== this.lastMinute && !this.editing) {
			this.lastMinute = minute;
			this.render(); // keep totals, ring and graph fresh while a session runs
		}
	}

	// ---------- rearranging the dashboard ----------

	private change(fn: (l: Layout) => Layout): void {
		void this.plugin.updateLayout(this.dashId, fn);
	}

	private renderToolbar(root: HTMLElement): void {
		const bar = root.createDiv("wd-toolbar");
		if (this.editing) {
			bar.createSpan({
				cls: "wd-muted",
				text: "Drag the handle to move, drag the right edge or use ⅓ ½ ⅔ Full to resize. Saved automatically.",
			});
			const reset = bar.createEl("button", { cls: "wd-link", text: "Reset layout" });
			reset.addEventListener("click", () => void this.plugin.resetLayout(this.dashId));
			const done = bar.createEl("button", { cls: "mod-cta wd-done", text: "Done" });
			done.addEventListener("click", () => {
				this.editing = false;
				this.render();
			});
		} else {
			const w = bar.createDiv("wd-width");
			w.setAttribute("title", "How much of the window the dashboard uses on wide screens");
			setIcon(w.createSpan("wd-customize-icon"), "move-horizontal");
			w.createSpan({ cls: "wd-muted", text: "Width" });
			const commit = (n: number) => {
				if (!Number.isFinite(n)) return;
				const v = Math.min(100, Math.max(50, Math.round(n)));
				if (v !== this.plugin.widthPct(this.dashId)) void this.plugin.setWidthPct(this.dashId, v);
			};
			const minus = w.createEl("button", { cls: "wd-step", text: "−", attr: { "aria-label": "Narrower" } });
			const field = w.createEl("input", {
				type: "text",
				cls: "wd-width-input",
				attr: { inputmode: "numeric", maxlength: "3", "aria-label": "Dashboard width in percent (50 to 100)" },
			});
			field.value = String(this.plugin.widthPct(this.dashId));
			w.createSpan({ cls: "wd-muted", text: "%" });
			const plus = w.createEl("button", { cls: "wd-step", text: "+", attr: { "aria-label": "Wider" } });
			// type a number and press Enter (or click away); nothing changes while you type
			field.addEventListener("change", () => {
				const n = Number(field.value.replace(/[^0-9]/g, ""));
				if (Number.isFinite(n) && n > 0) commit(n);
				else field.value = String(this.plugin.widthPct(this.dashId));
			});
			field.addEventListener("keydown", (e) => {
				if (e.key === "Escape") field.value = String(this.plugin.widthPct(this.dashId));
			});
			minus.addEventListener("click", () => commit(this.plugin.widthPct(this.dashId) - 5));
			plus.addEventListener("click", () => commit(this.plugin.widthPct(this.dashId) + 5));
			const b = bar.createEl("button", { cls: "wd-link wd-customize" });
			setIcon(b.createSpan("wd-customize-icon"), "layout-dashboard");
			b.createSpan({ text: "Customize layout" });
			b.addEventListener("click", () => {
				this.editing = true;
				this.render();
			});
		}
	}

	private renderEditBar(el: HTMLElement, sec: Section, layout: Layout): void {
		const hidden = layout.hidden.includes(sec);
		const span = layout.spans[sec];
		const bar = el.createDiv("wd-edit-bar");

		const handle = bar.createSpan({ cls: "wd-grip", attr: { draggable: "true", title: "Drag to move" } });
		setIcon(handle, "grip-vertical");
		handle.addEventListener("dragstart", (e) => {
			this.dragging = sec;
			window.setTimeout(() => el.addClass("is-dragging"), 0);
			if (e.dataTransfer) {
				e.dataTransfer.setData("text/plain", sec);
				e.dataTransfer.effectAllowed = "move";
			}
		});
		handle.addEventListener("dragend", () => {
			this.dragging = null;
			el.removeClass("is-dragging");
		});
		bar.createSpan({ cls: "wd-edit-name", text: SECTION_NAMES[sec] + (hidden ? " (hidden)" : "") });

		const sizes = bar.createDiv({ cls: "wd-sizes", attr: { role: "group", "aria-label": "Block width" } });
		for (const [n, label] of [[4, "⅓"], [6, "½"], [8, "⅔"], [12, "Full"]] as [number, string][]) {
			const b = sizes.createEl("button", {
				cls: "wd-size" + (span === n ? " is-on" : ""),
				text: label,
				attr: { title: `Width: ${label}`, "aria-pressed": String(span === n) },
			});
			b.addEventListener("click", () => {
				this.justChanged = sec;
				this.change((l) => setSpan(l, sec, n));
			});
		}

		const btns = bar.createDiv("wd-edit-btns");
		const mk = (icon: string, label: string, fn: () => void) => {
			const b = btns.createEl("button", { cls: "wd-icon-btn", attr: { "aria-label": label, title: label } });
			setIcon(b, icon);
			b.addEventListener("click", fn);
		};
		mk("chevron-up", "Move up", () => {
			this.justChanged = sec;
			this.change((l) => moveSection(l, sec, -1));
		});
		mk("chevron-down", "Move down", () => {
			this.justChanged = sec;
			this.change((l) => moveSection(l, sec, 1));
		});
		mk(hidden ? "eye" : "eye-off", hidden ? "Show" : "Hide", () => this.change((l) => toggleHidden(l, sec)));

		el.addEventListener("dragover", (e) => {
			if (this.dragging && this.dragging !== sec) {
				e.preventDefault();
				el.addClass("is-drop");
			}
		});
		el.addEventListener("dragleave", () => el.removeClass("is-drop"));
		el.addEventListener("drop", (e) => {
			e.preventDefault();
			el.removeClass("is-drop");
			const from = this.dragging;
			this.dragging = null;
			if (from && from !== sec) {
				this.justChanged = from;
				this.change((l) => moveTo(l, from, sec));
			}
		});

		// drag the right edge to resize; snaps to thirds, halves, two thirds, full
		const grip = el.createDiv({ cls: "wd-resize", attr: { title: "Drag to resize", "aria-label": "Resize block" } });
		const badge = grip.createSpan("wd-resize-badge");
		grip.addEventListener("pointerdown", (e) => {
			e.preventDefault();
			grip.setPointerCapture(e.pointerId);
			const rootW = this.containerEl.clientWidth;
			const left = el.getBoundingClientRect().left;
			let chosen = layout.spans[sec];
			el.addClass("is-resizing");
			const move = (ev: PointerEvent) => {
				const cols = ((ev.clientX - left) / rootW) * 12;
				chosen = snapSpanLocal(cols);
				el.style.setProperty("--span", String(chosen));
				badge.setText(`${Math.round((chosen / 12) * 100)}%`);
			};
			const up = () => {
				grip.removeEventListener("pointermove", move);
				grip.removeEventListener("pointerup", up);
				grip.removeEventListener("pointercancel", up);
				el.removeClass("is-resizing");
				if (chosen !== layout.spans[sec]) {
					this.justChanged = sec;
					this.change((l) => setSpan(l, sec, chosen));
				}
			};
			grip.addEventListener("pointermove", move);
			grip.addEventListener("pointerup", up);
			grip.addEventListener("pointercancel", up);
			move(e);
		});
	}

	// ---------- small builders ----------

	private chip(parent: HTMLElement, text: string, color: string): HTMLElement {
		const c = parent.createSpan("wd-chip");
		c.style.setProperty("--c", color);
		c.createSpan("wd-dot").style.background = color;
		c.createSpan({ text });
		return c;
	}

	private ring(frac: number): SVGElement {
		const r = 26;
		const circ = 2 * Math.PI * r;
		const clamped = Math.max(0, Math.min(1, frac));
		const svg = document.createElementNS(SVG_NS, "svg");
		svg.setAttribute("viewBox", "0 0 64 64");
		svg.setAttribute("class", "wd-ring" + (frac >= 1 ? " is-done" : ""));
		svg.setAttribute("role", "img");
		svg.setAttribute("aria-label", `${Math.round(frac * 100)}% of today's goal`);
		const mk = (cls: string): SVGCircleElement => {
			const c = document.createElementNS(SVG_NS, "circle");
			c.setAttribute("cx", "32");
			c.setAttribute("cy", "32");
			c.setAttribute("r", String(r));
			c.setAttribute("class", cls);
			return c;
		};
		svg.appendChild(mk("wd-ring-track"));
		const bar = mk("wd-ring-bar");
		bar.setAttribute("stroke-dasharray", String(circ));
		bar.setAttribute("stroke-dashoffset", String(circ * (1 - clamped)));
		bar.setAttribute("transform", "rotate(-90 32 32)");
		svg.appendChild(bar);
		const text = document.createElementNS(SVG_NS, "text");
		text.setAttribute("x", "32");
		text.setAttribute("y", "37");
		text.setAttribute("text-anchor", "middle");
		text.setAttribute("class", "wd-ring-text");
		text.textContent = `${Math.min(100, Math.round(frac * 100))}%`;
		svg.appendChild(text);
		return svg;
	}

	// ---------- rendering ----------

	private render(): void {
		const root = this.containerEl;
		const before = this.editing ? this.sectionRects() : null;
		root.empty();
		root.addClass("wd-root");
		root.toggleClass("wd-full", this.full);
		root.toggleClass("wd-anim", this.animate);
		this.clockEl = null;
		this.runningStart = null;

		const all = this.plugin.store.list(this.dashId);
		const now = new Date();
		this.lastMinute = Math.floor(now.getTime() / 60000);
		const running = all.find((s) => !s.end) ?? null;
		const filter = this.plugin.getFilter(this.dashId);

		const layout = this.full ? this.plugin.getLayout(this.dashId) : null;
		this.applyWidth();
		if (layout) this.renderToolbar(root);
		for (const sec of layout ? layout.order : this.sections) {
			const hidden = layout?.hidden.includes(sec) ?? false;
			if (hidden && !this.editing) continue;
			const el = root.createDiv({
				cls:
					`wd-section wd-${sec}` +
					(layout && this.editing ? " is-editing" : "") +
					(hidden ? " is-hidden" : ""),
			});
			el.dataset.sec = sec;
			if (layout) el.style.setProperty("--span", String(layout.spans[sec]));
			if (layout && this.editing) this.renderEditBar(el, sec, layout);
			if (hidden) continue;
			switch (sec) {
				case "timer":
					this.renderTimer(el, running, all, now);
					break;
				case "stats":
					this.renderStats(el, all, now);
					break;
				case "tasks":
					this.renderTasks(el, now);
					break;
				case "graph":
					this.renderGraph(el, all, now, filter.day);
					break;
				case "subjects":
					this.renderSubjects(el, all, now, filter.subject);
					break;
				case "split":
					this.renderSplit(el, all, now, filter);
					break;
				case "heatmap":
					this.renderHeatmap(el, all, now, filter.day);
					break;
				case "sessions":
					this.renderSessions(el, all, now, filter);
					break;
				case "data":
					this.renderData(el, all, now);
					break;
			}
		}
		this.animate = false;
		if (before) this.playMoves(before);
		this.justChanged = null;
	}

	private sectionRects(): Map<string, DOMRect> {
		const m = new Map<string, DOMRect>();
		this.containerEl.querySelectorAll<HTMLElement>(":scope > .wd-section").forEach((s) => {
			if (s.dataset.sec) m.set(s.dataset.sec, s.getBoundingClientRect());
		});
		return m;
	}

	/** FLIP: slide and stretch each block from where it was to where it is now. */
	private playMoves(before: Map<string, DOMRect>): void {
		if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
		this.containerEl.querySelectorAll<HTMLElement>(":scope > .wd-section").forEach((s) => {
			const key = s.dataset.sec;
			const old = key ? before.get(key) : undefined;
			if (!key || !old || typeof s.animate !== "function") return;
			const now = s.getBoundingClientRect();
			const dx = old.left - now.left;
			const dy = old.top - now.top;
			const sx = now.width ? old.width / now.width : 1;
			if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01) return;
			s.animate(
				[
					{ transform: `translate(${dx}px, ${dy}px) scaleX(${sx})`, transformOrigin: "0 0" },
					{ transform: "none", transformOrigin: "0 0" },
				],
				{ duration: 360, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
			);
		});
		const moved = this.justChanged
			? this.containerEl.querySelector<HTMLElement>(`:scope > .wd-section[data-sec="${this.justChanged}"]`)
			: null;
		if (moved && typeof moved.animate === "function") {
			moved.animate(
				[
					{ boxShadow: "0 0 0 0 hsl(217 91% 62% / 0.55)" },
					{ boxShadow: "0 0 0 10px hsl(217 91% 62% / 0)" },
				],
				{ duration: 600, easing: "ease-out" }
			);
		}
	}

	// ----- hero: ring, greeting, compact clock and the round start/stop button -----

	private renderTimer(el: HTMLElement, running: Session | null, all: Session[], now: Date): void {
		const settings = this.plugin.settings;
		const dash = this.plugin.getDashboard(this.dashId);
		const goalMs = this.plugin.goalMinutes(this.dashId) * 60000;
		const totals = totalsByDay(all, now);
		const todayMs = totals.get(dayKey(now)) ?? 0;
		const { current } = this.streakFor(all, now);

		const card = el.createDiv({ cls: "wd-card wd-hero" + (running ? " is-running" : "") });
		const top = card.createDiv("wd-hero-top");

		// left: ring + text
		const main = top.createDiv("wd-hero-main");
		if (goalMs > 0) {
			const ringBtn = main.createEl("button", {
				cls: "wd-ring-btn",
				attr: {
					"aria-label": `Today: ${Math.round((todayMs / goalMs) * 100)}% of your ${formatDuration(goalMs)} daily goal. Click to change the goal.`,
					title: `${formatDuration(todayMs)} of ${formatDuration(goalMs)} worked today. Click to change the goal.`,
				},
			});
			ringBtn.appendChild(this.ring(todayMs / goalMs));
			ringBtn.addEventListener("click", () => this.editGoal());
		}
		const text = main.createDiv("wd-hero-text");
		text.createDiv({ cls: "wd-greet", text: greeting(now) });
		text.createDiv({ cls: "wd-title", text: dash.name });
		let summary: string;
		if (running) summary = `Working on ${running.subject || "a session"} since ${fmtTime(running.start)}`;
		else if (goalMs > 0 && todayMs >= goalMs) summary = `Daily goal reached · ${formatDuration(todayMs)} today`;
		else if (goalMs > 0 && todayMs > 0) summary = `${formatDuration(goalMs - todayMs)} left to hit today's goal`;
		else if (current > 0) summary = `${current}-day streak. Log some work today to keep it going.`;
		else summary = "Nothing logged yet today. Start when you're ready.";
		const sub = text.createDiv({ cls: "wd-sub", text: summary });
		const goalLink = sub.createEl("button", {
			cls: "wd-link wd-goal-link",
			text: goalMs > 0 ? `Goal ${goalLabel(goalMs / 60000)}/day · change` : "Set a daily goal",
		});
		goalLink.addEventListener("click", () => this.editGoal());

		// right: compact clock + round button
		const side = top.createDiv("wd-hero-side");
		const clockWrap = side.createDiv("wd-clock-wrap");
		const next = this.plugin.store.nextNumber(this.dashId, dayKey(now));
		const label = clockWrap.createDiv({ cls: "wd-clock-label" });
		if (running) label.createSpan("wd-live");
		label.createSpan({ text: running ? `Session ${running.session}` : `Session ${next}` });
		if (running) this.runningStart = running.start;
		this.clockEl = clockWrap.createDiv({
			cls: "wd-clock" + (running ? "" : " is-idle"),
			text: running ? formatClock(now.getTime() - running.start.getTime()) : "00:00:00",
		});

		const play = side.createEl("button", {
			cls: "wd-play " + (running ? "is-stop" : "is-start"),
			attr: { "aria-label": running ? "Stop session" : "Start session" },
		});
		setIcon(play, running ? "square" : "play");
		play.addEventListener("click", () => {
			if (running) {
				void this.plugin.stopSession(running);
			} else {
				const subject = this.draftSubject;
				const note = this.draftNote;
				this.draftNote = "";
				void this.plugin.startSession(this.dashId, subject, this.draftKind, this.draftTask, note);
			}
		});

		// bottom row
		const bottom = card.createDiv("wd-hero-bottom");
		if (running) {
			this.chip(bottom, running.subject || NO_SUBJECT, subjectColor(running.subject));
			this.chip(bottom, KIND_LABELS[running.kind], KIND_COLORS[running.kind]);
			if (running.task) bottom.createSpan({ cls: "wd-session-note", text: running.task });
			if (running.note) bottom.createSpan({ cls: "wd-session-note", text: running.note });
			const edit = bottom.createEl("button", { cls: "wd-link wd-push", text: "Edit start time" });
			edit.addEventListener("click", () =>
				new EditSessionModal(this.plugin.app, this.plugin, running).open()
			);
			if ((now.getTime() - running.start.getTime()) / 3.6e6 >= 12) {
				card.createDiv({
					cls: "wd-warn",
					text: "This session started over 12 hours ago. Did you forget to stop it? Press stop to set the real end time.",
				});
			}
			return;
		}

		this.renderKindPicker(bottom);
		this.renderCombo(bottom, {
			items: () => dash.subjects,
			get: () => this.draftSubject,
			set: (v) => (this.draftSubject = v),
			placeholder: "Project / client (type to search or add)",
			noneLabel: NO_SUBJECT,
			color: (v) => subjectColor(v),
		});
		this.renderCombo(bottom, {
			items: () => dash.tasks,
			get: () => this.draftTask,
			set: (v) => (this.draftTask = v),
			placeholder: "Task type (type to search or add)",
			noneLabel: NO_TASK,
			color: (v) => (v ? subjectColor("task:" + v) : "var(--text-faint)"),
		});
		const note = bottom.createEl("input", { type: "text", cls: "wd-input" });
		note.placeholder = "Note (optional)";
		note.value = this.draftNote;
		note.addEventListener("input", () => (this.draftNote = note.value));
	}

	private editGoal(): void {
		const current = this.plugin.goalMinutes(this.dashId);
		new PromptModal(
			this.plugin.app,
			"Daily goal",
			"Minutes per day, e.g. 120 (0 turns the goal off)",
			String(current),
			"Save",
			(v) => {
				const n = Number(v.trim());
				void this.plugin.setGoalMinutes(this.dashId, n);
			}
		).open();
	}

	/** Billable, non-billable or self task: three big buttons. */
	private renderKindPicker(parent: HTMLElement): void {
		const seg = parent.createDiv({ cls: "wd-seg wd-kind-seg", attr: { role: "group", "aria-label": "Type of work" } });
		for (const k of ALL_KINDS) {
			const b = seg.createEl("button", {
				cls: this.draftKind === k ? "is-active" : "",
				attr: { "aria-pressed": String(this.draftKind === k), title: KIND_LABELS[k] },
			});
			b.style.setProperty("--c", KIND_COLORS[k]);
			b.createSpan("wd-dot").style.background = KIND_COLORS[k];
			b.createSpan({ text: KIND_LABELS[k] });
			b.addEventListener("click", () => {
				this.draftKind = k;
				seg.querySelectorAll("button").forEach((x, i) => {
					x.toggleClass("is-active", ALL_KINDS[i] === k);
					x.setAttribute("aria-pressed", String(ALL_KINDS[i] === k));
				});
			});
		}
	}

	/** Type to search a list (projects or task types); pick one, or add what you typed as a new entry. */
	private renderCombo(
		parent: HTMLElement,
		o: {
			items: () => string[];
			get: () => string;
			set: (v: string) => void;
			placeholder: string;
			noneLabel: string;
			color: (v: string) => string;
		}
	): void {
		const wrap = parent.createDiv("wd-combo");
		const dot = wrap.createSpan("wd-dot wd-dot-lg");
		dot.style.background = o.color(o.get());
		const input = wrap.createEl("input", { type: "text", cls: "wd-input wd-combo-input" });
		input.placeholder = o.placeholder;
		input.value = o.get();
		input.setAttribute("role", "combobox");
		input.setAttribute("aria-expanded", "false");
		input.autocomplete = "off";
		const list = wrap.createDiv("wd-combo-list");
		list.hide();
		let active = -1;
		let options: { label: string; value: string; isNew: boolean }[] = [];

		const choose = (value: string) => {
			o.set(value);
			input.value = value;
			dot.style.background = o.color(value);
			close();
		};
		const close = () => {
			list.hide();
			input.setAttribute("aria-expanded", "false");
			active = -1;
		};
		const paint = () => {
			list.empty();
			options.forEach((opt, i) => {
				const row = list.createDiv({ cls: "wd-combo-item" + (i === active ? " is-active" : "") });
				const d = row.createSpan("wd-dot");
				d.style.background = opt.isNew ? "var(--text-faint)" : o.color(opt.value);
				row.createSpan({ text: opt.label });
				// pointerdown fires before the input loses focus, so the pick is not lost
				row.addEventListener("pointerdown", (e) => {
					e.preventDefault();
					choose(opt.value);
				});
			});
		};
		const open = () => {
			const items = o.items();
			const q = input.value.trim().toLowerCase();
			options = items
				.filter((s) => !q || s.toLowerCase().includes(q))
				.map((s) => ({ label: s, value: s, isNew: false }));
			const typed = input.value.trim();
			if (typed && !items.some((s) => s.toLowerCase() === typed.toLowerCase())) {
				options.push({ label: `Add “${typed}”`, value: typed, isNew: true });
			}
			if (!q) options.unshift({ label: o.noneLabel, value: "", isNew: false });
			if (options.length === 0) return close();
			active = Math.min(active, options.length - 1);
			paint();
			list.show();
			input.setAttribute("aria-expanded", "true");
		};

		input.addEventListener("focus", () => {
			input.select();
			open();
		});
		input.addEventListener("input", () => {
			o.set(input.value.trim());
			dot.style.background = o.color(o.get());
			active = -1;
			open();
		});
		input.addEventListener("keydown", (e) => {
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				if (list.isShown() === false) open();
				const n = options.length;
				if (n === 0) return;
				active = (active + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
				paint();
			} else if (e.key === "Enter") {
				if (active >= 0 && options[active]) {
					e.preventDefault();
					choose(options[active].value);
				} else close();
			} else if (e.key === "Escape") {
				close();
			}
		});
		input.addEventListener("blur", () => {
			o.set(input.value.trim());
			window.setTimeout(close, 0);
		});
	}

	/** Streak for this dashboard: honours "what counts" and "skip weekends". */
	private streakFor(all: Session[], now: Date): { current: number; best: number } {
		const counted = streakSessions(all, this.plugin.streakCounts(this.dashId));
		return streaks(
			totalsByDay(counted, now),
			now,
			this.plugin.streakMinutes(this.dashId) * 60000,
			this.plugin.skipWeekends(this.dashId)
		);
	}

	// ----- colorful stat tiles -----

	private renderStats(el: HTMLElement, all: Session[], now: Date): void {
		const settings = this.plugin.settings;
		const totals = totalsByDay(all, now);
		const todayMs = totals.get(dayKey(now)) ?? 0;
		const sessionsToday = all.filter((s) => dayKey(s.start) === dayKey(now)).length;
		const week = weekToDate(totals, now, settings.weekStart);
		const month = monthToDate(totals, now);
		const streakMin = this.plugin.streakMinutes(this.dashId);
		const { current, best } = this.streakFor(all, now);
		const weekStart = startOfWeek(now, settings.weekStart);

		const grid = el.createDiv("wd-tiles");
		this.tile(grid, {
			label: "Today",
			value: formatDuration(todayMs),
			sub: `${sessionsToday} session${sessionsToday === 1 ? "" : "s"}`,
			icon: "clock",
			color: "blue",
		});
		this.tile(grid, {
			label: "This week",
			value: formatDuration(week.cur),
			sub: `since ${weekStart.toLocaleDateString(undefined, { weekday: "long" })}`,
			icon: "calendar-range",
			color: "purple",
			delta: pctChange(week.cur, week.prev),
			deltaLabel: "vs last week",
		});
		this.tile(grid, {
			label: "This month",
			value: formatDuration(month.cur),
			sub: now.toLocaleDateString(undefined, { month: "long" }),
			icon: "calendar-days",
			color: "teal",
			delta: pctChange(month.cur, month.prev),
			deltaLabel: "vs last month",
		});
		this.tile(grid, {
			label: "Streak",
			value: `${current} day${current === 1 ? "" : "s"}`,
			sub: `best ${best} · ${formatDuration(streakMin * 60000)}/day to count`,
			icon: "flame",
			color: "orange",
			hot: current > 0,
			editLabel: "Change the streak minimum, what counts and weekends",
			onEdit: () => new StreakModal(this.plugin.app, this.plugin, this.dashId).open(),
		});
	}

	private tile(
		parent: HTMLElement,
		o: {
			label: string;
			value: string;
			sub: string;
			icon: string;
			color: string;
			delta?: number | null;
			deltaLabel?: string;
			hot?: boolean;
			editLabel?: string;
			onEdit?: () => void;
		}
	): void {
		const t = parent.createDiv({ cls: `wd-card wd-tile wd-c-${o.color}` + (o.hot ? " is-hot" : "") });
		if (o.onEdit) {
			const edit = t.createEl("button", {
				cls: "wd-icon-btn wd-tile-edit",
				attr: { "aria-label": o.editLabel ?? "Edit" },
			});
			setIcon(edit, "pencil");
			edit.addEventListener("click", o.onEdit);
		}
		const head = t.createDiv("wd-tile-head");
		const ic = head.createSpan("wd-tile-icon");
		setIcon(ic, o.icon);
		head.createSpan({ cls: "wd-tile-label", text: o.label });
		t.createDiv({ cls: "wd-tile-value", text: o.value });
		const sub = t.createDiv("wd-tile-sub");
		if (o.delta !== undefined && o.delta !== null) {
			const up = o.delta >= 0;
			sub.createSpan({
				cls: "wd-delta " + (up ? "is-up" : "is-down"),
				text: `${up ? "▲" : "▼"} ${Math.abs(o.delta)}%`,
			});
			sub.createSpan({ text: ` ${o.deltaLabel ?? ""}` });
		} else {
			sub.setText(o.sub);
		}
	}

	// ----- stacked-by-subject bar graph with goal line; click a bar to filter sessions -----

	private renderGraph(el: HTMLElement, all: Session[], now: Date, selectedDay: string | null): void {
		const n = this.graphDays;
		const totals = totalsByDay(all, now);
		const perDay = daySubjectMs(all, now);
		const days = lastNDays(totals, n, now);
		const goalMs = this.plugin.goalMinutes(this.dashId) * 60000;
		const max = Math.max(1, ...days.map((d) => d.ms), goalMs);
		const sum = days.reduce((a, d) => a + d.ms, 0);

		const card = el.createDiv("wd-card");
		const head = card.createDiv("wd-card-head");
		const titleBox = head.createDiv();
		titleBox.createDiv({ cls: "wd-card-title", text: "Work time" });
		titleBox.createDiv({ cls: "wd-muted", text: `avg ${formatDuration(sum / n)} per day · last ${n} days` });
		const seg = head.createDiv("wd-seg");
		for (const v of [7, 14, 30] as GraphDays[]) {
			const b = seg.createEl("button", { text: `${v}d`, cls: this.graphDays === v ? "is-active" : "" });
			b.addEventListener("click", () => {
				this.graphDays = v;
				this.render();
			});
		}

		const describe = (key: string): string => {
			const date = dateFromKey(key);
			const ms = totals.get(key) ?? 0;
			const parts = [...(perDay.get(key) ?? new Map<string, number>()).entries()]
				.sort((a, b) => b[1] - a[1])
				.slice(0, 3)
				.map(([name, v]) => `${name} ${formatDuration(v)}`);
			const head = `${date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} · ${formatDuration(ms)}`;
			return parts.length ? `${head} · ${parts.join(", ")}` : head;
		};
		const defaultText = selectedDay
			? describe(selectedDay)
			: "Tap or hover a bar for details. Tap to filter the sessions below.";
		const caption = card.createDiv({ cls: "wd-caption", text: defaultText });

		const plot = card.createDiv("wd-plot");
		const bars = plot.createDiv({ cls: "wd-bars" + (selectedDay ? " has-sel" : "") });
		bars.style.setProperty("--n", String(n));
		if (goalMs > 0) {
			const line = plot.createDiv("wd-goal-line");
			line.style.bottom = `${(goalMs / max) * 100}%`;
			line.createSpan({ text: "goal" });
		}
		for (const d of days) {
			const col = bars.createDiv({
				cls: "wd-col" + (d.key === selectedDay ? " is-selected" : "") + (d.key === dayKey(now) ? " is-today" : ""),
				attr: { role: "button", tabindex: "0", "aria-label": describe(d.key) },
			});
			if (d.ms > 0) {
				const stack = col.createDiv("wd-stack");
				stack.style.height = `${Math.max(3, (d.ms / max) * 100)}%`;
				const parts = [...(perDay.get(d.key) ?? new Map<string, number>()).entries()].sort(
					(a, b) => b[1] - a[1]
				);
				for (const [name, v] of parts) {
					const seg = stack.createDiv("wd-seg-part");
					seg.style.flexGrow = String(v);
					seg.style.background = labelColor(name);
				}
			}
			const toggle = () =>
				this.plugin.setFilter(this.dashId, { day: selectedDay === d.key ? null : d.key });
			col.addEventListener("click", toggle);
			col.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					toggle();
				}
			});
			col.addEventListener("mouseenter", () => caption.setText(describe(d.key)));
		}
		bars.addEventListener("mouseleave", () => caption.setText(defaultText));

		const step = n === 7 ? 1 : n === 14 ? 2 : 5;
		const labels = card.createDiv("wd-labels");
		labels.style.setProperty("--n", String(n));
		days.forEach((d, i) => {
			const l = labels.createDiv({ cls: "wd-lbl" + (d.key === dayKey(now) ? " is-today" : "") });
			if ((n - 1 - i) % step === 0) {
				l.createSpan({ text: d.date.toLocaleDateString(undefined, { weekday: "narrow" }) });
				l.createSpan({ cls: "wd-lbl-day", text: String(d.date.getDate()) });
			}
		});
	}

	// ----- subjects: colored bars, click a row to filter -----

	private renderSubjects(el: HTMLElement, all: Session[], now: Date, selected: string | null): void {
		const card = el.createDiv("wd-card");
		const head = card.createDiv("wd-card-head");
		head.createDiv({ cls: "wd-card-title", text: "By project" });

		const right = head.createDiv("wd-head-actions");
		const seg = right.createDiv("wd-seg");
		for (const [key, label] of [
			["week", "Week"],
			["month", "Month"],
			["all", "All"],
		] as [Range, string][]) {
			const b = seg.createEl("button", { text: label, cls: this.range === key ? "is-active" : "" });
			b.addEventListener("click", () => {
				this.range = key;
				this.render();
			});
		}
		const manage = right.createEl("button", { cls: "wd-icon-btn", attr: { "aria-label": "Manage projects and clients" } });
		setIcon(manage, "settings");
		manage.addEventListener("click", () => new SubjectsModal(this.plugin.app, this.plugin, this.dashId).open());

		const from =
			this.range === "week"
				? startOfWeek(now, this.plugin.settings.weekStart)
				: this.range === "month"
					? new Date(now.getFullYear(), now.getMonth(), 1)
					: null;
		const rows = subjectBreakdown(all, from, now);
		if (rows.length === 0) {
			card.createDiv({ cls: "wd-empty", text: "No sessions in this period yet." });
			return;
		}
		const total = rows.reduce((a, r) => a + r.ms, 0) || 1;
		const top = rows[0].ms || 1;
		for (const r of rows) {
			const color = labelColor(r.subject);
			const row = card.createDiv({
				cls: "wd-subj" + (selected === r.subject ? " is-selected" : ""),
				attr: { role: "button", tabindex: "0" },
			});
			row.style.setProperty("--c", color);
			const name = row.createDiv("wd-subj-name");
			name.createSpan("wd-dot").style.background = color;
			name.createSpan({ text: r.subject });
			name.createSpan({
				cls: "wd-muted",
				text: ` · ${r.days} day${r.days === 1 ? "" : "s"} · ${Math.round((r.ms / total) * 100)}%`,
			});
			row.createDiv({ cls: "wd-subj-time", text: formatDuration(r.ms) });
			const track = row.createDiv("wd-subj-bar");
			const fill = track.createSpan();
			fill.style.width = `${Math.max(2, (r.ms / top) * 100)}%`;
			fill.style.background = color;
			const toggle = () => this.plugin.setFilter(this.dashId, { subject: selected === r.subject ? null : r.subject });
			row.addEventListener("click", toggle);
			row.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					toggle();
				}
			});
		}
	}

	// ----- activity heatmap (like a contribution calendar) -----

	private renderHeatmap(el: HTMLElement, all: Session[], now: Date, selectedDay: string | null): void {
		const settings = this.plugin.settings;
		const totals = totalsByDay(all, now);
		const goalMin = this.plugin.goalMinutes(this.dashId);
		const goalMs = goalMin > 0 ? goalMin * 60000 : 2 * 3600000;
		const first = addDays(startOfWeek(now, settings.weekStart), -(HEATMAP_WEEKS - 1) * 7);
		const todayKey = dayKey(now);

		const card = el.createDiv("wd-card");
		const head = card.createDiv("wd-card-head");
		let active = 0;
		for (const [k, v] of totals) if (v > 0 && k >= dayKey(first)) active++;
		const box = head.createDiv();
		box.createDiv({ cls: "wd-card-title", text: "Activity" });
		box.createDiv({ cls: "wd-muted", text: `${active} active day${active === 1 ? "" : "s"} in the last ${HEATMAP_WEEKS} weeks` });

		const grid = card.createDiv("wd-heat");
		for (let w = 0; w < HEATMAP_WEEKS; w++) {
			for (let d = 0; d < 7; d++) {
				const date = addDays(first, w * 7 + d);
				const key = dayKey(date);
				if (key > todayKey) {
					grid.createDiv("wd-cell is-future");
					continue;
				}
				const ms = totals.get(key) ?? 0;
				const cell = grid.createDiv({
					cls:
						`wd-cell lv-${heatLevel(ms, goalMs)}` +
						(key === todayKey ? " is-today" : "") +
						(key === selectedDay ? " is-selected" : ""),
					attr: {
						role: "button",
						title: `${date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })} · ${formatDuration(ms)}`,
					},
				});
				cell.addEventListener("click", () =>
					this.plugin.setFilter(this.dashId, { day: selectedDay === key ? null : key })
				);
			}
		}

		const legend = card.createDiv("wd-heat-legend");
		legend.createSpan({ text: "Less" });
		for (let i = 0; i <= 4; i++) legend.createSpan({ cls: `wd-cell lv-${i}` });
		legend.createSpan({ text: "More" });
	}

	// ----- tasks: every task is a note; click opens it in a new tab, hover previews it -----

	private renderTasks(el: HTMLElement, now: Date): void {
		const dash = this.plugin.getDashboard(this.dashId);
		const all = this.plugin.store.listTasks(this.dashId);
		const open = all.filter((t) => !t.done).length;
		const today = dayKey(now);

		const card = el.createDiv("wd-card");
		const head = card.createDiv("wd-card-head");
		const box = head.createDiv();
		box.createDiv({ cls: "wd-card-title", text: "Tasks" });
		box.createDiv({
			cls: "wd-muted",
			text: all.length ? `${open} open · ${all.length - open} done · each task is a note` : "Each task is a note you can add details to",
		});
		const seg = head.createDiv("wd-seg");
		for (const [key, label] of [
			["open", "Open"],
			["done", "Done"],
			["all", "All"],
		] as [TaskFilter, string][]) {
			const b = seg.createEl("button", { text: label, cls: this.taskFilter === key ? "is-active" : "" });
			b.addEventListener("click", () => {
				this.taskFilter = key;
				this.render();
			});
		}

		// add row: title, optional project, optional due date
		const add = card.createDiv("wd-task-add");
		const title = add.createEl("input", { type: "text", cls: "wd-input wd-task-title-input" });
		title.placeholder = "Add a task and press Enter";
		title.value = this.draftTaskTitle;
		title.addEventListener("input", () => (this.draftTaskTitle = title.value));
		this.renderCombo(add, {
			items: () => dash.subjects,
			get: () => this.draftTaskProject,
			set: (v) => (this.draftTaskProject = v),
			placeholder: "Project (optional)",
			noneLabel: NO_SUBJECT,
			color: (v) => subjectColor(v),
		});
		const due = add.createEl("input", { type: "date", cls: "wd-input wd-task-due-input" });
		due.value = this.draftTaskDue;
		due.setAttribute("aria-label", "Due date (optional)");
		due.addEventListener("input", () => (this.draftTaskDue = due.value));
		const submit = () => {
			const t = this.draftTaskTitle.trim();
			if (!t) return;
			const project = this.draftTaskProject.trim();
			const dueDay = this.draftTaskDue;
			this.draftTaskTitle = "";
			this.draftTaskDue = "";
			void this.plugin.addTask(this.dashId, t, project, dueDay);
		};
		title.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				submit();
			}
		});
		const addBtn = add.createEl("button", { cls: "mod-cta wd-task-add-btn", text: "Add" });
		addBtn.addEventListener("click", submit);

		const list = sortTasks(all, this.taskFilter);
		if (list.length === 0) {
			card.createDiv({
				cls: "wd-empty",
				text:
					all.length === 0
						? "No tasks yet. Type one above. It becomes a note you can open and fill with details."
						: this.taskFilter === "open"
							? "Nothing open. Nice."
							: "No tasks here.",
			});
			return;
		}
		for (const t of list) this.renderTaskRow(card, t, today);
	}

	private renderTaskRow(parent: HTMLElement, t: WorkTask, today: string): void {
		const row = parent.createDiv("wd-task" + (t.done ? " is-done" : ""));
		const color = t.project ? subjectColor(t.project) : "var(--text-faint)";
		row.style.setProperty("--c", color);

		const check = row.createEl("button", {
			cls: "wd-check" + (t.done ? " is-on" : ""),
			attr: { role: "checkbox", "aria-checked": String(t.done), "aria-label": t.done ? "Mark as open" : "Mark as done" },
		});
		setIcon(check, "check");
		check.addEventListener("click", () => void this.plugin.store.setTaskDone(t, !t.done));

		const main = row.createDiv("wd-task-main");
		const link = main.createEl("a", { cls: "wd-task-link", text: t.title, attr: { href: "#", title: "Open note in a new tab" } });
		link.addEventListener("click", (e) => {
			e.preventDefault();
			void this.plugin.openTask(t, true);
		});
		// middle click also opens a new tab
		link.addEventListener("auxclick", (e) => {
			if (e.button === 1) {
				e.preventDefault();
				void this.plugin.openTask(t, true);
			}
		});
		// the normal Obsidian hover popup, without leaving this page
		link.addEventListener("mouseover", (e) => {
			this.plugin.app.workspace.trigger("hover-link", {
				event: e,
				source: "work-dashboard",
				hoverParent: this,
				targetEl: link,
				linktext: t.path,
			});
		});

		const meta = main.createDiv("wd-task-meta");
		if (t.project) this.chip(meta, t.project, color);
		if (t.due) {
			const overdue = !t.done && t.due < today;
			const label =
				t.due === today ? "Today" : t.due === dayKey(addDays(new Date(), 1)) ? "Tomorrow" : dateFromKey(t.due).toLocaleDateString(undefined, { day: "numeric", month: "short" });
			meta.createSpan({ cls: "wd-badge wd-due" + (overdue ? " is-overdue" : ""), text: (overdue ? "Overdue · " : "Due ") + label });
		}
		if (t.done && t.doneOn) meta.createSpan({ cls: "wd-muted", text: `done ${t.doneOn}` });

		const actions = row.createDiv("wd-actions");
		const openBtn = actions.createEl("button", { cls: "wd-icon-btn", attr: { "aria-label": "Open note in a new tab" } });
		setIcon(openBtn, "external-link");
		openBtn.addEventListener("click", () => void this.plugin.openTask(t, true));
		const del = actions.createEl("button", { cls: "wd-icon-btn", attr: { "aria-label": "Delete task" } });
		setIcon(del, "trash-2");
		del.addEventListener("click", () =>
			new ConfirmModal(
				this.plugin.app,
				"Delete task?",
				`“${t.title}” and everything written in its note will be moved to the trash.`,
				"Delete",
				() => void this.plugin.store.removeTask(t)
			).open()
		);
	}

	// ----- time split: billable / non-billable / self task, and task types -----

	private renderSplit(
		el: HTMLElement,
		all: Session[],
		now: Date,
		filter: { kind: WorkKind | null; task: string | null }
	): void {
		const card = el.createDiv("wd-card");
		const head = card.createDiv("wd-card-head");
		const box = head.createDiv();
		box.createDiv({ cls: "wd-card-title", text: "Time split" });
		box.createDiv({ cls: "wd-muted", text: "Billable, non-billable and self tasks, then task types" });
		const right = head.createDiv("wd-head-actions");
		const seg = right.createDiv("wd-seg");
		for (const [key, label] of [
			["week", "Week"],
			["month", "Month"],
			["all", "All"],
		] as [Range, string][]) {
			const b = seg.createEl("button", { text: label, cls: this.splitRange === key ? "is-active" : "" });
			b.addEventListener("click", () => {
				this.splitRange = key;
				this.render();
			});
		}
		const manage = right.createEl("button", { cls: "wd-icon-btn", attr: { "aria-label": "Manage task types" } });
		setIcon(manage, "settings");
		manage.addEventListener("click", () => new SubjectsModal(this.plugin.app, this.plugin, this.dashId, "tasks").open());

		const from =
			this.splitRange === "week"
				? startOfWeek(now, this.plugin.settings.weekStart)
				: this.splitRange === "month"
					? new Date(now.getFullYear(), now.getMonth(), 1)
					: null;
		const kinds = kindBreakdown(all, from, now);
		const total = kinds.reduce((a, r) => a + r.ms, 0);
		if (total <= 0) {
			card.createDiv({ cls: "wd-empty", text: "No sessions in this period yet." });
			return;
		}

		// one stacked bar for the three kinds
		const bar = card.createDiv("wd-split-bar");
		for (const r of kinds) {
			if (r.ms <= 0) continue;
			const part = bar.createDiv("wd-split-part");
			part.style.flexGrow = String(r.ms);
			part.style.background = KIND_COLORS[r.kind];
			part.setAttribute("title", `${KIND_LABELS[r.kind]} · ${formatDuration(r.ms)}`);
		}
		const legend = card.createDiv("wd-split-legend");
		for (const r of kinds) {
			const item = legend.createDiv({
				cls: "wd-split-item" + (filter.kind === r.kind ? " is-selected" : ""),
				attr: { role: "button", tabindex: "0" },
			});
			item.style.setProperty("--c", KIND_COLORS[r.kind]);
			item.createSpan("wd-dot").style.background = KIND_COLORS[r.kind];
			item.createSpan({ cls: "wd-split-name", text: KIND_LABELS[r.kind] });
			item.createSpan({ cls: "wd-split-time", text: formatDuration(r.ms) });
			item.createSpan({ cls: "wd-muted", text: `${Math.round((r.ms / total) * 100)}%` });
			const toggle = () => this.plugin.setFilter(this.dashId, { kind: filter.kind === r.kind ? null : r.kind });
			item.addEventListener("click", toggle);
			item.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					toggle();
				}
			});
		}

		// task types
		const tasks = taskBreakdown(all, from, now);
		card.createDiv({ cls: "wd-subhead", text: "Task types" });
		const top = tasks[0]?.ms || 1;
		for (const r of tasks) {
			const color = r.task === NO_TASK ? "var(--text-faint)" : subjectColor("task:" + r.task);
			const row = card.createDiv({
				cls: "wd-subj" + (filter.task === r.task ? " is-selected" : ""),
				attr: { role: "button", tabindex: "0" },
			});
			row.style.setProperty("--c", color);
			const name = row.createDiv("wd-subj-name");
			name.createSpan("wd-dot").style.background = color;
			name.createSpan({ text: r.task });
			name.createSpan({
				cls: "wd-muted",
				text: ` · ${r.days} day${r.days === 1 ? "" : "s"} · ${Math.round((r.ms / total) * 100)}%`,
			});
			row.createDiv({ cls: "wd-subj-time", text: formatDuration(r.ms) });
			const track = row.createDiv("wd-subj-bar");
			const fill = track.createSpan();
			fill.style.width = `${Math.max(2, (r.ms / top) * 100)}%`;
			fill.style.background = color;
			const toggle = () => this.plugin.setFilter(this.dashId, { task: filter.task === r.task ? null : r.task });
			row.addEventListener("click", toggle);
			row.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					toggle();
				}
			});
		}
	}

	// ----- sessions, grouped by day, filtered by whatever you clicked -----

	private renderData(el: HTMLElement, all: Session[], now: Date): void {
		const card = el.createDiv("wd-card wd-data-card");
		const head = card.createDiv("wd-card-head");
		head.createDiv({ cls: "wd-card-title", text: "Data" });
		const total = all.reduce((n, s) => n + sessionMs(s, now), 0);
		const oldest = all.length ? all[all.length - 1].start : null;
		const info = card.createDiv({ cls: "wd-muted wd-data-info" });
		info.setText(
			all.length
				? `${all.length} session${all.length === 1 ? "" : "s"} · ${formatDuration(total)} logged since ${dayKey(oldest as Date)}`
				: "Nothing logged yet."
		);
		const btn = card.createEl("button", { cls: "mod-cta wd-data-btn" });
		setIcon(btn.createSpan("wd-customize-icon"), "table");
		btn.createSpan({ text: "View all data" });
		btn.addEventListener("click", () => new DataModal(this.plugin.app, this.plugin, this.dashId).open());
	}

	private renderSessions(
		el: HTMLElement,
		all: Session[],
		now: Date,
		filter: { day: string | null; subject: string | null; kind: WorkKind | null; task: string | null }
	): void {
		const card = el.createDiv("wd-card");
		const head = card.createDiv("wd-card-head");
		head.createDiv({ cls: "wd-card-title", text: "Sessions" });

		const filtered = !!(filter.day || filter.subject || filter.kind || filter.task);
		let list = all;
		if (filter.day) list = list.filter((s) => dayKey(s.start) === filter.day);
		if (filter.subject) list = list.filter((s) => (s.subject.trim() || NO_SUBJECT) === filter.subject);
		if (filter.kind) list = list.filter((s) => s.kind === filter.kind);
		if (filter.task) list = list.filter((s) => (s.task.trim() || NO_TASK) === filter.task);

		if (filtered) {
			const chips = head.createDiv("wd-filters");
			const mk = (label: string, clear: () => void) => {
				const c = chips.createEl("button", { cls: "wd-filter" });
				c.createSpan({ text: label });
				const x = c.createSpan("wd-filter-x");
				setIcon(x, "x");
				c.addEventListener("click", clear);
			};
			if (filter.day) {
				mk(dayLabel(dateFromKey(filter.day), now), () => this.plugin.setFilter(this.dashId, { day: null }));
			}
			if (filter.subject) {
				mk(filter.subject, () => this.plugin.setFilter(this.dashId, { subject: null }));
			}
			if (filter.kind) {
				mk(KIND_LABELS[filter.kind], () => this.plugin.setFilter(this.dashId, { kind: null }));
			}
			if (filter.task) {
				mk(filter.task, () => this.plugin.setFilter(this.dashId, { task: null }));
			}
		} else if (all.length > SESSIONS_SHOWN) {
			const toggle = head.createEl("button", {
				cls: "wd-link",
				text: this.showAll ? "Show fewer" : `Show all (${all.length})`,
			});
			toggle.addEventListener("click", () => {
				this.showAll = !this.showAll;
				this.render();
			});
		}

		if (list.length === 0) {
			card.createDiv({
				cls: "wd-empty",
				text: filtered ? "No sessions match this filter." : "No sessions yet. Choose billable, non-billable or self task, pick a project and press the play button.",
			});
			return;
		}

		const dayTotals = new Map<string, number>();
		for (const s of list) {
			const k = dayKey(s.start);
			dayTotals.set(k, (dayTotals.get(k) ?? 0) + sessionMs(s, now));
		}
		const shown = filtered || this.showAll ? list : list.slice(0, SESSIONS_SHOWN);
		let lastDay = "";
		for (const s of shown) {
			const k = dayKey(s.start);
			if (k !== lastDay) {
				lastDay = k;
				const h = card.createDiv("wd-day-head");
				h.createSpan({ text: dayLabel(s.start, now) });
				h.createSpan({ cls: "wd-muted", text: formatDuration(dayTotals.get(k) ?? 0) });
			}
			const color = subjectColor(s.subject);
			const row = card.createDiv("wd-session");
			row.style.setProperty("--c", color);
			const main = row.createDiv("wd-session-main");
			const title = main.createDiv("wd-session-title");
			title.createSpan({ text: `Session ${s.session}` });
			if (!s.end) title.createSpan({ cls: "wd-badge", text: "running" });
			if (s.edited) title.createSpan({ cls: "wd-badge is-quiet", text: "edited" });
			main.createDiv({
				cls: "wd-session-meta",
				text: `${fmtTime(s.start)} – ${s.end ? fmtTime(s.end) : "now"} · ${formatDuration(sessionMs(s, now))}`,
			});
			const tags = main.createDiv("wd-session-tags");
			this.chip(tags, s.subject || NO_SUBJECT, color);
			this.chip(tags, KIND_LABELS[s.kind], KIND_COLORS[s.kind]);
			if (s.task) tags.createSpan({ cls: "wd-task-tag", text: s.task });
			if (s.note) tags.createSpan({ cls: "wd-session-note", text: s.note });

			const actions = row.createDiv("wd-actions");
			const edit = actions.createEl("button", { cls: "wd-icon-btn", attr: { "aria-label": "Edit session" } });
			setIcon(edit, "pencil");
			edit.addEventListener("click", () => new EditSessionModal(this.plugin.app, this.plugin, s).open());
			const del = actions.createEl("button", { cls: "wd-icon-btn", attr: { "aria-label": "Delete session" } });
			setIcon(del, "trash-2");
			del.addEventListener("click", () =>
				new ConfirmModal(
					this.plugin.app,
					"Delete session?",
					`Session ${s.session} on ${dayKey(s.start)} will be moved to the trash.`,
					"Delete",
					() => void this.plugin.store.remove(s)
				).open()
			);
		}
	}
}
