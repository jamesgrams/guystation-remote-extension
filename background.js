const webPages = { url: [{ schemes: ["http", "https"] }] };

function webOrigin(url) {
    try {
        const parsed = new URL(url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.origin;
    } catch {}
    return null;
}

async function pairedOrigins() {
    const { stationOrigins } = await chrome.storage.local.get("stationOrigins");
    return stationOrigins || [];
}

async function installBridge(tabId, documentId) {
    const target = { tabId, documentIds: [documentId] };
    await chrome.scripting.executeScript({ target, files: ["content.js"], injectImmediately: true });
    await chrome.scripting.executeScript({ target, files: ["station.js"], world: "MAIN", injectImmediately: true });
    await chrome.action.setTitle({ tabId, title: "GuyStation Remote is paired with this menu" });
}

chrome.action.onClicked.addListener(async tab => {
    try {
        const frame = await chrome.webNavigation.getFrame({ tabId: tab.id, frameId: 0 });
        const origin = webOrigin(frame && frame.url);
        if (!origin) return;
        const [menu] = await chrome.scripting.executeScript({
            target: { tabId: tab.id, documentIds: [frame.documentId] },
            func: () => !!(document.getElementById("systems") && document.getElementById("launch-game") && document.getElementById("remote-media"))
        });
        if (!menu || !menu.result) return;
        const origins = await pairedOrigins();
        if (!origins.includes(origin)) {
            await chrome.storage.local.set({ stationOrigins: [...origins, origin] });
        }
        await installBridge(tab.id, frame.documentId);
        await chrome.action.setBadgeText({ tabId: tab.id, text: "GS" });
    } catch (error) {
        console.warn("Could not pair the GuyStation menu.", error);
    }
});

async function openTarget(station) {
    const menuWindow = await chrome.windows.get(station.windowId);
    if (menuWindow.type === "normal") {
        try {
            return await chrome.tabs.create({ windowId: station.windowId, openerTabId: station.id, url: "about:blank" });
        } catch {
            // Some Chromium app windows report normal but reject additional tabs.
            await chrome.tabs.get(station.id);
        }
    }
    // Chromium app windows can only contain their menu tab.
    const playerWindow = await chrome.windows.create({
        url: "about:blank", focused: true,
        state: menuWindow.state === "fullscreen" ? "fullscreen" : "normal"
    });
    return playerWindow.tabs[0];
}

async function launch(request, sender) {
    const origin = webOrigin(sender.url);
    const destination = webOrigin(request.url);
    if (sender.frameId !== 0 || !origin || !destination || !(await pairedOrigins()).includes(origin)) return;
    const current = await chrome.webNavigation.getFrame({ tabId: sender.tab.id, frameId: 0 });
    if (!current || current.documentId !== sender.documentId) return;

    const script = Array.isArray(request.script) && request.script.every(line => typeof line === "string")
        ? request.script : [];
    const child = await openTarget(sender.tab);
    try {
        const records = {};
        if (request.returnToGuyStation === true) {
            records["launch:" + child.id] = { stationTabId: sender.tab.id, origin };
        }
        if (script.length) records["script:" + child.id] = { destination, script, expires: Date.now() + 10 * 60 * 1000 };
        if (Object.keys(records).length) await chrome.storage.session.set(records);
        await chrome.tabs.update(child.id, { url: request.url });
    } catch (error) {
        await chrome.tabs.remove(child.id).catch(() => {});
        throw error;
    }
}

async function afterCommit(frame) {
    if (frame.frameId === 0 && (await pairedOrigins()).includes(webOrigin(frame.url))) {
        await installBridge(frame.tabId, frame.documentId);
    }
}

chrome.webNavigation.onCommitted.addListener(frame => {
    if (frame.frameId === 0 && escapeGesture && escapeGesture.tabId === frame.tabId) clearEscape();
    afterCommit(frame).catch(error => console.debug("GuyStation document unavailable.", error));
}, webPages);

// Each user-authored line gets the same delay and retry behavior as on earlier releases.
function scriptSource(lines) {
    const blocks = lines.map(line => [
        "await delay();",
        "for (let attempt = 0; attempt < 4; attempt++) {",
        "    try {", line, "        break;", "    } catch { await delay(); }", "}"
    ].join("\n"));
    return ["(async () => {", "const delay = () => new Promise(r => setTimeout(r, 3000));",
        ...blocks, "})()"].join("\n");
}

const claimingScript = new Set();
async function runLaunchScript(frame) {
    if (frame.frameId !== 0 || claimingScript.has(frame.tabId)) return;
    const key = "script:" + frame.tabId;
    let pending;
    claimingScript.add(frame.tabId);
    try {
        pending = (await chrome.storage.session.get(key))[key];
        if (!pending) return;
        if (Date.now() >= pending.expires) {
            await chrome.storage.session.remove(key);
            return;
        }
        // The provider may visit a separate sign-in site before returning to the player.
        if (webOrigin(frame.url) !== pending.destination) return;
        await chrome.storage.session.remove(key);
    } finally {
        claimingScript.delete(frame.tabId);
    }
    try {
        const results = await chrome.userScripts.execute({
            target: { tabId: frame.tabId, documentIds: [frame.documentId] },
            js: [{ code: scriptSource(pending.script) }], world: "USER_SCRIPT"
        });
        if (results[0] && results[0].error) console.warn("GuyStation Browser script:", results[0].error);
    } catch (error) {
        console.warn("Check Allow User Scripts in GuyStation Remote's extension details.", error);
        await chrome.action.setBadgeText({ tabId: frame.tabId, text: "!" });
        await chrome.action.setTitle({ tabId: frame.tabId, title: "Browser script unavailable. Check Allow User Scripts in extension details." });
    }
}

chrome.webNavigation.onDOMContentLoaded.addListener(frame => {
    runLaunchScript(frame).catch(error => console.debug("GuyStation Browser tab unavailable.", error));
}, webPages);

const returningTabs = new Set();
async function returnToMenu(childId) {
    if (returningTabs.has(childId)) return;
    returningTabs.add(childId);
    try {
        await closePlayerTab(childId);
    } finally {
        returningTabs.delete(childId);
    }
}

async function playerOwner(childId) {
    const key = "launch:" + childId;
    return (await chrome.storage.session.get(key))[key];
}

async function closePlayerTab(childId) {
    const owner = await playerOwner(childId);
    if (!owner) return;
    const child = await chrome.tabs.get(childId);
    if (!child.active || !(await chrome.windows.get(child.windowId)).focused) return;
    const menu = await chrome.tabs.get(owner.stationTabId).catch(() => null);
    if (menu && webOrigin(menu.url) === owner.origin) {
        const activated = await chrome.tabs.update(menu.id, { active: true }).catch(() => null);
        if (activated) await chrome.windows.update(activated.windowId, { focused: true }).catch(() => {});
    }
    await chrome.tabs.remove(childId);
}

// A focused player overlay may close or change frames between two physical Escape presses.
// One foreground tab can own the gesture. The worker stays awake for its 2.5-second hold.
let escapeGesture = null;
function clearEscape() {
    if (escapeGesture) clearTimeout(escapeGesture.timer);
    escapeGesture = null;
}

async function finishEscapeHold(gesture, documentId) {
    const held = await chrome.tabs.sendMessage(gesture.tabId, { type: "isEscapeHeld" }, { documentId }).catch(() => false);
    // If this frame lost focus or closed, a later trusted keyup can still confirm the duration.
    if (held !== true || escapeGesture !== gesture || !gesture.down || gesture.documentId !== documentId) return;
    clearEscape();
    await returnToMenu(gesture.tabId);
}

async function playerEscape(request, sender) {
    const { id: tabId, windowId, active } = sender.tab;
    const { phase, at } = request;
    if (!active || !sender.documentId || (sender.documentLifecycle && sender.documentLifecycle !== "active") || !Number.isFinite(at)) return;
    const previous = escapeGesture && escapeGesture.tabId === tabId ? escapeGesture : null;
    if (previous && at < previous.pressedAt && phase !== "fullscreenHold") return;
    if (phase === "release" || phase === "cancel") {
        if (previous) {
            clearTimeout(previous.timer);
            const completedHold = previous.down && phase === "release" && at - previous.pressedAt >= 2500;
            previous.down = false;
            if (completedHold) {
                clearEscape();
                return returnToMenu(tabId);
            }
        }
        return;
    }
    if (phase === "press") {
        if (previous && previous.tap && at - previous.pressedAt <= 500) {
            clearEscape();
            return returnToMenu(tabId);
        }
    } else if (phase === "continue") {
        if (!previous || !previous.down) return;
    } else if (phase !== "fullscreenHold") return;

    // New frames can confirm the physical hold without starting its timer over.
    const gesture = phase !== "press" && previous && previous.down ? previous : {
        tabId, windowId, pressedAt: at, tap: phase === "press", down: true
    };
    clearEscape();
    escapeGesture = gesture;
    gesture.documentId = sender.documentId;
    const remaining = gesture.pressedAt + 2500 - (performance.timeOrigin + performance.now());
    gesture.timer = setTimeout(() => {
        finishEscapeHold(gesture, sender.documentId).catch(error => console.debug("GuyStation player unavailable.", error));
    }, Math.max(0, Math.min(2500, remaining)));
}

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    if (escapeGesture && escapeGesture.windowId === windowId && escapeGesture.tabId !== tabId) clearEscape();
});
chrome.windows.onFocusChanged.addListener(windowId => {
    if (escapeGesture && escapeGesture.windowId !== windowId) clearEscape();
});

chrome.runtime.onMessage.addListener((request, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !sender.tab) return;
    let operation;
    if (request.type === "isGuyStationPlayer") operation = playerOwner(sender.tab.id).then(Boolean);
    else if (request.type === "playerEscape") operation = playerEscape(request, sender);
    else if (request.type === "launch") operation = launch(request, sender);
    else if (request.type === "returnToGuyStation") operation = returnToMenu(sender.tab.id);
    else return;
    operation.then(result => respond(result !== false), error => {
        console.warn("GuyStation Remote:", error);
        respond(false);
    });
    return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
    if (escapeGesture && escapeGesture.tabId === tabId) clearEscape();
    chrome.storage.session.remove(["launch:" + tabId, "script:" + tabId]);
});
