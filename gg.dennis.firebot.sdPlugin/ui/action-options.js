(async function () {
    const client = SDPIComponents.streamDeckClient;
    const select = document.getElementById("action-options");
    const queueAction = document.getElementById("queue-action");
    const status = document.getElementById("option-status");
    const instance = document.getElementById("instance-select");
    const source = select.dataset.source;
    const routes = {
        getCommands: ["commands", "commands/system", "commands/custom"],
        getCounters: ["counters", "counters"],
        getCustomRoles: ["custom roles", "customRoles"],
        getTimers: ["timers", "timers"],
        getEffectQueues: ["effect queues", "queues/"],
    };
    const [label, ...paths] = routes[source];
    let items = [];
    let request = 0;
    let timeout;
    let endpoint;

    function setQueueActions(options) {
        queueAction.replaceChildren(...options.map(item => new Option(item.label, item.value)));
        queueAction.disabled = !options.length;
        queueAction.setAttribute("placeholder", options.length ? "Select an action..." : "Select a queue first...");
        if (options.length && queueAction.value && !options.some(item => item.value === queueAction.value)) {
            queueAction.value = "";
        }
    }

    function updateQueueActions() {
        const queue = items.find(item => item.value === select.value);
        if (!queue) return setQueueActions([]);
        const actions = queue.mode === "manual"
            ? [{ label: "Trigger Next Effect", value: "trigger" }]
            : [{ label: "Pause", value: "pause" }, { label: "Resume", value: "resume" }, { label: "Toggle", value: "toggle" }];
        setQueueActions([...actions, { label: "Clear", value: "clear" }]);
    }

    function render(options) {
        items = options;
        select.replaceChildren(...items.map(item => new Option(item.label, item.value)));
        status.textContent = items.length ? "" : `No ${label} found.`;
    }

    // OpenDeck keeps multiple inspectors mounted. The SDK can send a reply
    // to the previous button, so read through this inspector's fetch bridge.
    async function load(host) {
        if (!host || !/^(?:[a-z0-9._-]+|\[[a-f0-9:]+\])$/i.test(host)) {
            throw new Error("Invalid Firebot host");
        }
        const results = await Promise.all(paths.map(async path => {
            const response = await fetch(`http://${host}:7472/api/v1/${path}`);
            if (!response.ok) throw new Error(`Firebot returned ${response.status}`);
            return response.json();
        }));
        return results.flat().map(row => ({
            label: source === "getCommands" ? row.trigger : row.name,
            value: row.id,
            mode: row.mode,
        }));
    }

    // Native option popups need explicit colors in OpenDeck's WebKit view.
    for (const control of document.querySelectorAll("sdpi-select")) {
        if (!control.shadowRoot) continue;
        const style = document.createElement("style");
        style.textContent = `
            select { padding-inline: 6px; border: 1px solid #808080; }
            select:focus { border-color: #9dcbff; }
            option { color: #fff; background-color: #333; }
            option:checked { color: #fff; background-color: #195d9b; }
        `;
        control.shadowRoot.appendChild(style);
    }

    await client.getConnectionInfo();
    const openDeck = !!document.getElementById("opendeck_iframe_container");
    if (queueAction) {
        setQueueActions([]);
        if (openDeck) select.addEventListener("valuechange", updateQueueActions);
    }

    // Stream Deck delivers options through the plugin's existing SDK handlers.
    if (!openDeck) {
        client.sendToPropertyInspector.subscribe(({ payload }) => {
            if (payload.event === source) {
                clearTimeout(timeout);
                render(payload.items);
            } else if (queueAction && payload.event === "getEffectQueueActions") {
                setQueueActions(payload.items);
            }
        });
    }

    function fail(id) {
        if (id !== request) return;
        ++request;
        clearTimeout(timeout);
        status.textContent = `Could not load ${label}. Check Firebot and retry.`;
    }

    window.refreshActionOptions = async function () {
        const host = instance.value || window.globalSettings?.defaultEndpoint;
        if (endpoint !== host) {
            endpoint = host;
            render([]);
            if (queueAction) setQueueActions([]);
        }
        const id = ++request;
        clearTimeout(timeout);
        status.textContent = `Fetching ${label}…`;
        timeout = setTimeout(() => fail(id), 6000);
        if (!openDeck) {
            client.send("sendToPlugin", { event: source });
            return;
        }
        try {
            const options = await load(host);
            if (id !== request) return;
            clearTimeout(timeout);
            render(options);
            if (queueAction) updateQueueActions();
        } catch {
            fail(id);
        }
    };

    document.getElementById("refresh-options").addEventListener("click", window.refreshActionOptions);
    await initializeUiGlobals();
    instance.addEventListener("valuechange", window.refreshActionOptions);
    await window.refreshActionOptions();
})();
