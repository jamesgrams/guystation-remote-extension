const assert = require("assert");
const fs = require("fs");
const vm = require("vm");
const {join} = require("path");
const backgroundSource = fs.readFileSync(join(__dirname, "..", "background.js"), "utf8");
const source = fs.readFileSync(join(__dirname, "..", "target.js"), "utf8");

// Drive the content script with a monotonic clock, independent controller states,
// and the press/release events a focused browser frame would receive.
async function browser({iframe = false, initiallyHeld = false, tracked = true} = {}) {
    let now = 0;
    let closed = 0;
    let documentCount = 0;
    const timers = new Map();
    const documents = new Map();
    const events = {};
    function event(name) { return {addListener: listener => { events[name] = listener; }}; }
    const clock = {
        performance: {timeOrigin: 10000, now: () => now},
        setTimeout: (callback, delay) => { timers.set(callback, now + delay); return callback; },
        clearTimeout: callback => timers.delete(callback)
    };
    const tab = {id: 2, windowId: 5, active: true};
    const menu = {id: 1, windowId: 5, url: "https://menu.example/"};
    const extensionId = "test";
    const chrome = {
        runtime: {id: extensionId, onMessage: event("message")},
        action: {onClicked: event("action")},
        webNavigation: {onCommitted: event("commit"), onDOMContentLoaded: event("loaded")},
        windows: {onFocusChanged: event("window"), get: async () => ({focused: true}), update: async () => {}},
        storage: {session: {
            get: async () => tracked ? {"launch:2": {stationTabId: 1, origin: "https://menu.example"}} : {},
            remove: async () => {}
        }},
        tabs: {
            onActivated: event("activate"), onRemoved: event("remove"),
            get: async id => id === tab.id ? tab : menu, update: async () => menu,
            async remove(id) { assert.strictEqual(id, tab.id); tracked = false; closed++; events.remove(id); },
            async sendMessage(id, message, {documentId}) {
                assert.strictEqual(id, tab.id);
                const listener = documents.get(documentId);
                if (!listener) throw new Error("Frame has closed");
                return new Promise(resolve => listener(message, {id: extensionId}, resolve));
            }
        }
    };
    vm.runInNewContext(backgroundSource, {...clock, chrome, URL, console});

    async function playerFrame(iframe, initiallyHeld) {
        const documentId = "frame-" + ++documentCount;
        let focused = true;
        let frame;
        const events = new Map();
        const pads = [];

        function on(type, fn) {
            if (!events.has(type)) events.set(type, []);
            events.get(type).push(fn);
        }
        function emit(type, data) {
            for (const fn of events.get(type) || []) fn(data);
        }
        function advance(ms) {
            const end = now + ms;
            while (timers.size) {
                const [callback, time] = Array.from(timers).sort((a, b) => a[1] - b[1])[0];
                if (time > end) break;
                now = time;
                timers.delete(callback);
                callback();
            }
            now = end;
            if (frame) frame();
        }
        function pad(down, index = 0, mapping = "standard") {
            const buttons = [];
            buttons[16] = {pressed: down};
            pads[index] = {index, connected: true, mapping, buttons};
            if (frame) frame();
        }
        const context = vm.createContext({
            ...clock,
            navigator: {getGamepads: () => pads},
            window: {},
            document: {hasFocus: () => focused, addEventListener: on, hidden: false},
            addEventListener: on,
            removeEventListener(type, fn) {
                events.set(type, events.get(type).filter(listener => listener !== fn));
            },
            requestAnimationFrame: callback => { frame = callback; },
            chrome: {runtime: {id: extensionId,
                onMessage: {addListener: listener => documents.set(documentId, listener)},
                sendMessage(message) {
                    return new Promise(resolve => receive(message, {id: extensionId, tab, documentId}, resolve));
                }
            }}
        });
        context.window.top = iframe ? {} : context.window;
        if (initiallyHeld) pad(true);
        function inject() { return vm.runInContext(source, context); }
        const ready = inject();
        assert.strictEqual(events.get("keydown").length, 1);
        assert.strictEqual(events.get("keyup").length, 1);
        await ready;
        return {
            pad, advance, inject,
            listenerCount(type) { return (events.get(type) || []).length; },
            key(down, options) {
                emit(down ? "keydown" : "keyup", Object.assign({key: "Escape", isTrusted: true, timeStamp: now}, options));
            },
            blur() { focused = false; emit("blur"); },
            exitFullscreen() { context.document.fullscreenElement = null; emit("fullscreenchange"); },
            disconnect(index) { pads[index] = null; emit("gamepaddisconnected", {gamepad: {index}}); },
            removeFrame() { documents.delete(documentId); },
            addFrame: () => playerFrame(true, false),
            activateOtherTab() { activate({tabId: 3, windowId: tab.windowId}); },
            unfocusWindow() { windowFocus(-1); },
            async expect(count) {
                await new Promise(resolve => setImmediate(resolve));
                assert.strictEqual(closed, count);
            }
        };
    }
    const {message: receive, activate, window: windowFocus} = events;
    return playerFrame(iframe, initiallyHeld);
}

