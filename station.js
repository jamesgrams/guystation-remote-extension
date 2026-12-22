// GuyStation calls this from its own page. No extension APIs are exposed here.
window.gsExtensionRunScript = function (url, script, options) {
    window.dispatchEvent(new CustomEvent("gsExtensionRunScript", {
        detail: { url, script, returnToGuyStation: !!options && options.returnToGuyStation === true }
    }));
};
