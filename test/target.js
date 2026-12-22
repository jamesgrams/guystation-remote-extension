const assert = require("assert");
const fs = require("fs");
const vm = require("vm");
const {join} = require("path");
const source = fs.readFileSync(join(__dirname, "..", "target.js"), "utf8");

// Drive the content script with a monotonic clock, independent controller states,
// and the press/release events a focused browser frame would receive.
async function browser({iframe = false, initiallyHeld = false, tracked = true} = {}) {
    let now = 0;
    let focused = true;
    let frame;
    let sent = 0;
    const timers = new Map();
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
        performance: {now: () => now},
        navigator: {getGamepads: () => pads},
        window: {},
        document: {hasFocus: () => focused, addEventListener: on, hidden: false},
        addEventListener: on,
        removeEventListener(type, fn) {
            events.set(type, events.get(type).filter(listener => listener !== fn));
        },
        requestAnimationFrame: callback => { frame = callback; },
        setTimeout: (callback, delay) => { timers.set(callback, now + delay); return callback; },
        clearTimeout: callback => timers.delete(callback),
        chrome: {runtime: {id: "test", sendMessage: message => {
            if (message.type === "isGuyStationPlayer") return Promise.resolve(tracked);
            assert.strictEqual(message.type, "returnToGuyStation");
            sent++;
            return Promise.resolve();
        }}}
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
            emit(down ? "keydown" : "keyup", Object.assign({key: "Escape", isTrusted: true}, options));
        },
        blur() { focused = false; emit("blur"); },
        exitFullscreen() { context.document.fullscreenElement = null; emit("fullscreenchange"); },
        disconnect(index) { pads[index] = null; emit("gamepaddisconnected", {gamepad: {index}}); },
        expect(count) { assert.strictEqual(sent, count); }
    };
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
    hold.expect(0);
    hold.advance(1);
    hold.expect(1);

    // The double-tap window is inclusive. Injecting twice must not add duplicate listeners.
    for (const interval of [500, 501]) {
        const keys = await browser({iframe: true});
        await keys.inject();
        keys.key(true);
        keys.key(false);
        keys.advance(interval);
        keys.key(true);
        keys.expect(interval === 500 ? 1 : 0);
    }

    // A single physical press may also generate Escape through a controller mapper.
    const mapped = await browser();
    mapped.pad(true);
    mapped.key(true);
    mapped.pad(false);
    mapped.key(false);
    mapped.advance(200);
    mapped.expect(0);
    mapped.pad(true);
    mapped.key(true);
    mapped.advance(3000);
    mapped.expect(1);

    // Never pair taps from two players, or treat a raw controller's button 16 as Home.
    const players = await browser();
    players.pad(true, 0);
    players.pad(false, 0);
    players.pad(true, 1);
    players.expect(0);
    players.disconnect(1);
    players.pad(true, 0, "");
    players.advance(2500);
    players.expect(0);
    players.pad(false);
    players.pad(true);
    players.advance(2500);
    players.expect(1);

    const background = await browser({initiallyHeld: true});
    background.advance(2500);
    background.expect(0);
    background.key(true, {isTrusted: false});
    background.advance(2500);
    background.expect(0);
    background.key(true);
    background.advance(100);
    background.blur();
    background.advance(2500);
    background.expect(0);

    // Fullscreen consumes the initial Escape. A repeat confirms an uninterrupted hold.
    const native = await browser();
    native.exitFullscreen();
    native.advance(470);
    native.key(true, {repeat: true});
    native.advance(2029);
    native.expect(0);
    native.advance(1);
    native.expect(1);

    // A click/script exiting fullscreen followed by one Escape is never a double tap.
    const exited = await browser();
    exited.exitFullscreen();
    exited.advance(80);
    exited.key(true);
    exited.key(false);
    exited.advance(3000);
    exited.expect(0);

    // A fresh trusted keydown recovers when focus changes within a page swallow the previous keyup.
    const recovered = await browser();
    recovered.key(true);
    recovered.advance(800);
    recovered.key(true);
    recovered.advance(2499);
    recovered.expect(0);
    recovered.advance(1);
    recovered.expect(1);

    const lostRelease = await browser();
    lostRelease.key(true);
    lostRelease.advance(200);
    lostRelease.key(true, {repeat: true});
    lostRelease.key(true, {isTrusted: false});
    lostRelease.expect(0);
    lostRelease.key(true);
    lostRelease.expect(1);

    const otherTab = await browser({tracked: false});
    assert.strictEqual(otherTab.listenerCount("keydown"), 0);
    assert.strictEqual(otherTab.listenerCount("keyup"), 0);
    otherTab.key(true);
    otherTab.pad(true);
    otherTab.advance(2500);
    otherTab.expect(0);

    console.log("Remote Home gesture checks passed");
}

check().catch(error => { console.error(error); process.exitCode = 1; });