async function check() {
    // The player can move keyboard focus into an unrelated-origin or URL-less iframe.
    const manifest = JSON.parse(fs.readFileSync(join(__dirname, "..", "manifest.json"), "utf8"));
    const playerBinding = manifest.content_scripts.find(binding => binding.js.includes("target.js"));
    assert(playerBinding && playerBinding.matches.includes("https://*/*"), "Bind target.js to HTTPS players");
    assert.strictEqual(playerBinding.run_at, "document_start");
    assert.strictEqual(playerBinding.all_frames, true);
    assert.strictEqual(playerBinding.match_origin_as_fallback, true);

    // Exactly 2.5 seconds; repeat events during one hold cannot count as a second tap.
    const hold = await browser();
    hold.key(true);
    hold.advance(300);
    hold.key(true, {repeat: true});
    hold.advance(2199);
    await hold.expect(0);
    hold.advance(1);
    await hold.expect(1);

    // The double-tap window is inclusive. Injecting twice must not add duplicate listeners.
    for (const interval of [500, 501]) {
        const keys = await browser({iframe: true});
        await keys.inject();
        keys.key(true);
        keys.key(false);
        keys.advance(interval);
        keys.key(true);
        await keys.expect(interval === 500 ? 1 : 0);
    }

    // A single physical press may also generate Escape through a controller mapper.
    const mapped = await browser();
    mapped.pad(true);
    mapped.key(true);
    mapped.pad(false);
    mapped.key(false);
    mapped.advance(200);
    await mapped.expect(0);
    mapped.pad(true);
    mapped.key(true);
    mapped.advance(3000);
    await mapped.expect(1);

    // Never pair taps from two players, or treat a raw controller's button 16 as Home.
    const players = await browser();
    players.pad(true, 0);
    players.pad(false, 0);
    players.pad(true, 1);
    await players.expect(0);
    players.disconnect(1);
    players.pad(true, 0, "");
    players.advance(2500);
    await players.expect(0);
    players.pad(false);
    players.pad(true);
    players.advance(2500);
    await players.expect(1);

    const background = await browser({initiallyHeld: true});
    background.advance(2500);
    await background.expect(0);
    background.key(true, {isTrusted: false});
    background.advance(2500);
    await background.expect(0);
    background.key(true);
    background.advance(100);
    background.blur();
    background.advance(2500);
    await background.expect(0);

    // Fullscreen consumes the initial Escape. A repeat confirms an uninterrupted hold.
    const native = await browser();
    native.exitFullscreen();
    native.advance(470);
    native.key(true, {repeat: true});
    native.advance(2029);
    await native.expect(0);
    native.advance(1);
    await native.expect(1);

    // A click/script exiting fullscreen followed by one Escape is never a double tap.
    const exited = await browser();
    exited.exitFullscreen();
    exited.advance(80);
    exited.key(true);
    exited.key(false);
    exited.advance(3000);
    await exited.expect(0);

    // A fresh trusted keydown recovers when focus changes within a page swallow the previous keyup.
    const recovered = await browser();
    recovered.key(true);
    recovered.advance(800);
    recovered.key(true);
    recovered.advance(2499);
    await recovered.expect(0);
    recovered.advance(1);
    await recovered.expect(1);

    const lostRelease = await browser();
    lostRelease.key(true);
    lostRelease.advance(200);
    lostRelease.key(true, {repeat: true});
    lostRelease.key(true, {isTrusted: false});
    await lostRelease.expect(0);
    lostRelease.key(true);
    await lostRelease.expect(1);

    // Closing an overlay splits the down/up pair and the next press across different frames.
    const overlay = await browser({iframe: true});
    const player = await overlay.addFrame();
    overlay.key(true);
    overlay.blur();
    player.key(false);
    player.advance(220);
    player.key(true);
    await player.expect(1);

    // A repeat after focus moves transfers the original hold deadline, even if the overlay disappeared.
    const first = await browser();
    const second = await first.addFrame();
    first.key(true);
    first.removeFrame();
    second.advance(600);
    second.key(true, {repeat: true});
    second.advance(1899);
    await second.expect(0);
    second.advance(1);
    await second.expect(1);

    // Remotes with key-repeat disabled can confirm a cross-frame hold only when released.
    for (const duration of [2499, 2500, 2800]) {
        const origin = await browser({iframe: true});
        const destination = await origin.addFrame();
        origin.key(true);
        origin.removeFrame();
        destination.advance(duration);
        await destination.expect(0);
        destination.key(false);
        await destination.expect(duration >= 2500 ? 1 : 0);
    }

    const detached = await browser({iframe: true});
    const unfocused = await detached.addFrame();
    detached.key(true);
    detached.removeFrame();
    unfocused.advance(2600);
    unfocused.blur();
    unfocused.key(false);
    await unfocused.expect(0);

    // Losing the original frame or browser focus must not convert a short press into a hold.
    for (const cancel of ["removeFrame", "activateOtherTab", "unfocusWindow"]) {
        const interrupted = await browser();
        interrupted.key(true);
        interrupted[cancel]();
        interrupted.advance(2600);
        await interrupted.expect(0);
        if (cancel !== "removeFrame") {
            interrupted.key(false);
            await interrupted.expect(0);
        }
    }

    // A release in any frame cancels a hold, including after it was continued in a new frame.
    const down = await browser();
    const up = await down.addFrame();
    down.key(true);
    down.blur();
    up.key(true, {repeat: true});
    up.key(false);
    up.advance(2500);
    await up.expect(0);

    const otherTab = await browser({tracked: false});
    assert.strictEqual(otherTab.listenerCount("keydown"), 0);
    assert.strictEqual(otherTab.listenerCount("keyup"), 0);
    otherTab.key(true);
    otherTab.pad(true);
    otherTab.advance(2500);
    await otherTab.expect(0);

    console.log("Remote Home gesture checks passed");
}

check().catch(error => { console.error(error); process.exitCode = 1; });
