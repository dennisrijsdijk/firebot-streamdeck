(async function () {
    const client = SDPIComponents.streamDeckClient;
    const select = document.getElementById("preset-list");
    const status = document.getElementById("preset-status");
    const args = document.getElementById("preset-list-args");
    const instance = document.getElementById("instance-select");
    // SDPI renders its native menu inside a shadow root, beyond page CSS.
    if (select.shadowRoot) {
        const style = document.createElement("style");
        style.textContent = `
            select { padding-inline: 6px; border: 1px solid #808080; }
            select:focus { border-color: #9dcbff; }
            option { color: #fff; background-color: #333; }
            option:checked { color: #fff; background-color: #195d9b; }
        `;
        select.shadowRoot.appendChild(style);
    }

    let lists = [];
    let requestId = 0;
    let fallbackTimer;
    let timeout;
    let endpoint;

    function renderArguments() {
        const names = lists.find(list => list.value === select.value)?.argumentNames ?? [];
        const existing = new Map(Array.from(args.children, item => [item.getAttribute("label"), item]));
        for (const [name, item] of existing) {
            if (!names.includes(name)) item.remove();
        }
        for (const name of names) {
            if (existing.has(name)) continue;
            const item = document.createElement("sdpi-item");
            item.setAttribute("label", name);
            const field = document.createElement("sdpi-textfield");
            const setting = `action.arguments.${name}`;
            field.setAttribute("setting", setting);
            const [read] = SDPIComponents.useSettings(setting);
            read().then(value => {
                if (value !== undefined && field.value === undefined) field.value = value;
            });
            item.appendChild(field);
            args.appendChild(item);
        }
        document.getElementById("preset-list-arg-header").style.display = names.length ? "flex" : "none";
    }

    function showLists(items, failed = false) {
        lists = items;
        select.replaceChildren(...items.map(item => new Option(item.label, item.value)));
        status.textContent = failed ? "Could not refresh presets. Check Firebot and retry."
            : items.length ? "" : "No preset effect lists found.";
        renderArguments();
    }

    function finish(id, items, failed) {
        if (id !== requestId) return;
        ++requestId;
        clearTimeout(fallbackTimer);
        clearTimeout(timeout);
        showLists(items, failed);
    }

    // OpenDeck can miss inspector registration events. Its fetch bridge can
    // still read the same Firebot endpoint if the SDK doesn't deliver a reply.
    async function fallback(id, host) {
        try {
            const response = await fetch(`http://${host}:7472/api/v1/effects/preset`);
            if (!response.ok) return;
            const data = await response.json();
            finish(id, data.map(list => ({
                value: list.id, label: list.name, argumentNames: list.args ?? [],
            })));
        } catch {
            // Leave time for the original plugin request to complete.
        }
    }

    window.refreshPresetLists = function () {
        const selected = instance.value || window.globalSettings?.defaultEndpoint || "";
        if (selected !== endpoint) {
            endpoint = selected;
            showLists([]);
        }
        const id = ++requestId;
        clearTimeout(timeout);
        clearTimeout(fallbackTimer);
        status.textContent = "Fetching preset effect lists…";
        const payload = { event: "getPresetLists", endpoint, requestId: id };
        client.send("sendToPlugin", payload);
        fallbackTimer = setTimeout(() => {
            const host = endpoint || window.globalSettings?.defaultEndpoint;
            if (document.getElementById("opendeck_iframe_container") && host && /^[a-z0-9._-]+$/i.test(host)) {
                fallback(id, host);
            } else {
                client.send("sendToPlugin", payload);
            }
        }, 1500);
        timeout = setTimeout(() => finish(id, lists, true), 6000);
    };

    client.sendToPropertyInspector.subscribe(({ payload }) => {
        if (payload.event === "getPresetLists") finish(payload.requestId, payload.items, payload.failed);
    });
    select.addEventListener("valuechange", renderArguments);
    document.getElementById("refresh-presets").addEventListener("click", window.refreshPresetLists);
    initializeUiGlobals();
    await client.getConnectionInfo();
    instance.addEventListener("valuechange", window.refreshPresetLists);
    window.refreshPresetLists();
})();
