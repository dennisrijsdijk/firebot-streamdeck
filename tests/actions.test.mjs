import assert from "node:assert/strict";
import test from "node:test";
import { createFixture, local, remote, tick, plain } from "./helpers.mjs";

test("multiple buttons without a saved endpoint execute against the default instance", async () => {
    const fixture = await createFixture({ defaultEndpoint: remote.endpoint, instances: [local, remote] });
    await fixture.manager.initialize();
    const { CounterAction } = await fixture.load("src/actions/counter.ts");
    const action = new CounterAction();
    for (const [id, endpoint] of [["one", undefined], ["two", ""], ["three", local.endpoint]]) {
        await action.onKeyDown({
            action: { id, showAlert: () => assert.fail("button should resolve its Firebot instance") },
            payload: { settings: { endpoint, action: { id: "hits", value: 2 } } },
        });
    }
    assert.deepEqual(fixture.clients[0].counterUpdates, [["hits", 2, false]]);
    assert.deepEqual(fixture.clients[1].counterUpdates, [["hits", 2, false], ["hits", 2, false]]);
    assert.deepEqual(fixture.errors, []);
    assert.ok(fixture.debugLogs.some(message => /Action two counters.updateCounter at tesst completed in [\d.]+ ms/.test(message)));
});

test("the commands datasource loads from localhost when the button has no endpoint", async () => {
    const fixture = await createFixture();
    await fixture.manager.initialize();
    await fixture.clients[0].emit("connected");
    const { CommandAction } = await fixture.load("src/actions/command.ts");
    await new CommandAction().sendCommands({});
    assert.deepEqual(plain(fixture.messages.at(-1)), {
        event: "getCommands", items: [{ label: "!hello", value: "hello" }],
    });
    assert.ok(fixture.debugLogs.some(message => message.includes('getCommands') && message.includes('"label":"!hello"')));
    assert.ok(fixture.debugLogs.some(message => /Firebot localhost commands.getCustomCommands completed in [\d.]+ ms, 1 items/.test(message)));
});

test("all default buttons receive live updates and follow a default change, while explicit endpoints stay selected", async () => {
    const fixture = await createFixture({ defaultEndpoint: local.endpoint, instances: [local, remote] }, {
        replaceVariables: async (_expression, trigger) => String(trigger.instance.data.counters.hits?.value ?? ""),
    });
    await fixture.manager.initialize();
    const { BaseAction } = await fixture.load("src/base-action.ts");
    const handler = new BaseAction();
    const titles = {};
    for (const [id, endpoint] of [["one", undefined], ["two", ""], ["explicit", local.endpoint]]) {
        const action = {
            id, manifestId: "test", isKey: () => true, isInMultiAction: () => false,
            setTitle: async title => { titles[id] = title; },
        };
        fixture.actions.set(id, action);
        await handler.onWillAppear({ action, payload: { settings: { endpoint, title: "$counter" } } });
    }

    await fixture.clients[0].emit("counter:updated", { id: "hits", name: "Hits", value: 7 });
    await tick();
    assert.deepEqual(titles, { one: "7", two: "7", explicit: "7" });

    await fixture.clients[1].emit("counter:updated", { id: "hits", name: "Hits", value: 9 });
    await fixture.changeSettings({ defaultEndpoint: remote.endpoint, instances: [local, remote] });
    await tick();
    assert.deepEqual(titles, { one: "9", two: "9", explicit: "7" });

    await fixture.clients[1].emit("counter:updated", { id: "hits", name: "Hits", value: 10 });
    await tick();
    assert.deepEqual(titles, { one: "10", two: "10", explicit: "7" });
});

test("preset refresh reads Firebot without a settings round trip and preserves the last good list on failure", async () => {
    const fixture = await createFixture({ defaultEndpoint: remote.endpoint, instances: [local, remote] });
    await fixture.manager.initialize();
    const { PresetListAction } = await fixture.load("src/actions/preset-effect-list.ts");
    const handler = new PresetListAction();
    const action = fixture.ui.action = { id: "preset" };
    const request = requestId => handler.onSendToPlugin({
        action, payload: { event: "getPresetLists", endpoint: local.endpoint, requestId },
    });
    let name = "Original";
    fixture.clients[0].effects.getPresetEffectLists = async () => [{ id: "p", name, args: ["user"] }];
    await request(1);
    assert.deepEqual(plain(fixture.messages.at(-1)), {
        event: "getPresetLists", requestId: 1, failed: false,
        items: [{ label: "Original", value: "p", argumentNames: ["user"] }],
    });
    name = "Renamed";
    await request(2);
    assert.equal(fixture.messages.at(-1).items[0].label, name);
    fixture.clients[0].effects.getPresetEffectLists = async () => { throw new Error("offline"); };
    await request(3);
    assert.equal(fixture.messages.at(-1).failed, true);
    assert.equal(fixture.messages.at(-1).items[0].label, name);
});

test("preset load survives a failing commands API and does not send to a different inspector", async () => {
    const fixture = await createFixture();
    await fixture.manager.initialize();
    const { PresetListAction } = await fixture.load("src/actions/preset-effect-list.ts");
    const client = fixture.clients[0];
    client.commands.getSystemCommands = async () => { throw new Error("unavailable"); };
    client.effects.getPresetEffectLists = async () => [{ id: "p", name: "Preset", args: [] }];
    await client.emit("connected");
    assert.equal(fixture.manager.getInstance().data.presetEffectLists.p.name, "Preset");
    const count = fixture.messages.length;
    fixture.ui.action = { id: "other" };
    await new PresetListAction().onSendToPlugin({ action: { id: "previous" }, payload: { event: "getPresetLists" } });
    assert.equal(fixture.messages.length, count);
});
