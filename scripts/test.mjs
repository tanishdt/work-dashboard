// Tests for the pure logic (stats + edit/layout helpers). Run: npm test
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = mkdtempSync(join(tmpdir(), "sd-test-"));

async function load(name) {
	const outfile = join(out, name + ".mjs");
	await esbuild.build({
		entryPoints: [join(root, "src", name + ".ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		outfile,
		logLevel: "silent",
	});
	return import(pathToFileURL(outfile).href);
}

const stats = await load("stats");
const logic = await load("logic");

let passed = 0;
const test = (name, fn) => {
	try {
		fn();
		passed++;
		console.log("ok  - " + name);
	} catch (e) {
		console.error("FAIL - " + name + "\n" + e.stack);
		process.exitCode = 1;
	}
};

const D = (y, m, d, h = 0, mi = 0, s = 0) => new Date(y, m - 1, d, h, mi, s);
const sess = (start, end, subject = "", kind = "billable", task = "") => ({ start, end, subject, kind, task, session: 1, note: "" });
const HOUR = 3600000;

test("stamp round trip is local and exact", () => {
	const d = D(2026, 12, 9, 18, 30, 15);
	assert.equal(stats.localStamp(d), "2026-12-09T18:30:15");
	assert.equal(stats.parseStamp("2026-12-09T18:30:15").getTime(), d.getTime());
	assert.equal(stats.parseStamp("2026-12-09T18:30").getHours(), 18);
	assert.equal(stats.parseStamp(""), null);
	assert.equal(stats.parseStamp(null), null);
});

test("totals per day group by the start date", () => {
	const now = D(2026, 12, 9, 20);
	const totals = stats.totalsByDay(
		[
			sess(D(2026, 12, 9, 9), D(2026, 12, 9, 10)),
			sess(D(2026, 12, 9, 11), D(2026, 12, 9, 12, 30)),
			sess(D(2026, 12, 8, 23), D(2026, 12, 9, 1)),
		],
		now
	);
	assert.equal(totals.get("2026-12-09"), 2.5 * HOUR);
	assert.equal(totals.get("2026-12-08"), 2 * HOUR);
});

test("a running session counts up to now", () => {
	const now = D(2026, 12, 9, 10, 30);
	const totals = stats.totalsByDay([sess(D(2026, 12, 9, 10), null)], now);
	assert.equal(totals.get("2026-12-09"), 30 * 60000);
});

test("week starts on Monday or Sunday", () => {
	const wed = D(2026, 12, 9, 15); // Wednesday
	assert.equal(stats.dayKey(stats.startOfWeek(wed, 1)), "2026-12-07");
	assert.equal(stats.dayKey(stats.startOfWeek(wed, 0)), "2026-12-06");
	const sun = D(2026, 12, 13);
	assert.equal(stats.dayKey(stats.startOfWeek(sun, 1)), "2026-12-07");
});

test("sumRange is inclusive and supports open ends", () => {
	const totals = new Map([
		["2026-12-01", 1],
		["2026-12-05", 2],
		["2026-12-09", 4],
	]);
	assert.equal(stats.sumRange(totals, D(2026, 12, 5), null), 6);
	assert.equal(stats.sumRange(totals, D(2026, 12, 9), D(2026, 12, 9)), 4);
	assert.equal(stats.sumRange(totals, null, null), 7);
});

test("streak: continues through today, survives an unfinished today, breaks on gaps", () => {
	const min = 30 * 60000;
	const day = (d) => [`2026-12-${String(d).padStart(2, "0")}`, HOUR];
	const today = D(2026, 12, 9, 12);

	assert.deepEqual(stats.streaks(new Map([day(7), day(8), day(9)]), today, min), { current: 3, best: 3 });
	// nothing logged yet today: streak from yesterday stays alive
	assert.deepEqual(stats.streaks(new Map([day(7), day(8)]), today, min), { current: 2, best: 2 });
	// missed yesterday: streak is over
	assert.deepEqual(stats.streaks(new Map([day(5), day(6), day(7), day(9)]), today, min), { current: 1, best: 3 });
	assert.deepEqual(stats.streaks(new Map([day(5), day(6)]), today, min), { current: 0, best: 2 });
	// below the minimum doesn't count
	assert.deepEqual(stats.streaks(new Map([["2026-12-09", 10 * 60000]]), today, min), { current: 0, best: 0 });
	// month boundary
	const t2 = D(2027, 1, 2, 9);
	assert.equal(
		stats.streaks(new Map([["2026-12-31", HOUR], ["2027-01-01", HOUR], ["2027-01-02", HOUR]]), t2, min).current,
		3
	);
});

test("subject breakdown: totals, distinct days, range filter, no-subject bucket", () => {
	const now = D(2026, 12, 9, 20);
	const rows = stats.subjectBreakdown(
		[
			sess(D(2026, 12, 9, 9), D(2026, 12, 9, 10), "Ethics"),
			sess(D(2026, 12, 9, 11), D(2026, 12, 9, 12), "Ethics"),
			sess(D(2026, 12, 8, 9), D(2026, 12, 8, 9, 30), "FRA"),
			sess(D(2026, 12, 8, 14), D(2026, 12, 8, 15), ""),
			sess(D(2026, 11, 1, 9), D(2026, 11, 1, 10), "Ethics"),
		],
		D(2026, 12, 1),
		now
	);
	assert.deepEqual(
		rows.map((r) => [r.subject, r.ms / 60000, r.days, r.sessions]),
		[
			["Ethics", 120, 1, 2],
			["No project", 60, 1, 1],
			["FRA", 30, 1, 1],
		]
	);
	const allTime = stats.subjectBreakdown([sess(D(2026, 11, 1, 9), D(2026, 11, 1, 10), "Ethics")], null, now);
	assert.equal(allTime.length, 1);
});

test("lastNDays has n entries ending today", () => {
	const days = stats.lastNDays(new Map([["2026-12-09", 5]]), 14, D(2026, 12, 9, 12));
	assert.equal(days.length, 14);
	assert.equal(days[13].key, "2026-12-09");
	assert.equal(days[13].ms, 5);
	assert.equal(days[0].key, "2026-11-26");
});

test("formatting", () => {
	assert.equal(stats.formatDuration(0), "0m");
	assert.equal(stats.formatDuration(10000), "<1m");
	assert.equal(stats.formatDuration(45 * 60000), "45m");
	assert.equal(stats.formatDuration(65 * 60000), "1h 05m");
	assert.equal(stats.formatClock(3725000), "01:02:05");
});

test("session numbering restarts each day and fills from the highest number", () => {
	const existing = [
		{ start: D(2026, 12, 9, 9), session: 1 },
		{ start: D(2026, 12, 9, 11), session: 2 },
		{ start: D(2026, 12, 8, 9), session: 5 },
	];
	assert.equal(logic.nextSessionNumber(existing, "2026-12-09"), 3);
	assert.equal(logic.nextSessionNumber(existing, "2026-12-10"), 1);
	assert.equal(logic.nextSessionNumber(existing, "2026-12-08"), 6);
});

test("edit plan: no changes", () => {
	const s = sess(D(2026, 12, 9, 18, 0, 20), D(2026, 12, 9, 19, 0, 40), "Ethics");
	s.note = "ch 1";
	const p = logic.planEdit(s, { date: "2026-12-09", startTime: "18:00", endTime: "19:00", subject: "Ethics", kind: "billable", task: "", note: "ch 1" });
	assert.deepEqual(p.changes, []);
	assert.equal(p.start, s.start); // seconds preserved
	assert.equal(p.end, s.end);
});

test("edit plan: time change records old and new", () => {
	const s = sess(D(2026, 12, 9, 18, 0), D(2026, 12, 9, 19, 0), "Ethics");
	s.note = "";
	const p = logic.planEdit(s, { date: "2026-12-09", startTime: "18:15", endTime: "19:30", subject: "Ethics", kind: "billable", task: "", note: "" });
	assert.deepEqual(p.changes, ["start: 18:00 → 18:15", "end: 19:00 → 19:30"]);
	assert.equal(p.dateChanged, false);
});

test("edit plan: date change, midnight crossing, running session, stopping", () => {
	const s = sess(D(2026, 12, 9, 22, 0), D(2026, 12, 9, 23, 0), "A");
	s.note = "";
	const moved = logic.planEdit(s, { date: "2026-12-08", startTime: "22:00", endTime: "01:00", subject: "A", kind: "billable", task: "", note: "" });
	assert.equal(moved.dateChanged, true);
	assert.equal(stats.dayKey(moved.end), "2026-12-09"); // ends after midnight
	assert.ok(moved.changes[0].startsWith("date: 2026-12-09 → 2026-12-08"));

	const running = sess(D(2026, 12, 9, 22, 0), null, "A");
	running.note = "";
	const stopped = logic.planEdit(running, { date: "2026-12-09", startTime: "22:00", endTime: "23:10", subject: "A", kind: "billable", task: "", note: "" });
	assert.deepEqual(stopped.changes, ["end: running → 23:10"]);
	const back = logic.planEdit(s, { date: "2026-12-09", startTime: "22:00", endTime: "", subject: "A", kind: "billable", task: "", note: "" });
	assert.equal(back.end, null);
});

test("edit plan: subject and note changes", () => {
	const s = sess(D(2026, 12, 9, 9), D(2026, 12, 9, 10), "");
	s.note = "old";
	const p = logic.planEdit(s, { date: "2026-12-09", startTime: "09:00", endTime: "10:00", subject: "FRA", kind: "billable", task: "", note: "new" });
	assert.deepEqual(p.changes, ['project: (empty) → "FRA"', 'note: "old" → "new"']);
	const q = logic.planEdit(s, { date: "2026-12-09", startTime: "09:00", endTime: "10:00", subject: "", kind: "self", task: "Admin", note: "old" });
	assert.deepEqual(q.changes, ["type: Billable → Self task", 'task: (empty) → "Admin"']);
});

test("edit history is appended under one heading", () => {
	const a = logic.appendHistory("---\nx: 1\n---\n\n", "- one");
	assert.ok(a.endsWith("## Edit history\n\n- one\n"));
	const b = logic.appendHistory(a, "- two");
	assert.equal(b.split("## Edit history").length, 2);
	assert.ok(b.endsWith("- one\n- two\n"));
});

test("session note frontmatter is valid and quotes user text", () => {
	const text = logic.buildContent({
		dashboardId: "cfa",
		session: 2,
		start: D(2026, 12, 9, 18, 0),
		end: null,
		subject: 'Ethics: "Part" 1',
		kind: "nonbillable",
		task: "Meeting",
		note: "line # with: colon",
		edited: false,
	});
	assert.ok(text.startsWith("---\ndashboard: \"cfa\"\nsession: 2\ndate: 2026-12-09\n"));
	assert.ok(text.includes('project: "Ethics: \\"Part\\" 1"'));
	assert.ok(text.includes('type: "nonbillable"'));
	assert.ok(text.includes('task: "Meeting"'));
	assert.ok(text.includes('end: ""'));
	assert.ok(text.includes('start: "2026-12-09T18:00:00"'));
});

test("convert to custom blocks and add missing ones later", () => {
	const note = "# Dash\n\n```work-dashboard\nid: cfa\n```\n\nafter";
	const conv = logic.convertToCustom(note);
	assert.equal(conv.count, 1);
	assert.ok(!conv.text.includes("work-dashboard"));
	for (const k of ["timer", "stats", "tasks", "graph", "subjects", "split", "heatmap", "sessions", "data"]) {
		assert.ok(conv.text.includes("```work-" + k + "\nid: cfa\n```"), k);
	}
	assert.ok(conv.text.endsWith("after"));
	assert.deepEqual(logic.findMissing(conv.text), []);

	// simulate an older custom layout that lacks the graph block
	const old = conv.text.replace(/## Work time\n\n```work-graph\nid: cfa\n```\n/, "");
	assert.deepEqual(logic.findMissing(old), [{ id: "cfa", missing: ["graph"] }]);
	// untouched when no id
	assert.equal(logic.convertToCustom("```work-dashboard\n```").count, 0);
});

test("ids and slugs", () => {
	assert.equal(logic.parseId("id: cfa-l1\n"), "cfa-l1");
	assert.equal(logic.parseId('ID: "ca_final"'), "ca_final");
	assert.equal(logic.parseId("nothing"), null);
	assert.equal(logic.slugify("CA Finals 2027!"), "ca-finals-2027");
	assert.equal(logic.slugify("???"), "work");
});


test("subject colors are stable, case-insensitive and empty means none", () => {
	assert.equal(stats.subjectHue(""), null);
	assert.equal(stats.subjectHue("  "), null);
	assert.equal(stats.subjectHue("Ethics"), stats.subjectHue("ethics"));
	assert.equal(stats.subjectColor("Ethics"), stats.subjectColor("ETHICS"));
	assert.match(stats.subjectColor("FRA"), /^hsl\(\d+ 68% 56%\)$/);
	assert.equal(stats.subjectColor(""), "var(--text-faint)");
	assert.equal(stats.labelColor("No project"), "var(--text-faint)");
});

test("per-day per-subject totals", () => {
	const now = D(2026, 12, 9, 20);
	const m = stats.daySubjectMs(
		[
			sess(D(2026, 12, 9, 9), D(2026, 12, 9, 10), "Ethics"),
			sess(D(2026, 12, 9, 11), D(2026, 12, 9, 11, 30), "Ethics"),
			sess(D(2026, 12, 9, 12), D(2026, 12, 9, 13), ""),
		],
		now
	);
	const day = m.get("2026-12-09");
	assert.equal(day.get("Ethics"), 1.5 * HOUR);
	assert.equal(day.get("No project"), HOUR);
});

test("week and month comparisons use the same stretch of the previous period", () => {
	const wed = D(2026, 12, 9, 12); // Monday-start week => Mon, Tue, Wed elapsed
	const totals = new Map([
		["2026-12-07", HOUR],
		["2026-12-08", HOUR],
		["2026-12-09", HOUR],
		["2026-11-30", 2 * HOUR],
		["2026-12-01", HOUR],
		["2026-12-02", HOUR],
		["2026-12-03", 5 * HOUR], // later in the previous week: must not count
	]);
	const w = stats.weekToDate(totals, wed, 1);
	assert.equal(w.cur, 3 * HOUR);
	assert.equal(w.prev, 4 * HOUR);
	assert.equal(stats.pctChange(w.cur, w.prev), -25);

	// 31 March compared with all of February (28 days in 2026)
	const mar31 = D(2026, 3, 31, 12);
	const mt = new Map([
		["2026-02-28", HOUR],
		["2026-03-01", HOUR],
		["2026-03-31", 2 * HOUR],
	]);
	const m = stats.monthToDate(mt, mar31);
	assert.equal(m.cur, 3 * HOUR);
	assert.equal(m.prev, HOUR);
	assert.equal(stats.pctChange(m.cur, m.prev), 200);
	assert.equal(stats.pctChange(5, 0), null);
});

test("heatmap levels follow the daily goal", () => {
	const goal = 2 * HOUR;
	assert.equal(stats.heatLevel(0, goal), 0);
	assert.equal(stats.heatLevel(10 * 60000, goal), 1);
	assert.equal(stats.heatLevel(45 * 60000, goal), 2);
	assert.equal(stats.heatLevel(90 * 60000, goal), 3);
	assert.equal(stats.heatLevel(2 * HOUR, goal), 4);
	assert.equal(stats.heatLevel(5 * HOUR, goal), 4);
});


test("layout: defaults, old layouts get new sections in a sensible place, unknown ones dropped", () => {
	const d = logic.resolveLayout(undefined);
	assert.deepEqual(d.order, ["timer", "stats", "tasks", "graph", "subjects", "split", "heatmap", "sessions", "data"]);
	assert.deepEqual(d.hidden, []);
	assert.deepEqual(d.half, ["graph", "subjects"]);

	// a layout saved before the heatmap existed, with a junk entry
	const old = logic.resolveLayout({
		order: ["sessions", "timer", "stats", "graph", "subjects", "bogus"],
		hidden: ["bogus", "stats"],
		half: ["graph"],
	});
	assert.deepEqual(old.order, ["sessions", "data", "timer", "stats", "tasks", "graph", "subjects", "split", "heatmap"]);
	assert.deepEqual(old.hidden, ["stats"]);
	assert.deepEqual(old.half, ["graph"]); // user's own choice kept
});

test("layout: move up/down skips hidden sections, drag moves to the target slot", () => {
	const base = logic.resolveLayout(undefined);
	const l = { ...base, hidden: ["tasks"] };
	assert.deepEqual(logic.moveSection(l, "stats", 1).order, ["timer", "graph", "tasks", "stats", "subjects", "split", "heatmap", "sessions", "data"]);
	assert.equal(logic.moveSection(base, "timer", -1), base); // already first
	assert.equal(logic.moveSection(base, "data", 1), base); // already last
	assert.deepEqual(logic.moveTo(base, "timer", "graph").order, ["stats", "tasks", "graph", "timer", "subjects", "split", "heatmap", "sessions", "data"]);
	assert.deepEqual(logic.moveTo(base, "sessions", "stats").order, ["timer", "sessions", "stats", "tasks", "graph", "subjects", "split", "heatmap", "data"]);
});

test("layout: hide and half-width toggles", () => {
	let l = logic.resolveLayout(undefined);
	l = logic.toggleHidden(l, "heatmap");
	assert.deepEqual(l.hidden, ["heatmap"]);
	l = logic.toggleHidden(l, "heatmap");
	assert.deepEqual(l.hidden, []);
	l = logic.toggleHalf(l, "heatmap");
	assert.ok(l.half.includes("heatmap"));
	l = logic.toggleHalf(l, "graph");
	assert.ok(!l.half.includes("graph"));
});

test("CSV export quotes commas, quotes and newlines; running sessions have no end", () => {
	const mk = (o) => ({ session: 1, start: new Date(2026, 11, 9, 9, 0), end: new Date(2026, 11, 9, 10, 30), subject: "Quants", kind: "billable", task: "Review", note: "", edited: false, ...o });
	const csv = logic.sessionsToCsv([
		mk({ note: 'ratios, "hard" ones\nretry', edited: true }),
		mk({ session: 2, end: null, subject: "", kind: "self", task: "" }),
	]);
	const lines = csv.split("\n");
	assert.equal(lines[0], "date,session,start,end,duration_min,project,type,task,note,edited");
	assert.ok(csv.includes('"ratios, ""hard"" ones\nretry"'));
	assert.ok(csv.includes("2026-12-09,1,2026-12-09T09:00:00,2026-12-09T10:30:00,90,Quants,Billable,Review"));
	assert.ok(csv.includes("2026-12-09,2,2026-12-09T09:00:00,,,,Self task,,,false"));
	assert.ok(csv.endsWith("\n"));
});

test("layout: block sizes snap to allowed widths and stay in sync with half", () => {
	let l = logic.resolveLayout(undefined);
	assert.equal(l.spans.graph, 6);
	assert.equal(l.spans.sessions, 12);
	l = logic.setSpan(l, "sessions", 7); // between 6 and 8, nearest is 6 or 8
	assert.ok([6, 8].includes(l.spans.sessions));
	l = logic.setSpan(l, "stats", 5);
	assert.ok([4, 6].includes(l.spans.stats));
	l = logic.setSpan(l, "stats", 100);
	assert.equal(l.spans.stats, 12);
	l = logic.setSpan(l, "stats", 4);
	assert.equal(l.spans.stats, 4);
	assert.ok(!l.half.includes("stats"));
	l = logic.setSpan(l, "stats", 6);
	assert.ok(l.half.includes("stats"));
	// saved layouts round-trip, and old ones without spans fall back to half
	const re = logic.resolveLayout(l);
	assert.deepEqual(re.spans, l.spans);
	assert.equal(logic.resolveLayout({ half: ["heatmap"] }).spans.heatmap, 6);
});

test("streak: weekends can be skipped, and what counts depends on the setting", () => {
	const H = 3600000;
	// Fri Dec 4, Mon Dec 7, Tue Dec 8 worked; Sat and Sun empty. Today is Tue Dec 8.
	const totals = new Map([["2026-12-04", 5 * H], ["2026-12-07", 5 * H], ["2026-12-08", 5 * H]]);
	const today = D(2026, 12, 8, 12);
	assert.deepEqual(stats.streaks(totals, today, 4 * H), { current: 2, best: 2 });
	assert.deepEqual(stats.streaks(totals, today, 4 * H, true), { current: 3, best: 3 });
	// a missed weekday still breaks it
	const gap = new Map([["2026-12-03", 5 * H], ["2026-12-07", 5 * H]]);
	assert.deepEqual(stats.streaks(gap, D(2026, 12, 7, 12), 4 * H, true), { current: 1, best: 1 });
	// an unfinished weekend today does not break it
	assert.equal(stats.streaks(new Map([["2026-12-04", 5 * H]]), D(2026, 12, 6, 12), 4 * H, true).current, 1);
	assert.equal(stats.streaks(new Map([["2026-12-04", 5 * H]]), D(2026, 12, 6, 12), 4 * H, false).current, 0);

	const list = [{ kind: "billable" }, { kind: "nonbillable" }, { kind: "self" }];
	assert.equal(stats.streakSessions(list, "all").length, 3);
	assert.deepEqual(stats.streakSessions(list, "billable").map((s) => s.kind), ["billable"]);
	assert.deepEqual(stats.streakSessions(list, "client").map((s) => s.kind), ["billable", "nonbillable"]);
});

test("kind and task breakdowns: self tasks are their own bucket", () => {
	const now = D(2026, 12, 9, 20);
	const rows = [
		sess(D(2026, 12, 9, 9), D(2026, 12, 9, 11), "A", "billable", "Dev"),
		sess(D(2026, 12, 9, 12), D(2026, 12, 9, 13), "A", "nonbillable", "Meeting"),
		sess(D(2026, 12, 8, 9), D(2026, 12, 8, 9, 30), "", "self", ""),
		sess(D(2026, 11, 1, 9), D(2026, 11, 1, 10), "B", "billable", "Dev"),
	];
	const k = stats.kindBreakdown(rows, D(2026, 12, 1), now);
	assert.deepEqual(k.map((r) => [r.kind, r.ms / 60000, r.sessions]), [["billable", 120, 1], ["nonbillable", 60, 1], ["self", 30, 1]]);
	const all = stats.kindBreakdown(rows, null, now);
	assert.equal(all[0].ms / 60000, 180);
	const t = stats.taskBreakdown(rows, D(2026, 12, 1), now);
	assert.deepEqual(t.map((r) => [r.task, r.ms / 60000]), [["Dev", 120], ["Meeting", 60], ["No task type", 30]]);
});

test("task notes: safe file names, frontmatter, sorting", () => {
	assert.equal(logic.taskFileName('Fix: "login" #12 [urgent]/now'), "Fix login 12 urgent now");
	assert.equal(logic.taskFileName("   "), "Task");
	assert.ok(logic.taskFileName("x".repeat(300)).length <= 120);
	const text = logic.buildTaskContent({ dashboardId: "acme", project: 'A "B"', due: "2026-12-20", created: "2026-12-10" });
	assert.ok(text.startsWith("---\nwork_task: true\ndashboard: \"acme\"\nstatus: \"open\"\n"));
	assert.ok(text.includes('project: "A \\"B\\""'));
	assert.ok(text.includes('due: "2026-12-20"'));
	assert.ok(text.includes("## Details"));
	const T = (title, o = {}) => ({ path: title, dashboardId: "a", title, done: false, project: "", due: "", created: "2026-12-01", doneOn: "", ...o });
	const list = [
		T("nodue"),
		T("late", { due: "2026-12-05" }),
		T("soon", { due: "2026-12-09" }),
		T("finished", { done: true, doneOn: "2026-12-08" }),
		T("finished-later", { done: true, doneOn: "2026-12-09" }),
	];
	assert.deepEqual(logic.sortTasks(list, "open").map((t) => t.title), ["late", "soon", "nodue"]);
	assert.deepEqual(logic.sortTasks(list, "done").map((t) => t.title), ["finished-later", "finished"]);
	assert.deepEqual(logic.sortTasks(list, "all").map((t) => t.title), ["late", "soon", "nodue", "finished-later", "finished"]);
});

test("task timestamps keep clock time across time zones without upgrading date-only legacy data", () => {
	const stamp = "2026-12-12T13:01:02.345Z";
	assert.equal(logic.taskTimestamp(stamp), stamp);
	assert.equal(logic.taskTimestamp("2026-12-12T18:31:02.345+05:30"), stamp);
	assert.equal(logic.taskTimestamp(new Date(stamp)), stamp);
	assert.equal(logic.taskTimestamp("2026-12-12"), "");
	assert.equal(logic.taskTimestamp("2026-12-12T13:01:02"), "");
	assert.equal(logic.taskTimestamp("invalid"), "");
	const content = logic.buildTaskContent({ dashboardId: "work", project: "", due: "", created: "2026-12-12", createdAt: stamp });
	assert.ok(content.includes('created: "2026-12-12"'));
	assert.ok(content.includes('created_at: "' + stamp + '"'));
	assert.ok(content.includes('updated_at: "' + stamp + '"'));
	assert.ok(content.includes('done: ""'));
});

test("same-day task sorting uses exact creation and completion where available", () => {
	const entry = (title, n, done = false) => ({
		title, path: title, dashboardId: "work", done, project: "", due: "",
		created: "2026-12-12", doneOn: done ? "2026-12-12" : "",
		createdAt: n, updatedAt: n, completedAt: done ? n : "",
	});
	const a = "2026-12-12T07:10:00.000Z", b = "2026-12-12T16:12:00.000Z";
	for (const done of [false, true]) {
		const list = [entry("A older", a, done), entry("Z newer", b, done), entry("Legacy", "", done)];
		assert.deepEqual(logic.sortTasks(list, done ? "done" : "open").map(t => t.title), ["Z newer", "A older", "Legacy"]);
	}
});

console.log(`\n${passed} passed`);
