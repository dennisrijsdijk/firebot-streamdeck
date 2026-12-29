import { sendOptions, timed } from "../diagnostics";
import streamDeck, { action, KeyDownEvent, SendToPluginEvent } from "@elgato/streamdeck";
import { BaseAction } from "../base-action";
import { JsonValue } from "@elgato/utils";
import firebotManager from "../firebot-manager";
import { FirebotInstance } from "../types/firebot";
import { findAndReplaceVariables } from "../variables";

@action({ UUID: "gg.dennis.firebot.presetlist" })
export class PresetListAction extends BaseAction<PresetListActionSettings> {
	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, BaseActionSettings<PresetListActionSettings>>): Promise<void> {
		if (!ev.payload || typeof ev.payload !== "object" || !("event" in ev.payload) || ev.payload.event !== "getPresetLists") {
			return;
		}

		// The inspector already knows its endpoint. Waiting on getSettings here
		// can leave a datasource request unanswered on OpenDeck.
		const { endpoint, requestId } = ev.payload;
		await this.waitUntilReady();
		let instance: FirebotInstance | undefined;
		let failed = false;
		try {
			instance = firebotManager.getInstance(typeof endpoint === "string" ? endpoint : "");
			await firebotManager.loadPresetLists(instance);
		} catch (error) {
			failed = true;
			streamDeck.logger.error(`Failed to load presets for ${endpoint}: ${error}`);
		}

		// The SDK routes replies to whichever inspector is currently visible.
		if (streamDeck.ui.action?.id !== ev.action.id) return;

		const items = Object.values(instance?.data.presetEffectLists ?? {}).map(list => ({
			label: list.name,
			value: list.id,
			argumentNames: list.argumentNames,
		}));
		const reply = { event: "getPresetLists", requestId, failed, items };
		await sendOptions(reply, instance?.endpoint);
	}

	override async onKeyDown(ev: KeyDownEvent<BaseActionSettings<PresetListActionSettings>>): Promise<void> {
		await this.waitUntilReady();
		let instance: FirebotInstance;

		try {
			instance = firebotManager.getInstance(ev.payload.settings.endpoint || "");
		} catch {
			streamDeck.logger.error(`No Firebot instance found for endpoint: ${ev.payload.settings.endpoint}`);
			return ev.action.showAlert();
		}

		const presetListId = ev.payload.settings.action?.id;
		const presetListArgs = ev.payload.settings.action?.arguments || {};
		if (!presetListId) {
			streamDeck.logger.error(`No preset effect list ID set for action ${ev.action.id}`);
			return ev.action.showAlert();
		}

		Object.entries(presetListArgs).forEach(async ([key, value]) => {
			if (typeof value !== "string") {
				return;
			}
			
			const rawValue = await findAndReplaceVariables(value, { instance, settings: ev.payload.settings, actionId: ev.action.manifestId });
			presetListArgs[key] = typeof rawValue === "string" ? rawValue : JSON.stringify(rawValue);
		});

		timed(`Action ${ev.action.id} effects.runPresetEffectList at ${instance.endpoint}`, () => instance.client.effects.runPresetEffectList(presetListId, false, presetListArgs)).catch((err) => {
			streamDeck.logger.error(`Failed to run preset effect list: ${err.message}`);
			ev.action.showAlert();
		});
	}
}