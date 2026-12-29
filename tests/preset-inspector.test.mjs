import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const script = await readFile(new URL("../gg.dennis.firebot.sdPlugin/ui/preset-list.js", import.meta.url), "utf8");

test("a missed OpenDeck response falls back to Firebot, and stale responses cannot undo Refresh", async () => {
    const timers = new Map();
    const requests = [];
    let receive;
    const streamDeckClient = {
        getConnectionInfo: async () => ({}),
        sendToPropertyInspector: { subscribe: listener => { receive = listener; } },
        send: (_, payload) => requests.push(payload),
    };
    const elements = {};
    for (const id of ["instance-select", "preset-list", "refresh-presets", "preset-list-args",
        "preset-list-arg-header", "preset-status", "opendeck_iframe_container"]) {
        elements[id] = {
            children: [], style: {},
            addEventListener(event, listener) { this[event] = listener; },
            replaceChildren(...items) { this.children = items; },
        };
    }
    elements["instance-select"].value = "localhost";
    let url;
    await vm.runInNewContext(script, {
        document: { getElementById: id => elements[id] },
        window: {}, initializeUiGlobals() {},
        SDPIComponents: { streamDeckClient },
        Option: class { constructor(label, value) { this.label = label; this.value = value; } },
        setTimeout(callback, ms) { timers.set(ms, callback); return ms; },
        clearTimeout(ms) { timers.delete(ms); },
        fetch: async path => {
            url = path;
            return { ok: true, json: async () => [{ name: "Fallback", id: "one" }] };
        },
    });
    const select = elements["preset-list"];
    timers.get(1500)();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(url, "http://localhost:7472/api/v1/effects/preset");
    assert.equal(select.children[0].label, "Fallback");
    assert.equal(timers.size, 0);

    elements["refresh-presets"].click();
    receive({ payload: { ...requests[1], items: [{ label: "Fresh", value: "two" }] } });
    receive({ payload: { ...requests[0], items: [] } });
    assert.equal(select.children[0].label, "Fresh");
    elements["refresh-presets"].click();
    timers.get(6000)();
    assert.match(elements["preset-status"].textContent, /retry/);
    assert.equal(select.children[0].label, "Fresh");
});
