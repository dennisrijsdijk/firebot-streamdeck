import { sendOptions, timed } from "./diagnostics";
import streamDeck from "@elgato/streamdeck";
import { CommandDefinition, Counter, EffectQueueConfig, FirebotClient, WebsocketCustomRole, WebsocketCustomVariable, WebsocketPresetEffectList } from "@dennisrijsdijk/node-firebot";
import { FirebotInstance } from "./types/firebot";
import EventEmitter from "events";

type FirebotManagerEvents = {
    variablesDataUpdated: FirebotInstance;
}

class FirebotManager {
    private _instances: Record<string, FirebotInstance>;
    private _eventEmitter: EventEmitter;
    private _defaultEndpoint: string = "localhost";
    private _ready = false;

    constructor() {
        this._instances = {};
        this._eventEmitter = new EventEmitter();

        streamDeck.ui.onSendToPlugin(async (ev) => {
            if (ev.payload && typeof ev.payload === "object" && "event" in ev.payload && ev.payload.event === "getInstances") {
                await this.waitUntilReady();
                await this.sendInstancesUpdated();
            }
        });

        streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>(async (ev) => {
            await this.applySettings(ev.settings);
        });
    }

    public async initialize(): Promise<void> {
        const savedSettings = await timed("Read global settings", () => streamDeck.settings.getGlobalSettings<GlobalSettings>());
        const settings: GlobalSettings = {
            defaultEndpoint: savedSettings.defaultEndpoint || savedSettings.instances?.[0]?.endpoint || "localhost",
            instances: savedSettings.instances ?? [{ endpoint: "localhost", name: "Localhost" }],
        };

        await this.applySettings(settings, false);
        this._ready = true;

        if (!savedSettings.defaultEndpoint || !savedSettings.instances) {
            await streamDeck.settings.setGlobalSettings<GlobalSettings>(settings);
        }
    }

