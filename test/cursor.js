const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const source = fs.readFileSync(path.join(__dirname, "../cursor.js"), "utf8");
const windowEvents = new Map();
const documentEvents = new Map();
const displayMode = { matches: false, addEventListener(type, fn) { this.changed = fn; } };
const window = { matchMedia: () => displayMode, addEventListener(type, fn) { windowEvents.set(type, fn); } };
window.top = window;
const pageSheet = {};
const document = {
    hidden: false, adoptedStyleSheets: [pageSheet],
    addEventListener(type, fn) { documentEvents.set(type, fn); }
};
let timer;
const context = vm.createContext({
    window, document, screen: { width: 1280, height: 720 },
    CSSStyleSheet: class { replaceSync(css) { this.css = css; } },
    setTimeout(fn, delay) { assert.strictEqual(delay, 5000); timer = fn; return 1; },
    clearTimeout() { timer = undefined; }
});
vm.runInContext(source, context);
context.enableGuyStationIdleCursor();
assert.strictEqual(timer, undefined); // Ordinary window.
displayMode.matches = true;
displayMode.changed();
const firstTimer = timer;
context.enableGuyStationIdleCursor();
assert.strictEqual(timer, firstTimer);
timer(); // Also hide a stationary pointer when the kiosk first opens.
assert(document.adoptedStyleSheets[1].css.includes("cursor: none !important"));
windowEvents.get("pointermove")({ isTrusted: false, pointerType: "mouse" });
assert.strictEqual(document.adoptedStyleSheets.length, 2);
windowEvents.get("pointermove")({ isTrusted: true, pointerType: "mouse" });
assert.deepStrictEqual(document.adoptedStyleSheets, [pageSheet]);
timer();
displayMode.matches = false;
displayMode.changed();
assert.deepStrictEqual(document.adoptedStyleSheets, [pageSheet]);
assert.strictEqual(timer, undefined);
window.innerWidth = 1280;
window.innerHeight = 720;
windowEvents.get("resize")(); // The compositor can fullscreen a Chromium app window.
assert(timer);
document.hidden = true;
documentEvents.get("visibilitychange")();
assert.strictEqual(timer, undefined);
console.log("Fullscreen idle cursor checks passed");
