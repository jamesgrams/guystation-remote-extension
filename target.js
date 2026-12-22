(async () => {
    if (globalThis.guyStationReturnInstalled) return;
    globalThis.guyStationReturnInstalled = true;

    const holdTime = 2500;
    const doubleTapTime = 500;
    const inputs = new Map();
    let ignoreUntil = 0;
    let sampleHeldButtons = true;
    let fullscreenExitAt = null;
    let isPlayer = false;
    let escapeHeld = false;

    function focused() {
        return !document.hidden && document.hasFocus();
    }

    function gamepads() {
        // Gamepad access can be unavailable under a site's Permissions Policy.
        try { return navigator.getGamepads(); } catch { return []; }
    }

    function homeDown(pad) {
        return pad && pad.connected && pad.mapping === "standard" && pad.buttons[16] && pad.buttons[16].pressed;
    }

    function returnToMenu() {
        const now = performance.now();
        if (!focused() || now < ignoreUntil) return;
        // Multiple controllers can request the same return.
        ignoreUntil = now + doubleTapTime;
        for (const input of inputs.values()) {
            clearTimeout(input.timer);
            input.pressedAt = null;
        }
        if (chrome.runtime.id) chrome.runtime.sendMessage({type: "returnToGuyStation"}).catch(() => {});
    }

    function update(source, down, baseline = false) {
        const previous = inputs.get(source);
        if (Boolean(previous && previous.down) === down) return;
        if (!down) {
            clearTimeout(previous.timer);
            previous.down = false;
            return;
        }

        const now = performance.now();
        const input = {down: true, pressedAt: null, timer: 0};
        inputs.set(source, input);
        if (baseline || now < ignoreUntil) return;
        input.pressedAt = now;
        if (previous && previous.pressedAt !== null && now - previous.pressedAt <= doubleTapTime) {
            returnToMenu();
            return;
        }
        input.timer = setTimeout(() => {
            if (homeDown(gamepads()[source])) returnToMenu();
        }, holdTime);
    }

    function reset() {
        for (const input of inputs.values()) clearTimeout(input.timer);
        inputs.clear();
        sampleHeldButtons = true;
        fullscreenExitAt = null;
        escapeHeld = false;
    }

    function sendEscape(phase, time) {
        if (chrome.runtime.id) chrome.runtime.sendMessage({
            type: "playerEscape", phase, at: performance.timeOrigin + time
        }).catch(() => {});
    }

    // Register at document_start before a player can install its own capture handler.
    function onKeyDown(event) {
        if (!isPlayer || !event.isTrusted || event.key !== "Escape" || !focused()) return;
        const now = performance.now();
        if (!event.repeat) {
            sendEscape("press", event.timeStamp);
        }
        // Chrome may consume the original Escape that exits native fullscreen.
        // A trusted repeat confirms the key is still held. Exiting alone is never a tap.
        else if (fullscreenExitAt !== null && now - fullscreenExitAt <= holdTime) {
            sendEscape("fullscreenHold", fullscreenExitAt);
        } else if (!escapeHeld) {
            // The original press may have landed in a frame whose overlay just closed.
            sendEscape("continue", now);
        }
        escapeHeld = true;
        fullscreenExitAt = null;
    }
    function onKeyUp(event) {
        if (isPlayer && event.isTrusted && event.key === "Escape") {
            fullscreenExitAt = null;
            escapeHeld = false;
            sendEscape(focused() ? "release" : "cancel", event.timeStamp);
        }
    }
    addEventListener("keydown", onKeyDown, true);
    addEventListener("keyup", onKeyUp, true);
    try {
        isPlayer = await chrome.runtime.sendMessage({type: "isGuyStationPlayer"}) === true;
    } catch {}
    if (!isPlayer) {
        removeEventListener("keydown", onKeyDown, true);
        removeEventListener("keyup", onKeyUp, true);
        return;
    }
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
        if (message.type === "isEscapeHeld" && sender.id === chrome.runtime.id) {
            // Focus in a nested frame also makes its ancestor document report hasFocus().
            const active = document.activeElement;
            respond(escapeHeld && focused() && !(active && /^(IFRAME|FRAME)$/.test(active.tagName)));
        }
    });
    addEventListener("blur", reset);
    addEventListener("pagehide", reset);
    document.addEventListener("visibilitychange", reset);
    document.addEventListener("fullscreenchange", () => {
        fullscreenExitAt = document.fullscreenElement ? null : performance.now();
    });

    // The top frame can read the controller even while an embedded player has keyboard focus.
    if (window !== window.top || !navigator.getGamepads) return;
    addEventListener("gamepaddisconnected", event => {
        const index = event.gamepad.index;
        const input = inputs.get(index);
        if (input) clearTimeout(input.timer);
        inputs.delete(index);
    });
    function poll() {
        if (!chrome.runtime.id) return;
        if (focused()) {
            const pads = gamepads();
            for (const pad of pads) {
                if (pad) update(pad.index, !!homeDown(pad), sampleHeldButtons);
            }
            sampleHeldButtons = false;
        }
        requestAnimationFrame(poll);
    }
    poll();
})();
