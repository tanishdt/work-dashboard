import { App, PluginSettingTab, Setting } from "obsidian";
import type WorkDashboardPlugin from "./main";
import { ConfirmModal, SubjectsModal } from "./modals";

export class WorkSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: WorkDashboardPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const settings = this.plugin.settings;

		new Setting(containerEl)
			.setName("Sessions folder")
			.setDesc(
				"Where session notes are stored. Each dashboard gets its own subfolder. Changing this does not move existing notes."
			)
			.addText((t) =>
				t.setValue(settings.rootFolder).onChange(async (v) => {
					settings.rootFolder = v.trim() || "Work Logs";
					await this.plugin.saveSettings();
					this.plugin.store.reindexAll();
				})
			);

		new Setting(containerEl)
			.setName("Week starts on")
			.addDropdown((d) =>
				d
					.addOption("1", "Monday")
					.addOption("0", "Sunday")
					.setValue(String(settings.weekStart))
					.onChange(async (v) => {
						settings.weekStart = v === "0" ? 0 : 1;
						await this.plugin.saveSettings();
						this.plugin.refresh();
					})
			);

		new Setting(containerEl)
			.setName("Daily goal (default)")
			.setDesc("Minutes you aim to work per day. Drives the goal ring, the goal line on the graph and the activity heatmap. Set 0 to turn it off. Each dashboard can use its own goal: click the ring on its top card.")
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.min = "0";
				t.setValue(String(settings.dailyGoalMinutes)).onChange(async (v) => {
					const n = Math.max(0, Math.round(Number(v)) || 0);
					settings.dailyGoalMinutes = n;
					await this.plugin.saveSettings();
					this.plugin.refresh();
				});
			});

		new Setting(containerEl)
			.setName("Dashboard width (default)")
			.setDesc("How much of the window the dashboard uses on wide screens. Each dashboard also has its own slider at the top. Narrow windows and phones always use the full width.")
			.addSlider((s) =>
				s
					.setLimits(50, 100, 5)
					.setValue(settings.dashboardWidthPct)
					.setDynamicTooltip()
					.onChange(async (v) => {
						settings.dashboardWidthPct = v;
						await this.plugin.saveSettings();
						this.plugin.refresh();
					})
			);

		new Setting(containerEl)
			.setName("Streak minimum (default)")
			.setDesc("Default minutes you need to work in a day for it to count towards your streak. Each dashboard can override this (and choose what counts and whether weekends are skipped) with the pencil on its Streak tile.")
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.min = "1";
				t.setValue(String(settings.streakMinMinutes)).onChange(async (v) => {
					const n = Math.max(1, Math.round(Number(v)) || 240);
					settings.streakMinMinutes = n;
					await this.plugin.saveSettings();
					this.plugin.refresh();
				});
			});

		new Setting(containerEl).setName("Dashboards").setHeading();
		const dashboards = Object.values(settings.dashboards);
		if (dashboards.length === 0) {
			containerEl.createEl("p", {
				cls: "setting-item-description",
				text: "None yet. Open a note and run the command “Create work dashboard”.",
			});
		}
		for (const d of dashboards) {
			new Setting(containerEl)
				.setName(d.name)
				.setDesc(`${d.subjects.length} project${d.subjects.length === 1 ? "" : "s"} · ${d.tasks.length} task type${d.tasks.length === 1 ? "" : "s"} · id: ${d.id}`)
				.addButton((b) =>
					b.setButtonText("Projects").onClick(() => new SubjectsModal(this.app, this.plugin, d.id, "projects").open())
				)
				.addButton((b) =>
					b.setButtonText("Task types").onClick(() => new SubjectsModal(this.app, this.plugin, d.id, "tasks").open())
				)
				.addButton((b) =>
					b
						.setButtonText("Forget")
						.setWarning()
						.onClick(() =>
							new ConfirmModal(
								this.app,
								"Forget dashboard?",
								`“${d.name}” will be removed from this list. Your session notes are not deleted.`,
								"Forget",
								async () => {
									await this.plugin.forgetDashboard(d.id);
									this.display();
								}
							).open()
						)
				);
		}
	}
}
