import assert from "node:assert/strict";
import test from "node:test";
import { createFixture, local, remote, plain } from "./helpers.mjs";

test("the plugin answers inspector requests arriving during startup after loading saved instances", async () => {
    let request;
    const fixture = await createFixture({ defaultEndpoint: remote.endpoint, instances: [local, remote] }, {
        onConnect: sendToPlugin => { request = sendToPlugin({ event: "getInstanceConnectionState" }); },
    });
    await fixture.load("src/plugin.ts");
    await request;
    assert.equal(fixture.manager.ready, true);
    assert.equal(fixture.clients.length, 2);
    assert.equal(fixture.messages.at(-1).event, "connectionStateChanged");
    assert.equal(fixture.messages.at(-1).endpoint, remote.endpoint);
    assert.deepEqual(fixture.errors, []);
});

test("a fresh installation initializes localhost even when the empty settings reply is echoed", async () => {
    const { manager, clients, writes, messages, errors, sendToPlugin } = await createFixture();
    await manager.initialize();

    assert.equal(manager.ready, true);
    assert.equal(manager.defaultEndpoint, "localhost");
    assert.equal(manager.getInstance(), manager.getInstance("localhost"));
    assert.equal(manager.getInstance(""), manager.getInstance("localhost"));
    assert.equal(clients.length, 1);
    assert.deepEqual(plain(writes), [{ defaultEndpoint: "localhost", instances: [local] }]);

    await clients[0].emit("connected");
    assert.equal(manager.getInstance().data.commands.hello.trigger, "!hello");
    assert.equal(manager.getInstance().data.counters.hits.value, 1);
    await sendToPlugin({ event: "getInstances" });
    assert.deepEqual(plain(messages.at(-1)), {
        event: "getInstances", items: [{ label: "Localhost", value: "localhost" }],
    });
    assert.deepEqual(errors, []);
});

test("saved instances survive startup, repeated replies, and restart with one client per endpoint", async () => {
    const settings = { defaultEndpoint: remote.endpoint, instances: [local, remote] };
    for (let restart = 0; restart < 2; restart++) {
        const { manager, clients, changeSettings } = await createFixture(settings);
        await manager.initialize();
        const original = manager.getInstance(remote.endpoint);
        await Promise.all([changeSettings(settings), changeSettings(settings)]);
        assert.equal(manager.getInstance(""), original);
        assert.equal(manager.getInstance(remote.endpoint), original);
        assert.deepEqual(clients.map(client => [client.endpoint, client.connectCount]), [["localhost", 1], ["tesst", 1]]);
        assert.throws(() => manager.getInstance("missing"), /No Firebot instance/);
    }
});

test("startup also initializes the saved default when settings replies are not echoed", async () => {
    const { manager, clients } = await createFixture({ defaultEndpoint: remote.endpoint, instances: [local, remote] }, { echoSettings: false });
    await manager.initialize();
    assert.equal(manager.getInstance().endpoint, remote.endpoint);
    assert.equal(clients.length, 2);
});

test("duplicate saved endpoints are reused, renamed instances update their labels, and deleted instances close", async () => {
    const { manager, clients, messages, changeSettings } = await createFixture({ defaultEndpoint: local.endpoint, instances: [local, remote, remote] });
    await manager.initialize();
    assert.equal(clients.length, 2);

    await changeSettings({ defaultEndpoint: local.endpoint, instances: [local, { ...remote, name: "Renamed" }] });
    assert.equal(manager.getInstance(remote.endpoint).name, "Renamed");
    assert.equal(messages.at(-1).items[1].label, "Renamed");

    const removed = manager.getInstance(remote.endpoint);
    await changeSettings({ defaultEndpoint: local.endpoint, instances: [local] });
    assert.equal(removed.discard, true);
    assert.equal(clients[1].disconnectCount, 1);
    assert.throws(() => manager.getInstance(remote.endpoint), /No Firebot instance/);
});

test("removing an instance cancels a reconnect that is already waiting", async () => {
    let retry;
    const { manager, clients, changeSettings } = await createFixture({ defaultEndpoint: local.endpoint, instances: [local, remote] }, {
        globals: { setTimeout: (callback, delay) => {
            assert.equal(delay, 5000);
            retry = callback;
        } },
    });
    await manager.initialize();
    const disconnect = clients[1].emit("disconnected", { code: 1006 });
    await changeSettings({ defaultEndpoint: local.endpoint, instances: [local] });
    retry();
    await disconnect;
    assert.equal(clients[1].connectCount, 1);
});
