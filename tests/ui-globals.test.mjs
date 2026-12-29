import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { local, remote } from "./helpers.mjs";

const source = await readFile(new URL("../gg.dennis.firebot.sdPlugin/ui/ui-globals.js", import.meta.url), "utf8");

function createUi(settings, savedEndpoint, initialValue) {
    const elements = new Map();
    for (const id of ["instance-select", "instance-select-container", "instance-not-connected-warning", "instance-not-connected-name", "action-title"]) {
        elements.set(id, { hasAttribute: () => true, style: {}, value: id === "instance-select" ? initialValue : undefined });
    }
    const requests = [];
    const listeners = [];
    const window = {};
    const streamDeckClient = {
        getConnectionInfo: async () => ({ actionInfo: { action: "gg.dennis.firebot.command", payload: { settings: { endpoint: savedEndpoint } } } }),
        getGlobalSettings: async () => settings,
        sendToPropertyInspector: { subscribe: listener => listeners.push(listener) },
        send: (_event, payload) => {
            requests.push(payload);
            // Deliver status immediately to reproduce the initialization race.
            if (payload.event === "getInstanceConnectionState") {
                for (const listener of listeners) {
                    listener({ payload: { event: "connectionStateChanged", endpoint: payload.endpoint, name: "Firebot", connected: false } });
                }
            }
        },
    };
    vm.runInNewContext(source, {
        window, document: { getElementById: id => elements.get(id), createElement: () => ({}), head: { appendChild() {} } },
        SDPIComponents: { streamDeckClient },
    });
    return { window, elements, requests };
}

test("the hidden localhost selector is initialized before requesting status and refreshing data", async () => {
    const { window, elements, requests } = createUi({ defaultEndpoint: local.endpoint, instances: [local] });
    await window.initializeUiGlobals();
    assert.equal(elements.get("instance-select").value, local.endpoint);
    assert.equal(elements.get("instance-select-container").style.display, "none");
    assert.equal(elements.get("instance-not-connected-warning").style.display, "block");
    assert.equal(requests[0].endpoint, local.endpoint);
    assert.equal(requests[1].event, "getCommands");
});

test("an empty endpoint selects the default even when multiple instances are configured", async () => {
    const { window, elements, requests } = createUi({ defaultEndpoint: remote.endpoint, instances: [local, remote] }, "", "");
    await window.initializeUiGlobals();
    assert.equal(elements.get("instance-select").value, remote.endpoint);
    assert.equal(elements.get("instance-select-container").style.display, "block");
    assert.equal(requests[0].endpoint, remote.endpoint);
    assert.equal(requests[1].event, "getCommands");
});

test("a saved explicit endpoint is preserved before the selector finishes loading", async () => {
    const { window, elements, requests } = createUi({ defaultEndpoint: local.endpoint, instances: [local, remote] }, remote.endpoint);
    await window.initializeUiGlobals();
    assert.equal(elements.get("instance-select").value, remote.endpoint);
    assert.equal(requests[0].endpoint, remote.endpoint);
    assert.equal(requests[1].event, "getCommands");
});

test("a connection update for a different instance does not refresh the selected button", async () => {
    const { window, requests } = createUi({ defaultEndpoint: local.endpoint, instances: [local, remote] }, remote.endpoint);
    await window.initializeUiGlobals();
    const count = requests.length;
    window.handleConnectionStateChanged({ payload: { event: "connectionStateChanged", endpoint: local.endpoint, connected: true } });
    assert.equal(requests.length, count);
});
