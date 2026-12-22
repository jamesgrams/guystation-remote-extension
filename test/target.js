const assert = require("assert");
const fs = require("fs");
const vm = require("vm");
const {join} = require("path");
const source = fs.readFileSync(join(__dirname, "..", "target.js"), "utf8");

// Drive the content script with a monotonic clock, independent controller states,
// and the press/release events a focused browser frame would receive.
function browser({iframe = false, initiallyHeld = false} = {}) {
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
        requestAnimationFrame: callback => { frame = callback; },
        setTimeout: (callback, delay) => { timers.set(callback, now + delay); return callback; },
        clearTimeout: callback => timers.delete(callback),
        chrome: {runtime: {id: "test", sendMessage: message => {
            assert.strictEqual(message.type, "returnToGuyStation");
            sent++;
            return Promise.resolve();
        }}}
    });
    context.window.top = iframe ? {} : context.window;
    if (initiallyHeld) pad(true);
    function inject() { vm.runInContext(source, context); }
    inject();
    return {
        pad, advance, inject,
        key(down, options) {
            emit(down ? "keydown" : "keyup", Object.assign({key: "Escape", isTrusted: true}, options));
        },
        blur() { focused = false; emit("blur"); },
        exitFullscreen() { context.document.fullscreenElement = null; emit("fullscreenchange"); },
        disconnect(index) { pads[index] = null; emit("gamepaddisconnected", {gamepad: {index}}); },
        expect(count) { assert.strictEqual(sent, count); }
    };
}

// Exactly 2.5 seconds; repeat events during one hold cannot count as a second tap.
const hold = browser();
hold.key(true);
hold.advance(300);
hold.key(true, {repeat: true});
hold.advance(2199);
hold.expect(0);
hold.advance(1);
hold.expect(1);

// The double-tap window is inclusive. Injecting twice must not add duplicate listeners.
for (const interval of [500, 501]) {
    const keys = browser({iframe: true});
    keys.inject();
    keys.key(true);
    keys.key(false);
    keys.advance(interval);
    keys.key(true);
    keys.expect(interval === 500 ? 1 : 0);
}

// A single physical press may also generate Escape through a controller mapper.
const mapped = browser();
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
const players = browser();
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

const background = browser({initiallyHeld: true});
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
const native = browser();
native.exitFullscreen();
native.advance(470);
native.key(true, {repeat: true});
native.advance(2029);
native.expect(0);
native.advance(1);
native.expect(1);

// A click/script exiting fullscreen followed by one Escape is never a double tap.
const exited = browser();
exited.exitFullscreen();
exited.advance(80);
exited.key(true);
exited.key(false);
exited.advance(3000);
exited.expect(0);

console.log("Remote Home gesture checks passed");
