import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const ui = new URL("../gg.dennis.firebot.sdPlugin/ui/", import.meta.url);
const script = await readFile(new URL("action-options.js", ui), "utf8");

async function inspector(page, rows, openDeck = true) {
    const html = await readFile(new URL(page + ".html", ui), "utf8");
    const source = html.match(/data-source="(\w+)"/)[1];
    const elements = {};
    for (const id of ["instance-select", "action-options", "refresh-options", "option-status", "queue-action"]) {
        if (!html.includes(`id="${id}"`)) continue;
        elements[id] = {
            dataset: { source }, children: [],
            addEventListener(event, listener) { this[event] = listener; },
            replaceChildren(...options) { this.children = options; },
            setAttribute(name, value) { this[name] = value; },
        };
    }
    if (openDeck) elements.opendeck_iframe_container = {};
    const paths = [];
    const messages = [];
    const client = {
        getConnectionInfo: async () => ({}),
        send: (_, payload) => messages.push(payload.event),
        sendToPropertyInspector: { subscribe: callback => { client.receive = callback; } },
    };
    await vm.runInNewContext(script, {
        window: { globalSettings: { defaultEndpoint: "localhost" } },
        initializeUiGlobals: async () => {},
        document: { getElementById: id => elements[id], querySelectorAll: () => [] },
        SDPIComponents: { streamDeckClient: client },
        Option: class { constructor(label, value) { this.label = label; this.value = value; } },
        fetch: async url => {
            paths.push(url);
            return { ok: true, json: async () => rows(url) };
        },
        setTimeout: () => {}, clearTimeout: () => {},
    });
    return {
        paths, messages, client, select: elements["action-options"], status: elements["option-status"],
        instance: elements["instance-select"], refresh: elements["refresh-options"].click,
        actions: elements["queue-action"],
    };
}

for (const [page, paths] of Object.entries({
    command: ["commands/system", "commands/custom"], counter: ["counters"],
    timer: ["timers"], "custom-role": ["customRoles"], queue: ["queues/"],
})) {
    test(`blank ${page} loads independently and refreshes after an empty result`, async () => {
        let empty = true;
        const editor = await inspector(page, id => empty ? [] : [{ id, name: "Name", trigger: "!example" }]);
        assert.deepEqual(editor.paths, paths.map(path => "http://localhost:7472/api/v1/" + path));
        assert.match(editor.status.textContent, /No .* found/);
        empty = false;
        await editor.refresh();
        assert.equal(editor.select.children.length, paths.length);
        assert.equal(editor.select.children[0].label, page === "command" ? "!example" : "Name");
        assert.equal(editor.status.textContent, "");
        assert.deepEqual(editor.messages, []);
    });
}

test("queue choices follow the selected mode and keep compatible settings", async () => {
    const { select, actions } = await inspector("queue", () => [
        { id: "a", name: "A", mode: "manual" }, { id: "b", name: "B", mode: "auto" },
    ]);
    assert.equal(actions.disabled, true);
    actions.value = "clear";
    select.value = "a";
    select.valuechange();
    assert.deepEqual(actions.children.map(item => item.value), ["trigger", "clear"]);
    assert.equal(actions.value, "clear");
    actions.value = "trigger";
    select.value = "b";
    select.valuechange();
    assert.deepEqual(actions.children.map(item => item.value), ["pause", "resume", "toggle", "clear"]);
    assert.equal(actions.value, "");
});

test("a late reply cannot replace options from a newly selected instance", async () => {
    let release;
    const editor = await inspector("counter", path => {
        if (path.includes("slow")) return new Promise(resolve => { release = resolve; });
        return [{ name: "Current", id: "current" }];
    });
    editor.instance.value = "slow";
    const pending = editor.instance.valuechange();
    await new Promise(resolve => setImmediate(resolve));
    editor.instance.value = "new";
    await editor.instance.valuechange();
    release([{ name: "Old", id: "old" }]);
    await pending;
    assert.equal(editor.select.children[0].value, "current");
});

test("native Stream Deck still uses plugin messages", async () => {
    const editor = await inspector("timer", () => assert.fail(), false);
    assert.deepEqual(editor.messages, ["getTimers"]);
    editor.client.receive({ payload: { event: "getTimers", items: [{ label: "Timer", value: "id" }] } });
    assert.equal(editor.select.children[0].value, "id");
    assert.deepEqual(editor.paths, []);
});
