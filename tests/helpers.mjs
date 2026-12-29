import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { EventEmitter } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));

export async function createFixture(savedSettings = {}, options = {}) {
    const clients = [];
    const messages = [];
    const actions = new Map();
    const uiListeners = [];
    const settingsListeners = [];
    const writes = [];
    const errors = [];
    const debugLogs = [];
    const sendToPlugin = payload => Promise.all(uiListeners.map(listener => listener({ payload })));

    class FirebotClient {
        constructor(endpoint) {
            this.endpoint = endpoint;
            this.events = new Map();
            this.connectCount = 0;
            this.disconnectCount = 0;
            this.counterUpdates = [];
            this.websocket = {
                on: (event, listener) => this.events.set(event, listener),
                connect: () => this.connectCount++,
                disconnect: () => this.disconnectCount++,
            };
            this.commands = {
                getSystemCommands: async () => [],
                getCustomCommands: async () => [{ id: "hello", trigger: "!hello" }],
            };
            this.counters = {
                getCounters: async () => [{ id: "hits", name: "Hits", value: 1 }],
                updateCounter: async (...args) => this.counterUpdates.push(args),
            };
            this.customRoles = { getCustomRoles: async () => [] };
            this.customVariables = { getCustomVariables: async () => [] };
            this.effects = { getPresetEffectLists: async () => [] };
            this.queues = { getEffectQueues: async () => [] };
            this.timers = { getTimers: async () => [] };
            clients.push(this);
        }

        async emit(event, payload) {
            await this.events.get(event)?.(payload);
        }
    }

    const streamDeck = {
        logger: { info() {}, debug: message => debugLogs.push(message), trace() {}, warn() {}, error: error => errors.push(error), setLevel() {} },
        ui: {
            onSendToPlugin: listener => uiListeners.push(listener),
            sendToPropertyInspector: async payload => messages.push(payload),
        },
        settings: {
            onDidReceiveGlobalSettings: listener => settingsListeners.push(listener),
            getGlobalSettings: async () => {
                // OpenDeck can deliver a get-settings reply to change listeners too.
                if (options.echoSettings !== false) {
                    await Promise.all(settingsListeners.map(listener => listener({ settings: savedSettings })));
                }
                return savedSettings;
            },
            setGlobalSettings: async settings => writes.push(settings),
        },
        actions: { getActionById: id => actions.get(id), registerAction() {} },
        connect: async () => { options.onConnect?.(sendToPlugin); },
    };
    const context = vm.createContext({ performance, setTimeout, clearTimeout, process: { env: {} }, ...options.globals });
    const modules = new Map();
    const mocks = {
        "@elgato/streamdeck": { default: streamDeck, SingletonAction: class {}, action: () => target => target },
        "@dennisrijsdijk/node-firebot": { FirebotClient },
        events: { default: EventEmitter },
        [resolve(root, "src/variables/index.ts")]: {
            findAndReplaceVariables: options.replaceVariables ?? (async expression => expression),
        },
    };

    async function getModule(specifier, parent = resolve(root, "entry.ts")) {
        let id = specifier;
        if (specifier.startsWith(".")) {
            id = resolve(dirname(parent), specifier);
            id = existsSync(`${id}.ts`) ? `${id}.ts` : resolve(id, "index.ts");
        }
        if (modules.has(id)) return modules.get(id);
        const pending = (async () => {
            if (mocks[id]) {
                const exports = mocks[id];
                return new vm.SyntheticModule(Object.keys(exports), function() {
                    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
                }, { context, identifier: id });
            }
            const source = await readFile(id, "utf8");
            const { outputText } = ts.transpileModule(source, {
                compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
            });
            return new vm.SourceTextModule(outputText, { context, identifier: id });
        })();
        modules.set(id, pending);
        return pending;
    }

    async function load(path) {
        const module = await getModule(resolve(root, path));
        if (module.status === "unlinked") {
            await module.link((specifier, parent) => getModule(specifier, parent.identifier));
        }
        await module.evaluate();
        return module.namespace;
    }

    const { default: manager } = await load("src/firebot-manager.ts");
    return {
        manager, clients, messages, actions, ui: streamDeck.ui, writes, errors, debugLogs, load,
        sendToPlugin,
        changeSettings: settings => Promise.all(settingsListeners.map(listener => listener({ settings }))),
    };
}

export const local = { endpoint: "localhost", name: "Localhost" };
export const remote = { endpoint: "tesst", name: "Second instance" };
export const tick = () => new Promise(resolve => setImmediate(resolve));
export const plain = value => JSON.parse(JSON.stringify(value));
