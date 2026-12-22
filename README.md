# GuyStation Remote Extension

Open Browser items on a remote Chromium device, run their GuyStation launch scripts, and return to the menu with your controller.

## Setup

1. Extract the extension into a folder you plan to keep. Use Chromium or Chrome 135 or later.
2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`. If you replaced an unpacked copy in place, click **Reload** on its extension card.
3. Open your GuyStation menu. Click **GuyStation Remote Extension** in Chromium’s Extensions menu once to pair that address. For an app or kiosk window, pair in a regular window using the same Chromium profile, then reload the app window. Pair each station address you use, including the port.
4. For Browser items with custom scripts, open the extension’s **Details** and enable **Allow User Scripts** on Chromium 138 or later. Chromium 135–137 uses the **Developer mode** switch for this permission. [Chrome user scripts documentation](https://developer.chrome.com/docs/extensions/reference/api/userScripts)

### Raspberry Pi

With Chromium 135 or later installed, run these commands as your desktop user.

```sh
mkdir -p "$HOME/.local/share/guystation"
git clone https://github.com/jamesgrams/guystation-remote-extension.git "$HOME/.local/share/guystation/remote-extension"
chromium --new-window chrome://extensions/
```

Choose **Load unpacked** and select `~/.local/share/guystation/remote-extension`, then pair your menu as described above. If you already use a ZIP copy, disable its extension card before loading the clone.

For later updates, run `git -C "$HOME/.local/share/guystation/remote-extension" pull --ff-only`, click **Reload** on the extension card, and reload the GuyStation menu. You can also pull over SSH as the Pi’s desktop user and restart Chromium or reboot the Pi. Open a fresh Browser item after updating.

## Controls

With **Remote Mode** enabled, launch a Browser item locally from the GuyStation menu. Hold the controller’s **Home** button for 2.5 seconds or tap it twice within half a second to close the player tab and bring the originating menu window forward. **Escape** supports the same gestures. The CD icon still opens a regular local tab. In the kiosk, **Ctrl+W** closes the active Browser tab.

In fullscreen, the paired menu and its Remote Mode Browser players hide the mouse pointer after five seconds of inactivity. Moving the mouse shows it again.

Controller Home works when Chromium exposes the pad with a standard mapping and the site allows gamepad input. If the controller maps Home to Escape, let Chromium receive the keystroke. A desktop shortcut bound to plain Escape takes precedence.

If a streaming site itself enters native fullscreen, Chromium can consume the first Escape to leave fullscreen. Controller Home still works there. With Escape, hold it, or double-tap after leaving the site's fullscreen player.

## Browser scripts

The extension runs the Browser item’s saved script lines in order on its destination page. It waits three seconds before each line and retries a failing line up to three times. Use the final site address for scripted items that redirect to a different origin. Only pair a GuyStation you trust to supply those scripts.
