# OBS Map Privacy

> **New in [2.4.0 beta](https://github.com/ceyoung75/OBS-Map-Privacy/releases/tag/v2.4.0): game profiles.** Give each game its own map
> key, Hold or Toggle mode and timing. Click into a game and the app arms the
> right one by itself, so there is no switching by hand.
> [How it works](#game-profiles)

## Download

**[2.4.0 beta: Windows installer](https://github.com/ceyoung75/OBS-Map-Privacy/releases/tag/v2.4.0)**
*(pre-release)*. Run **OBS-Map-Privacy-Setup-2.4.0.exe** and it installs like a
normal program, per user with no admin needed, with Start menu and desktop
shortcuts. The last installer page has **Start OBS Map Privacy with Windows**,
which opens the app minimized when you log in; you can change it later in the
app under **Windows**. Also includes the beta game profiles, and the beta
Toggle filter mode for vertical canvases. A portable zip is on the same page if you'd rather not install.

**[Stable release (2.1.1)](https://github.com/ceyoung75/OBS-Map-Privacy/releases/latest)**:
portable exe, no installer, Switch scene mode only.

> Using a portable exe? Don't run it from inside the zip. Windows unpacks it
> to a temporary folder and clears it on restart, so the app seems to delete
> itself. Move it into a folder of its own first, or use the installer.

Setup steps are in [QUICKSTART.md](QUICKSTART.md). The rest of this README is
for building and contributing.

Hides your map from stream while it's open, so stream snipers never see it.
Two ways to hide:

- **Switch scene**: swap to a privacy scene, then back. Simple, but only the
  main canvas follows the program scene.
- **Toggle filter** *(beta, 2.2.0+)*: turn on a named filter on every source that has it, then
  off. A filter belongs to the source, so every scene and every canvas showing
  it (native horizontal, SE Live vertical, Aitum Vertical, OBS multi-canvas)
  hides on the same frame. Use this if you stream vertical too.

Two systems, one armed at a time:

- **Hold**: hide while the key is held, show on release. Rust's hold-`G` map.
- **Toggle**: first press hides, next press shows. For games where `M` opens
  the map and `M` closes it again.

Arming one disarms the other, so a key bound in both can never fight over the
scene.

<p align="center"><img src="docs/screenshot.png" alt="OBS Map Privacy window: connection, how to hide (Toggle filter selected), timing, and the Hold and Toggle systems" width="500"></p>

Talks to OBS over the built-in obs-websocket **5** server (OBS 28+), so it works
whether OBS runs on the gaming PC or a separate streaming PC.

## Building from source

Needs Node.js 20+ on Windows.

```bash
npm install
```

Run it:

```bash
npm start
```

Tests (the controller state machine — press/release, delays, guards, fail-safes):

```bash
npm test
```

Installer and portable exe — output is `dist/OBS-Map-Privacy-Setup-<version>.exe`
(NSIS, per-user, finish page offers *Start with Windows*; see
`build/installer.nsh`) and `dist/OBS-Map-Privacy-<version>.exe` (~71 MB,
self-contained, extracts to `%TEMP%` at launch):

```bash
npm run dist
```

### If the build fails

**"Could not find any Visual Studio installation"** — electron-builder runs
`@electron/rebuild` on native deps by default. `uiohook-napi` and `koffi` are
N-API and ship prebuilds, so they need no rebuild; `"npmRebuild": false` in the build config
already disables this. Don't install Visual Studio for it.

**"Cannot create symbolic link ... libcrypto.dylib"** — electron-builder's
`winCodeSign` bundle contains macOS symlinks, and Windows refuses to create them
without Developer Mode or elevation. Nothing in a Windows build uses those files.
Prime the cache by hand and rebuild:

```bash
node_modules/7zip-bin/win/x64/7za.exe x "$LOCALAPPDATA/electron-builder/Cache/winCodeSign/<id>.7z" "-o$LOCALAPPDATA/electron-builder/Cache/winCodeSign/winCodeSign-2.6.0" -y
```

It exits 2 on those two symlinks; everything else, including `signtool.exe`,
extracts fine and the build then succeeds.

The exe is unsigned, so SmartScreen will warn on first run.

## Setup

1. **OBS** → Tools → WebSocket Server Settings. Enable the server, note the port
   (**4455** by default — the old 4.9 plugin used 4444) and password. The 4.9
   compat plugin can be uninstalled.
2. Enter the address as `host:port`, e.g. `127.0.0.1:4455` (the default, for OBS on the same PC) or `192.168.1.50:4455` for OBS on another machine, and the password,
   then press Enter (or click away) to connect. Typing saves as you go but does
   not reconnect on every keystroke — that would drop a live socket mid-type.
   Scene dropdowns populate once connected.
3. Under **How to hide**, pick **Switch scene** (then the live and privacy
   scenes) or **Toggle filter** (then the live scene and a filter name). Use
   Toggle filter if you also stream a vertical canvas. See
   [Toggle filter mode](#toggle-filter-mode).
4. On the **Hold** card, click **Rebind** and press `G`. On the **Toggle**
   card, click **Rebind** and press `M`. Then click **Arm** on the one for the
   game you're playing.
5. Optional but recommended: click **Detect** on each card, then click into the
   game within 5 seconds. Its exe is added to **Only in these apps**, so the key
   is ignored in Discord, a browser or chat. You can also type exe names,
   comma-separated (`RustClient.exe`). Empty means every app.

Upgrading from 1.x: the old key, armed state and max hold carry over to the Hold
system automatically.

Settings save immediately and re-arm on next launch. The password is encrypted
with Windows DPAPI, scoped to your user account — copying `settings.json` to
another machine will not carry it over.

## Toggle filter mode

> **Beta.** Toggle filter mode ships in the
> [pre-releases](https://github.com/ceyoung75/OBS-Map-Privacy/releases) from 2.2.0
> on and may still change. Bug reports and clips from SE Live / Aitum Vertical
> setups are welcome in [Issues](https://github.com/ceyoung75/OBS-Map-Privacy/issues).

<table>
  <tr>
    <td align="center"><img src="docs/hide-scene.png" alt="How to hide set to Switch scene, with live and privacy scene dropdowns" width="420"><br><sub>Switch scene: main canvas only</sub></td>
    <td align="center"><img src="docs/hide-filter.png" alt="How to hide set to Toggle filter, with a Map Hide filter found on Game Capture and Vertical Game Capture" width="420"><br><sub>Toggle filter: every canvas, same frame</sub></td>
  </tr>
</table>

`SetCurrentProgramScene` only moves the main canvas. A second canvas (SE Live,
Aitum Vertical) switches its own scene later, if at all, which leaks a few
frames of map. Filter mode avoids scene switches entirely:

- You pick a filter **name**. On connect, and whenever sources or filters change,
  the app reads `GetSourceFilterList` for every input and scene (one batch) and
  indexes which sources carry that name.
- Hide and show send `SetSourceFilterEnabled` for every one of those sources in
  a single `RequestBatch`, so OBS applies them together.
- Inputs that only appear on a plugin canvas are still ordinary OBS inputs, so
  they are found the same way. Separate game captures per canvas each need a
  filter of the same name; one shared capture needs one.
- The scene guard still applies. Scene changes while hidden are ignored (the
  filter follows the source); turning the filter off by hand in OBS counts as
  the map closing, like a manual scene change does in scene mode.
- Changing the hide method or filter while hidden undoes the old hide first.

A Color Correction filter at Opacity 0 over a cover image is the suggested
setup; any filter works. A beginner walkthrough is in
[QUICKSTART.md](QUICKSTART.md#step-by-step-example).

<p align="center"><img src="docs/filter-how-it-works.png" alt="Map closed: filter off, viewers see the game. Map open: filter on, the game turns see-through and viewers see the map hidden image." width="700"></p>

## Game profiles

> **Beta.** New in the [2.4.0](https://github.com/ceyoung75/OBS-Map-Privacy/releases/tag/v2.4.0) pre-release and may still change.
> Please report anything odd in
> [Issues](https://github.com/ceyoung75/OBS-Map-Privacy/issues).

<p align="center"><img src="docs/game-profiles.png" alt="Games section with Default, Rust and Tarkov profiles, each showing its armed key, and the Tarkov profile open for editing" width="500"></p>

Each game can have its own armed system, keys and timing. Under **Games**, click
**+ Add game**, then **Detect**, and click into the game. The profile starts as a
copy of the one you were on. From then on it is armed whenever that game has
focus.

- **Default** is your original setup. It covers any app without a profile. If its
  app list is empty, it takes over when its own key is pressed in such an app.
- A game profile's keys only fire in that game. Alt-tabbing to an app with no
  profile leaves the current one in place.
- The switch happens on focus (checked every 500 ms) and again on the keydown
  itself, so pressing the map key right after alt-tabbing still hides.
- While the stream is hidden the profile does not change on focus, so
  alt-tabbing with the map open doesn't show it. Pressing the other game's map
  key does hand over.
- **Arm** and disarm apply to the profile shown. Disarming one game leaves the
  others armed.
- Scenes and hide method are shared by all games. Tick **Use separate scenes or
  filter for this game** to split one off.
- An exe belongs to one profile. Adding it to another moves it.

## Set a transition override

`SetCurrentProgramScene` plays whatever transition is active, and the v5 protocol
has no per-request override. A 300ms fade means 300ms of visible map.

In OBS, right-click **each** of the two scenes → **Transition Override** → `Cut`.
Do this or the tool will feel sluggish and leak frames. (Scene mode only.
Filter mode has no transition.)

## Which machine does this run on?

The one you play on. It hooks the keyboard locally and talks to OBS over the
network, so it belongs on the gaming PC even when OBS lives on another box.

## Behaviour notes

- The key **passes through** to the game — `uIOhook` observes, it does not filter.
- The return scene is captured at keydown, not hardcoded, so it works from any
  scene when the guard is off.
- **App filter**: checked on keydown only. A key pressed in the game and
  released after alt-tabbing still ends the hold. If the focused app can't be
  read, the key fires anyway: a stray swap beats a leaked map. The first press
  from an app not on the list is logged, so you can see why nothing happened.
- **Scene guard** (on by default): only fires when the configured live scene is
  the active scene, so the hotkey can't yank you off a BRB or intermission scene.
- **Release delay** (100ms): stays hidden briefly after release, covering the
  round trip back. Re-pressing during this window cancels the restore.
- **Max hold** (Hold, 30s): alt-tabbing mid-hold can swallow the key-up. This
  force-restores rather than stranding you on the privacy scene live.
- **Max hide** (Toggle, 120s): the game can close the map on its own (death,
  a menu), and the tool never hears about it. This force-restores so the stream
  isn't stuck hidden. Set it to the longest you'd ever keep the map open.
- **Esc closes** (Toggle, on by default): most games close the map on Esc, so
  Esc while hidden counts as a close.
- **Toggle out of sync?** Press the **Resync key** (or the Resync button) once.
  It flips the hide state without the game seeing the map key, so one press
  fixes it whichever way round it went. Bind it to a key the game doesn't use.
  Switching scenes by hand in OBS also works: the tool sees it and treats the
  map as closed.
- Known desync causes, now handled: a press landing in the gap after a restore
  was ignored by the scene guard (the scene cache now updates on send); a lost
  key-up swallowed the next press (a keydown after >1.1s of silence now counts
  as fresh); a press while OBS was reconnecting was dropped (toggle now
  remembers it). Still possible: the game closing the map itself, or Max hide
  restoring while the map is genuinely open. That's what Resync is for.
- Activity is also written to `%APPDATA%\obs-map-privacy\activity.log`, so a
  desync can be traced after a session.
- Switching the armed system, or disarming, restores the live scene at once.
- Restores on socket loss + reconnect, and on quit. A restore that happened
  while OBS was unreachable is replayed on reconnect, unless the scene was
  changed in OBS meanwhile.
- Single-instance locked — two copies would fight over the scene.

## App filter internals

`src/main/foreground.js` calls `GetForegroundWindow`, `GetWindowThreadProcessId`
and `QueryFullProcessImageNameW` through `koffi` (an FFI library, no compiler
needed). It asks only for `PROCESS_QUERY_LIMITED_INFORMATION`, which Windows
grants even for anti-cheat protected game processes. A lookup takes about a
microsecond, so it runs synchronously on keydown.

## If you ever catch a leaked frame

The map renders locally the instant you press; the scene switch has to cross the
network. On a wired LAN that's a few ms against a 16ms frame, so it should be
invisible. If a VOD ever shows one, add a **Render Delay** filter (~150ms) to the
game capture source — that pushes the map's appearance on stream behind the
switch. Cost is A/V sync, correctable with a matching Sync Offset on your audio
sources. Don't do this preemptively.

## Layout

```
src/main/index.js       app lifecycle, IPC, state push to renderer
src/main/controller.js  the state machine (hotkey -> OBS)
src/main/obs.js         websocket 5 client, scene + filter caches, backoff reconnect
src/main/hotkey.js      global hook, arm/disarm, rebind capture, app filter hook
src/main/profiles.js    game profiles (pure functions over settings)
src/main/foreground.js  focused app's exe name via Win32 (koffi)
src/main/store.js       JSON settings + DPAPI-encrypted password
src/main/startup.js     Start with Windows (HKCU Run value, shared with the installer)
build/installer.nsh     installer finish page + uninstall cleanup
src/renderer/           UI
test/controller.test.js    hold + toggle state machine
test/reconnect.test.js     OBS client reconnect behaviour
test/hotkey-store.test.js  app filter, Esc, settings migration
test/obs-filter.test.js    filter index, batched filter switching
test/profiles.test.js      game profiles
```

## License

MIT. See [LICENSE](LICENSE).
