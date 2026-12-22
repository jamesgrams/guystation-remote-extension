// Called only in a paired menu or a Browser tab owned by a Remote Mode launch.
function enableGuyStationIdleCursor() {
    if (globalThis.guyStationIdleCursorInstalled) return;
    globalThis.guyStationIdleCursorInstalled = true;

    const displayMode = window.matchMedia("(display-mode: fullscreen)");
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(":root, :root * { cursor: none !important; }");
    let timer;
    let hidden = false;

    function reset() {
        clearTimeout(timer);
        if (hidden) {
            document.adoptedStyleSheets = document.adoptedStyleSheets.filter(current => current !== sheet);
            hidden = false;
        }
        const fillsDisplay = displayMode.matches || document.fullscreenElement ||
            (window === window.top && window.innerWidth === screen.width && window.innerHeight === screen.height);
        if (document.hidden || !fillsDisplay) return;
        timer = setTimeout(() => {
            document.adoptedStyleSheets.push(sheet);
            hidden = true;
        }, 5000);
    }

    function pointerActivity(event) {
        if (event.isTrusted && event.pointerType !== "touch") reset();
    }
    for (const event of ["pointermove", "pointerdown", "wheel"]) {
        window.addEventListener(event, pointerActivity, { capture: true, passive: true });
    }
    displayMode.addEventListener("change", reset);
    document.addEventListener("visibilitychange", reset);
    document.addEventListener("fullscreenchange", reset);
    window.addEventListener("pageshow", reset);
    window.addEventListener("resize", reset);
    reset();
}
