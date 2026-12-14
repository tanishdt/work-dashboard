# Work Dashboard for Obsidian

**A work-time tracker that lives inside your Obsidian vault.** Press play when you start working, press stop when you finish. Work Dashboard turns those sessions into a colorful dashboard with a daily goal, streak, graphs, a billable / non-billable / self-task split and a full history, all inside a normal note.

- **One plugin, nothing else to install.** No Dataview, no templates, no accounts.
- **Works everywhere Obsidian does:** desktop, tablet and phone, light and dark themes.
- **As many dashboards as you like.** One per job, client group or side business. Each keeps its own sessions, projects, goal and streak rules.
- **Your data stays yours.** Every session is a plain Markdown note in your vault. The plugin makes no network requests.
- **Updates improve your dashboards automatically.** The dashboard is drawn by the plugin, and your session notes are never rewritten.

It looks and behaves exactly like its sibling, Study Dashboard, so if you use both, nothing needs relearning. The two plugins keep separate data.

Jump to [Installation](#installation) (BRAT is the recommended way) or read on for a tour.

If you’re tracking time for clients, see the [worked guide to billable hours by project](https://tools.tanish.digital/blog/obsidian/work-dashboard/track-billable-hours-by-project/). It covers what to check in the session log before you use a CSV export for an invoice.

---

## Latest release

[0.2.0](https://github.com/tanishdt/work-dashboard/releases/tag/0.2.0)

Open a task from **My Tasks** to edit its linked Markdown note and review when the task was created, last completed, or updated. **Save note** preserves the task’s properties. See [the task workflow](#tasks-every-task-is-a-note).

## A tour of the dashboard

### Log a session and see where you stand today

The top card is where you log time.

- Press the round **play** button to start a session and **stop** to finish it. The clock counts up live. Sessions are named *Session 1, 2, 3...* and the numbering starts again every day.
- Choose the **type of work** before you start:
  - **Billable**: work you charge for.
  - **Non-billable**: work for clients or the business that you don't charge for (admin, meetings, pitches).
  - **Self task**: your own tasks, neither billable nor non-billable (learning, planning, tidying up).
- Pick a **project / client** and a **task type** (for example Development, Meeting, Admin), and optionally add a **note**. Both boxes are searchable: type to filter, press Enter to pick one, or choose *Add “your text”* to create a new entry on the spot. The last choices are remembered for next time.
- The **ring on the left shows today's progress towards your daily goal**: time worked today divided by the goal. With a 6 hour goal, 3 hours worked reads 50%. It turns green at 100%, never goes above 100%, and starts again from 0% every morning. Click the ring (or *Goal 6h/day · change*) to set the goal for this dashboard in minutes. `0` turns the goal off.
- Under the card, four **stat tiles** show **Today**, **This week** and **This month** (the last two compared with the same stretch of the previous period) and your **Streak**. The small pencil on the Streak tile opens the streak settings.

### Tasks: every task is a note

The **My Tasks** card is your work to-do list. Type a task, optionally pick a project and a due date, and press Enter.

- **Each task is a note** in your vault (`Work Logs/<dashboard>/Tasks/`). Add as many details as you like inside it: checklists, links, meeting notes, anything.
- **Click a task title** (or its info button) to see details and edit that task’s existing Markdown note without leaving the dashboard. **Save note** saves only the body and preserves the note’s properties. Choose **Open note** for the full Obsidian editor in a new tab.
- **Hover a task** and the usual Obsidian page-preview popup shows what is inside the note, without leaving the dashboard. (It uses the core *Page preview* plugin, so keep that enabled. Under *Page preview* you can also choose whether Ctrl/Cmd must be held for Work Dashboard tasks. By default it isn't.)
- Tick the circle to mark a task **done** (it stays in the note as `status: "done"`). Switch between **Open**, **Done** and **All**. Open tasks are sorted by due date, and overdue ones are flagged in red.
- The pop-up shows status, project, due date, the note contents, when you added the task, the last dashboard status change (or creation for a new task), the last time you checked it off, and when Obsidian last modified the note. Reopening a task keeps its last completion time; ticking it off again records the new time. Old tasks show their saved dates without inventing a time.
- The command **Add work task** adds one from anywhere. Deleting a task moves its note to the trash. Renaming the note renames the task.

### Streak rules for work

Work days are different from study days, so the streak has three settings per dashboard (pencil on the Streak tile):

- **Minimum per day.** Default 240 minutes (4 hours).
- **What counts:** all work time (default), billable time only, or billable + non-billable (self tasks left out).
- **Skip weekends.** When on, a Saturday or Sunday without work does not break the streak.

### See your trend and what you spent time on

- The **Work time** graph shows the last 7, 14 or 30 days. Each bar is **stacked by project** in that project's color, and the dashed green line is your daily goal. Hover or tap a bar for details, click it to filter the session list.
- **By project** ranks your projects and clients by time, with the number of days you worked on each and its share. Switch between **Week**, **Month** and **All**. The gear manages the project list.
- **Time split** shows one bar divided into billable, non-billable and self-task time, then your **task types** ranked by time. Click a type or a task to filter the sessions. The gear manages task types.

### Spot your consistency

The **Activity** heatmap has one square per day for the last 26 weeks. The darker the green, the closer you got to your goal that day. Hover for the day's total, click a square to list that day's sessions.

### Review, edit and fix any session

Every session is listed newest first, grouped by day with each day's total, with its project, type and task shown as chips. Use the **pencil** to change the date, start, end, project, type, task type or note (for example when you forgot to press stop), and the **bin** to delete. Edited sessions get an *edited* badge, and each edit is recorded in the session's note.

### And more

- **View all data:** the **Data** card opens a searchable, sortable table of every session, with **Copy CSV** and **Save CSV to vault**.
- **Make it yours:** **Customize layout** lets you drag sections around with a smooth animation, hide them, and resize each one (⅓, ½, ⅔ or full width), by buttons or by dragging the right edge. The **Width** box sets how much of a wide monitor the dashboard uses (75% by default); use the − and + buttons or type a number.
- **Several dashboards:** each with its own sessions, projects, task types, goal, streak rules, width and layout.

---

## Using it in detail

**Start / stop.** A session note is created the moment you press play, so even if Obsidian closes, the start time is safe. A session that runs past midnight counts towards the day it started. A dashboard can have one running session at a time. On desktop, the status bar shows a live timer.

**Forgot to stop?** After 12 hours the dashboard warns you, and pressing stop asks when you really finished.

**Editing history.** Every change writes a line at the bottom of that session's note, for example:

```
## Edit history

- 2026-12-10 18:40 — end: 17:00 → 17:45; type: Billable → Non-billable
```

**Projects and task types** work like tags. Each has a stable color. Removing one only removes it from the list: past sessions keep it and the stats still count them. Names ignore upper/lower case.

**Deleting.** Sessions are kept until you delete them (the bin moves the note to your trash).

### Where your data lives

Each session is a note at `Work Logs/<dashboard id>/YYYY-MM-DD Session N.md`, and each task is a note at `Work Logs/<dashboard id>/Tasks/<title>.md`. A session looks like this:

```yaml
---
dashboard: "client-work"
session: 2
date: 2026-12-10
start: "2026-12-10T14:00:00"
end: "2026-12-10T16:15:00"
duration: 135
project: "Acme"
type: "billable"      # billable | nonbillable | self
task: "Development"
note: "Invoice module"
edited: false
---
```

Change the folder in the plugin settings. Updates never rewrite these notes.

### Settings

Global defaults: sessions folder, week start, daily goal (default 6 hours), streak minimum (default 4 hours), dashboard width. Each dashboard overrides goal, streak rules, width, layout, projects and task types on its own.

### Custom blocks (optional)

The default `work-dashboard` block draws everything and updates with the plugin. If you prefer your own arrangement, run **Convert dashboard to custom blocks**. After an update, **Update custom dashboard** adds any new blocks at the end.

---

## Installation

### With BRAT (recommended: installs and auto-updates)

1. Install **BRAT** from Community plugins and enable it.
2. Open *BRAT → Add beta plugin* and enter `tanishdt/work-dashboard`.
3. Enable **Work Dashboard** in Community plugins.

### Manual

Download `main.js`, `manifest.json` and `styles.css` from the latest release into `<vault>/.obsidian/plugins/work-dashboard/` and enable the plugin.

### First dashboard

Open a note, run the command **Create work dashboard**, and give it a name. Repeat for as many dashboards as you want.

---

## Development

```
npm install
npm test        # unit tests for the stats, edit and layout logic
npm run build   # type-check and bundle main.js
```

For a new release, build and test the plugin, match the release tag to the version in `manifest.json` (for example `0.1.0`), and attach `main.js`, `manifest.json`, and `styles.css` to the GitHub release.

MIT licensed.

Maintained by [Tanish Vijay](https://www.tanish.digital/).

## Reuse and attribution

This plugin was created by [Tanish Vijay](https://tanish.digital/). Under the [MIT License](LICENSE), you must retain the original copyright and license notices in all copies or substantial portions of the software. If you publish a fork or build on this plugin, a credit in your README such as “Based on work by Tanish Vijay” is appreciated.
