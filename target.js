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
        // A controller mapper may also generate Escape for this same press.
        ignoreUntil = now + doubleTapTime;
        for (const input of inputs.values()) {
            clearTimeout(input.timer);
            input.pressedAt = null;
        }
        if (chrome.runtime.id) chrome.runtime.sendMessage({type: "returnToGuyStation"}).catch(() => {});
    }

    function update(source, down, baseline = false, heldSince = null) {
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
        input.pressedAt = heldSince === null ? now : heldSince;
        if (heldSince === null && previous && previous.pressedAt !== null && now - previous.pressedAt <= doubleTapTime) {
            returnToMenu();
            return;
        }
        input.timer = setTimeout(() => {
            if (source === "Escape" || homeDown(gamepads()[source])) returnToMenu();
        }, Math.max(0, input.pressedAt + holdTime - now));
    }

    function reset() {
        for (const input of inputs.values()) clearTimeout(input.timer);
        inputs.clear();
        sampleHeldButtons = true;
        fullscreenExitAt = null;
    }

    // Register at document_start before a player can install its own capture handler.
    function onKeyDown(event) {
        if (!isPlayer || !event.isTrusted || event.key !== "Escape" || !focused()) return;
        if (!event.repeat) {
            // A fresh keydown proves the previous physical press ended, even if its keyup was lost.
            update("Escape", false);
            update("Escape", true);
        }
        // Chrome may consume the original Escape that exits native fullscreen.
        // A trusted repeat confirms the key is still held. Exiting alone is never a tap.
        else if (fullscreenExitAt !== null && performance.now() - fullscreenExitAt <= holdTime) {
            update("Escape", true, false, fullscreenExitAt);
        }
        fullscreenExitAt = null;
    }
    function onKeyUp(event) {
        if (isPlayer && event.isTrusted && event.key === "Escape") {
            fullscreenExitAt = null;
            update("Escape", false);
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
    if (typeof enableGuyStationIdleCursor === "function") enableGuyStationIdleCursor();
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
