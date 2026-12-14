# OBS Map Privacy — Quick Start

Stops stream snipers from seeing your map. When you open the map in game, OBS
switches to a "map hidden" scene; when you close it, OBS switches back. Your
key still works in the game as normal — the app only watches it.

Windows only. Works with OBS 28 or newer.

## 1. Run it

Download `OBS-Map-Privacy-2.1.1.exe` and double-click it. Nothing to install.

Windows will probably show **"Windows protected your PC"**, because the app is
not code-signed. Click **More info**, then **Run anyway**. You only need to do
this once.

Run it on the PC you **play** on. If OBS runs on a second streaming PC, that's
fine; the app talks to it over your network.

## 2. Turn on OBS's WebSocket server

In OBS: **Tools → WebSocket Server Settings**.

- Tick **Enable WebSocket server**.
- Note the **Server Port** (4455 unless you changed it).
- Tick **Enable Authentication** and click **Show Connect Info** to copy the
  password.

## 3. Make a privacy scene

Create a scene in OBS to show while your map is open. It can be anything: an
image, "Map hidden", your webcam on its own. You also need the scene you
normally play on (your live scene).

Then, so the switch is instant and never leaks a frame of the map:
right-click **each** of the two scenes in OBS → **Transition Override** →
**Cut**.

## 4. Connect the app

- **Address**: leave it at `127.0.0.1:4455` if OBS is on this PC. If OBS is on
  another PC, use that PC's IP, for example `192.168.1.50:4455`.
- **Password**: paste the OBS WebSocket password.
- Press **Enter**. The status at the top turns to connected.
- **Live scene**: pick the scene you play on.
- **Privacy scene**: pick the scene from step 3.

By default the app only switches when you are on your live scene, so pressing
the map key on a BRB or Starting Soon scene does nothing.

## 5. Set your map key

There are two modes. Pick the one that matches how your game's map works.

| Your game's map | Use | Example |
| --- | --- | --- |
| Open while you hold the key | **Hold** | Rust (hold G) |
| Press once to open, again to close | **Toggle** | Most games with M |

On that card:

1. Click **Rebind** and press your map key.
2. Click **Arm**. Only one mode is armed at a time.
3. Recommended: click **Detect**, then click into your game within 5 seconds.
   The key will now only work while the game is focused, so typing in Discord
   or chat won't flip your scene.

Settings save automatically and come back the next time you open the app.

## 6. Test it

With OBS on your live scene, open and close the map in game and watch OBS
switch. If your map is still visible for a moment after you close it, raise
**Release delay** (300 ms works well).

## If Toggle mode gets out of step

If the stream shows the privacy scene while your map is closed (or the other
way round), the game closed the map without a key press, for example when you
died. Press the **Resync** button, or bind a **Resync key** to a key the game
doesn't use, and press it once. Switching scenes by hand in OBS also resets it.

If you never close the map, Toggle mode switches back by itself after
**Max hide** (2 minutes by default).

## Troubleshooting

- **Nothing happens when I press the key.** Check that the right mode is
  **armed**, that OBS is on the scene you picked as **Live scene**, and that
  the game is in the **Only in these apps** list (or that the list is empty).
- **Won't connect.** Check the WebSocket server is enabled in OBS, and the
  port and password match. For OBS on another PC, allow OBS through that PC's
  firewall.
- **What happened?** Everything the app does is logged in
  `%APPDATA%\obs-map-privacy\activity.log`.
