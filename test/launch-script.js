const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

async function check() {
    const event = { addListener() {} };
    const session = {};
    const injections = [];
    const chrome = {
        action: { onClicked: event }, runtime: { onMessage: event }, tabs: { onRemoved: event, onActivated: event },
        windows: { onFocusChanged: event },
        webNavigation: { onCommitted: event, onDOMContentLoaded: event },
        storage: { session: {
            async get(key) { return { [key]: session[key] }; },
            async remove(key) { delete session[key]; }
        } },
        userScripts: { async execute(injection) { injections.push(injection); return []; } }
    };
    const worker = vm.createContext({ chrome, URL, console });
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../background.js"), "utf8"), worker);

    const destination = "https://player.example";
    const key = "script:7";
    const script = ["attempts++; if (attempts < 2) throw new Error();", "played = true;"];
    session[key] = { script, destination, expires: Date.now() + 60000 };
    const frame = { tabId: 7, frameId: 0, documentId: "sign-in", url: "https://login.example/" };
    await worker.runLaunchScript(frame);
    assert(session[key]);
    assert.strictEqual(injections.length, 0);

    Object.assign(frame, { documentId: "player", url: destination + "/watch" });
    await worker.runLaunchScript(Object.assign({}, frame, { frameId: 1 }));
    await worker.runLaunchScript(frame);
    await worker.runLaunchScript(frame);
    assert.strictEqual(injections.length, 1);
    assert.strictEqual(injections[0].target.documentIds[0], "player");
    assert.strictEqual(injections[0].world, "USER_SCRIPT");
    const player = vm.createContext({ attempts: 0, played: false, setTimeout: resolve => resolve() });
    await vm.runInContext(injections[0].js[0].code, player);
    assert.strictEqual(player.attempts, 2);
    assert.strictEqual(player.played, true);

    session[key] = { script, destination, expires: Date.now() - 1 };
    await worker.runLaunchScript(frame);
    assert.strictEqual(injections.length, 1);
    assert.strictEqual(session[key], undefined);
}

check().catch(error => { console.error(error); process.exitCode = 1; });