    public async waitUntilReady(): Promise<void> {
        while (!this._ready) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    public async applySettings(settings: Partial<GlobalSettings>, isNewInstance = true): Promise<void> {
        // Settings replies can also reach the change listener (for example, on OpenDeck).
        // Reconcile synchronously so overlapping replies never create duplicate clients.
        const instances = settings.instances ?? [{ endpoint: "localhost", name: "Localhost" }];
        const previousDefaultEndpoint = this._defaultEndpoint;
        this._defaultEndpoint = settings.defaultEndpoint || instances[0]?.endpoint || "localhost";
        streamDeck.logger.debug(`Applying Firebot settings: default=${this._defaultEndpoint}, instances=${JSON.stringify(instances.map(({ endpoint, name }) => ({ endpoint, name })))}`);
        let changed = previousDefaultEndpoint !== this._defaultEndpoint;

        for (const settingsInstance of instances) {
            const existing = this._instances[settingsInstance.endpoint];
            if (!existing || existing.name !== settingsInstance.name) {
                changed = true;
            }
            this.createInstance(settingsInstance, isNewInstance);
        }

        for (const endpoint of Object.keys(this._instances)) {
            if (instances.some(instance => instance.endpoint === endpoint)) {
                continue;
            }
            streamDeck.logger.info(`Removing Firebot instance for endpoint: ${endpoint}`);
            this._instances[endpoint].discard = true;
            this._instances[endpoint].client.websocket.disconnect();
            delete this._instances[endpoint];
            changed = true;
        }

        if (previousDefaultEndpoint !== this._defaultEndpoint && this._instances[this._defaultEndpoint]) {
            this.emit("variablesDataUpdated", this._instances[this._defaultEndpoint]);
        }

        if (changed) {
            await this.sendInstancesUpdated();
        }
    }

    get defaultEndpoint(): string {
        return this._defaultEndpoint;
    }

    get ready(): boolean {
        return this._ready;
    }

    public getInstance(endpoint?: string): FirebotInstance {
        endpoint = endpoint || this._defaultEndpoint;
        if (!this._instances[endpoint]) {
            throw new Error(`No Firebot instance found for endpoint: ${endpoint}`);
        }
        return this._instances[endpoint];
    }

    private readonly presetLoads = new WeakMap<FirebotInstance, Promise<void>>();

    public loadPresetLists(instance: FirebotInstance): Promise<void> {
        const pending = this.presetLoads.get(instance);
        if (pending) return pending;

        const load = timed(`Firebot ${instance.endpoint} effects.getPresetEffectLists`, () => instance.client.effects.getPresetEffectLists())
            .then(lists => {
                instance.data.presetEffectLists = Object.fromEntries(lists.map(({ id, name, args }) =>
                    [id, { id, name, argumentNames: args ?? [] }]));
            })
            .finally(() => this.presetLoads.delete(instance));
        this.presetLoads.set(instance, load);
        return load;
    }

    private async sendInstancesUpdated(): Promise<void> {
        const instancesPayload = {
            event: "getInstances",
            items: Object.values(this._instances).map(instance => ({
                label: instance.name || instance.endpoint,
                value: instance.endpoint,
            }))
        };

        await sendOptions(instancesPayload);
    }

    public async sendConnectionStateUpdated(instance: FirebotInstance): Promise<void> {
        const connectionStatePayload = {
            event: "connectionStateChanged",
            name: instance.name,
            endpoint: instance.endpoint,
            connected: instance.connected,
        };

        streamDeck.logger.debug(`Inspector connection state: ${JSON.stringify(connectionStatePayload)}`);
        await streamDeck.ui.sendToPropertyInspector(connectionStatePayload);
    }

    public createInstance(settingsInstance: SettingsInstance, isNewInstance: boolean): FirebotInstance {
        const existing = this._instances[settingsInstance.endpoint];
        if (existing) {
            streamDeck.logger.debug(`Reusing Firebot instance at ${settingsInstance.endpoint}`);
            existing.name = settingsInstance.name;
            return existing;
        }

        if (isNewInstance) {
            streamDeck.logger.info(`Creating new Firebot instance for endpoint: ${settingsInstance.endpoint}`);
        } else {
            streamDeck.logger.debug(`Loading Firebot instance for endpoint: ${settingsInstance.endpoint}`);
        }

        const client = new FirebotClient(settingsInstance.endpoint);
        const instance: FirebotInstance = {
            connected: false,
            notifyDisconnect: true,
            client,
            discard: false,
            endpoint: settingsInstance.endpoint,
            name: settingsInstance.name,
            data: {
                commands: {},
                counters: {},
                customRoles: {},
                customVariables: {},
                presetEffectLists: {},
                queues: {},
                timers: {}
            }
        };

        const commandCreatedOrUpdated = (command: CommandDefinition) => {
            if (!command.id) {
                streamDeck.logger.error(`Received command without ID (${command.trigger}) from Firebot instance at ${settingsInstance.endpoint}`);
                return;
            }

            if (!command.type) {
                streamDeck.logger.error(`Received command without type (${command.trigger}) from Firebot instance at ${settingsInstance.endpoint}`);
                return;
            }

            instance.data.commands[command.id] = {
                id: command.id,
                trigger: command.trigger,
                type: command.type,
            };

            this.emit("variablesDataUpdated", instance);
        }

        const counterCreatedOrUpdated = (counter: Counter) => {
            instance.data.counters[counter.id] = {
                id: counter.id,
                name: counter.name,
                value: counter.value,
            };

            this.emit("variablesDataUpdated", instance);
        };

        const customRoleCreatedOrUpdated = (customRole: WebsocketCustomRole) => {
            instance.data.customRoles[customRole.id] = {
                id: customRole.id,
                name: customRole.name,
                count: customRole.viewers.length
            };

            this.emit("variablesDataUpdated", instance);
        };

        const customVariableCreatedOrUpdated = (variable: WebsocketCustomVariable) => {
            instance.data.customVariables[variable.name] = variable.value;
            this.emit("variablesDataUpdated", instance);
        };

        const presetEffectListCreatedOrUpdated = (presetEffectList: WebsocketPresetEffectList) => {
            instance.data.presetEffectLists[presetEffectList.id] = {
                id: presetEffectList.id,
                name: presetEffectList.name,
                argumentNames: presetEffectList.args.map(arg => arg.name),
            };

            this.emit("variablesDataUpdated", instance);
        };

        const queueCreatedOrUpdated = (queue: EffectQueueConfig) => {
            instance.data.queues[queue.id] = {
                id: queue.id,
                name: queue.name,
                type: queue.mode,
                active: queue.active,
                length: instance.data.queues[queue.id]?.length || 0,
            };
            this.emit("variablesDataUpdated", instance);
        };

        const timerCreatedOrUpdated = (timer: { id: string; name: string; active: boolean; }) => {
            instance.data.timers[timer.id] = {
                id: timer.id,
                name: timer.name,
                active: timer.active,
            };
            this.emit("variablesDataUpdated", instance);
        };

        client.websocket.on("command:created", commandCreatedOrUpdated.bind(this));
        client.websocket.on("command:updated", commandCreatedOrUpdated.bind(this));
        client.websocket.on("command:deleted", (command) => {
            if (!command.id) {
                streamDeck.logger.error(`Received deleted command without ID (${command.trigger}) from Firebot instance at ${settingsInstance.endpoint}`);
                return;
            }
            delete instance.data.commands[command.id];
            this.emit("variablesDataUpdated", instance);
        });

        client.websocket.on("counter:created", counterCreatedOrUpdated.bind(this));
        client.websocket.on("counter:updated", counterCreatedOrUpdated.bind(this));
        client.websocket.on("counter:deleted", (counter) => {
            delete instance.data.counters[counter.id];
            this.emit("variablesDataUpdated", instance);
        });

        client.websocket.on("custom-role:created", customRoleCreatedOrUpdated.bind(this));
        client.websocket.on("custom-role:updated", customRoleCreatedOrUpdated.bind(this));
        client.websocket.on("custom-role:deleted", (customRole) => {
            delete instance.data.customRoles[customRole.id];
            this.emit("variablesDataUpdated", instance);
        });

        client.websocket.on("custom-variable:created", customVariableCreatedOrUpdated.bind(this));
        client.websocket.on("custom-variable:updated", customVariableCreatedOrUpdated.bind(this));
        client.websocket.on("custom-variable:deleted", (variable) => {
            delete instance.data.customVariables[variable.name];
            this.emit("variablesDataUpdated", instance);
        });

        client.websocket.on("preset-effect-list:created", presetEffectListCreatedOrUpdated.bind(this));
        client.websocket.on("preset-effect-list:updated", presetEffectListCreatedOrUpdated.bind(this));
        client.websocket.on("preset-effect-list:deleted", (presetEffectList) => {
            delete instance.data.presetEffectLists[presetEffectList.id];
            this.emit("variablesDataUpdated", instance);
        });

        client.websocket.on("effect-queue:created", queueCreatedOrUpdated.bind(this));
        client.websocket.on("effect-queue:updated", queueCreatedOrUpdated.bind(this));
        client.websocket.on("effect-queue:deleted", (queue) => {
            delete instance.data.queues[queue.id];
            this.emit("variablesDataUpdated", instance);
        });
        client.websocket.on("effect-queue:length-updated", (queueLengthUpdate) => {
            if (instance.data.queues[queueLengthUpdate.id]) {
                instance.data.queues[queueLengthUpdate.id].length = queueLengthUpdate.length;
                this.emit("variablesDataUpdated", instance);
            }
        });

        client.websocket.on("timer:created", timerCreatedOrUpdated.bind(this));
        client.websocket.on("timer:updated", timerCreatedOrUpdated.bind(this));
        client.websocket.on("timer:deleted", (timer) => {
            delete instance.data.timers[timer.id];
            this.emit("variablesDataUpdated", instance);
        });

        let attempt = 0;
        let connectionStarted = performance.now();
        const connect = () => {
            connectionStarted = performance.now();
            streamDeck.logger.debug(`Firebot ${instance.endpoint}: WebSocket attempt ${++attempt}`);
            try {
                client.websocket.connect();
            } catch (error) {
                streamDeck.logger.error(`Firebot ${instance.endpoint}: WebSocket attempt ${attempt} failed`, error);
            }
        };

        client.websocket.on("connected", async () => {
            instance.connected = true;
            streamDeck.logger.info(`Connected to Firebot at ${instance.endpoint} on attempt ${attempt} in ${(performance.now() - connectionStarted).toFixed(1)} ms`);

            // Presets must still load if another Firebot route fails.
            const presets = this.loadPresetLists(instance).catch(error => {
                streamDeck.logger.error(`Firebot ${instance.endpoint}: preset load failed`, error);
            });

            try {
                await timed(`Firebot ${instance.endpoint} initial data load`, async () => {
                    const systemCommands = await timed(`Firebot ${instance.endpoint} commands.getSystemCommands`, () => client.commands.getSystemCommands());
                    const customCommands = await timed(`Firebot ${instance.endpoint} commands.getCustomCommands`, () => client.commands.getCustomCommands());
                    instance.data.commands = {};
                    systemCommands.forEach(command => {
                        instance.data.commands[command.id] = {
                            id: command.id,
                            trigger: command.trigger,
                            type: "system",
                        };
                    });

                    customCommands.forEach(command => {
                        instance.data.commands[command.id] = {
                            id: command.id,
                            trigger: command.trigger,
                            type: "custom",
                        };
                    });

                    const counters = await timed(`Firebot ${instance.endpoint} counters.getCounters`, () => client.counters.getCounters());
                    instance.data.counters = {};
                    counters.forEach(counter => {
                        instance.data.counters[counter.id] = {
                            id: counter.id,
                            name: counter.name,
                            value: counter.value,
                        };
                    });

                    const customRoles = await timed(`Firebot ${instance.endpoint} customRoles.getCustomRoles`, () => client.customRoles.getCustomRoles());
                    instance.data.customRoles = {};
                    customRoles.forEach(customRole => {
                        instance.data.customRoles[customRole.id] = {
                            id: customRole.id,
                            name: customRole.name,
                            count: customRole.viewers.length
                        };
                    });

                    const customVariables = await timed(`Firebot ${instance.endpoint} customVariables.getCustomVariables`, () => client.customVariables.getCustomVariables());
                    instance.data.customVariables = {};
                    customVariables.forEach(variable => {
                        instance.data.customVariables[variable.name] = variable.data;
                    });

                    const queues = await timed(`Firebot ${instance.endpoint} queues.getEffectQueues`, () => client.queues.getEffectQueues());
                    instance.data.queues = {};
                    queues.forEach(queue => {
                        instance.data.queues[queue.id] = {
                            id: queue.id,
                            name: queue.name,
                            type: queue.mode,
                            active: queue.active,
                            length: queue.length,
                        };
                    });

                    const timers = await timed(`Firebot ${instance.endpoint} timers.getTimers`, () => client.timers.getTimers());
                    instance.data.timers = {};
                    timers.forEach(timer => {
                        instance.data.timers[timer.id] = {
                            id: timer.id,
                            name: timer.name,
                            active: timer.active,
                        };
                    });
                });
            } catch (error) {
                streamDeck.logger.error(`Firebot ${instance.endpoint}: initial data load failed`, error);
            }

            await presets;
            this.sendConnectionStateUpdated(instance);
            this.emit("variablesDataUpdated", instance);
        });
        client.websocket.on("disconnected", async ({ code, reason }) => {
            streamDeck.logger.debug(`Firebot ${instance.endpoint}: WebSocket closed (attempt ${attempt}, code ${code}, reason ${reason || "none"}, ${(performance.now() - connectionStarted).toFixed(1)} ms since attempt started)`);
            instance.notifyDisconnect = instance.notifyDisconnect || instance.connected;
            instance.connected = false;
            if (instance.notifyDisconnect) {
                instance.notifyDisconnect = false;
                this.sendConnectionStateUpdated(instance);
                this.emit("variablesDataUpdated", instance);

                streamDeck.logger.warn(`Disconnected from Firebot instance at ${settingsInstance.endpoint} (code: ${code}, reason: ${reason || "no reason provided"})`);
            }

            if (code === 4001 || instance.discard) {
                return;
            }

            streamDeck.logger.debug(`Firebot ${instance.endpoint}: retry scheduled in 5000 ms`);
            await new Promise(resolve => setTimeout(resolve, 5000));

            if (instance.discard) {
                return;
            }

            connect();
        });

        client.websocket.on("error", async (err) => {
            streamDeck.logger.error(`Firebot ${instance.endpoint}: WebSocket error on attempt ${attempt}`, err);
        });

        this._instances[settingsInstance.endpoint] = instance;

        connect();

        return instance;
    }

    on<TKey extends keyof FirebotManagerEvents>(event: TKey, listener: (data: FirebotManagerEvents[TKey]) => void): void {
        this._eventEmitter.on(event as string, listener);
    }

    off<TKey extends keyof FirebotManagerEvents>(event: TKey, listener: (data: FirebotManagerEvents[TKey]) => void): void {
        this._eventEmitter.off(event as string, listener);
    }

    private emit<TKey extends keyof FirebotManagerEvents>(event: TKey, data: FirebotManagerEvents[TKey]): void {
        this._eventEmitter.emit(event as string, data);
    }
}

export default new FirebotManager();
