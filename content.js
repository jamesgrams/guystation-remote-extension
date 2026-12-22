// Installed in the isolated world of a paired GuyStation menu.
if (!globalThis.gsRemoteBridgeInstalled) {
    globalThis.gsRemoteBridgeInstalled = true;
    enableGuyStationIdleCursor();
    window.addEventListener("gsExtensionRunScript", event => {
        const detail = event.detail;
        if (!detail || typeof detail.url !== "string") return;
        chrome.runtime.sendMessage({
            type: "launch", url: detail.url, script: detail.script,
            returnToGuyStation: detail.returnToGuyStation === true
        }).catch(error => console.warn("GuyStation Remote could not open this item.", error));
    });
}
