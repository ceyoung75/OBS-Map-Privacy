# OBS Map Privacy — Quick Start

Stops stream snipers from seeing your map. When you open the map in game, OBS
switches to a "map hidden" scene; when you close it, OBS switches back. Your
key still works in the game as normal — the app only watches it.

Windows only. Works with OBS 28 or newer.

## 1. Run it

Go to the
[releases page](https://github.com/ceyoung75/OBS-Map-Privacy/releases) and
download **OBS-Map-Privacy-Setup-x.y.z.exe**. Run it and click through. It
installs like any other program and adds a Start menu and desktop shortcut. On
the last page, tick **Start OBS Map Privacy with Windows** if you want it to
open (minimized) every time you log in. You can change that later in the app
under **Windows**.

If you also stream a vertical canvas, see *Using a vertical canvas* below.

Windows will probably show **"Windows protected your PC"**, because the app is
not code-signed. Click **More info**, then **Run anyway**. You only need to do
this once.

> **Don't run it from inside the zip or the Downloads preview.** Windows
> unpacks it to a temporary folder and deletes it on restart, so the app
> "disappears". If you prefer the portable exe (`OBS-Map-Privacy-x.y.z.exe`,
> no install), move it into a folder of its own first, for example
> `Documents\OBS Map Privacy`. The app shows a yellow warning if it is running
> from a temporary folder.

Run it on the PC you **play** on. If OBS runs on a second streaming PC, that's
fine; the app talks to it over your network.

## 2. Turn on OBS's WebSocket server

In OBS: **Tools → WebSocket Server Settings**.

- Tick **Enable WebSocket server**.
- Note the **Server Port** (4455 unless you changed it).
- Tick **Enable Authentication** and click **Show Connect Info** to copy the
  password.

## 3. Make a privacy scene

> **Streaming vertical too?** If you use a second canvas (SE Live's vertical
> canvas, Aitum Vertical, or OBS's own multi-canvas), skip this step and follow
> **Using a vertical canvas** below instead. A scene switch only moves your
> main canvas, so the vertical one would show the map for a moment.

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

### Playing more than one game?

> **Beta:** this needs the 2.4.0 pre-release or newer, and may still change.

Under **Games**, click **+ Add game**, click **Detect**, then click into the game
within 5 seconds. Set that game's map key and click **Arm**. Do this once per
game. The app then arms the right key by itself when you click into a game.
**Default** covers any app you haven't added.

## 6. Test it

With OBS on your live scene, open and close the map in game and watch OBS
switch. If your map is still visible for a moment after you close it, raise
**Release delay** (300 ms works well).

## Using a vertical canvas (SE Live / Aitum Vertical)

> **Beta:** this needs the 2.2.0 pre-release or newer, and Toggle filter mode may still
> change. If something looks off, open an issue on GitHub with a short clip.

Switching scenes only changes your main (horizontal) canvas. Your vertical
canvas has its own scenes and catches up a fraction of a second later, long
enough to show the map. **Toggle filter** mode fixes this. Instead of
switching scenes, the app turns on a filter on your game capture, and every
canvas showing that capture hides on the same frame.

### How it works

Each scene gets two layers: your game on top, and a "map hidden" picture
underneath it. Normally the game covers the picture. When you open the map,
the app switches on a filter that makes the game see-through, so viewers see
the picture instead. Close the map and the filter switches off again.

![Map closed: filter off, viewers see the game. Map open: filter on, the game turns see-through and viewers see the map hidden image.](https://raw.githubusercontent.com/ceyoung75/OBS-Map-Privacy/main/docs/filter-how-it-works.png)

### Step-by-step example

This example uses Rust and a "Map Hidden" picture, but any game works the same
way. It takes about five minutes. You don't need to change any of your scenes
apart from adding one picture.

**Before you start, you need:**

- A picture to show while the map is open. Any image works: a logo, a
  "Map hidden" graphic, even a screenshot of your face cam. Save it somewhere
  you won't delete it, for example `Documents\Stream\map-hidden.png`.
- OBS open, with the app connected (steps 1, 2 and 4 above).

**Part 1: Your horizontal scene**

1. In OBS, click your normal gameplay scene in the **Scenes** list (for example
   *Gameplay*).
2. In the **Sources** list, click the **+** button and pick **Image**. Name it
   `Map Hidden Image` and click **OK**. Click **Browse**, pick your picture,
   and click **OK**.
3. Drag the picture to the size and position of your game. Easiest: right-click
   it → **Transform** → **Fit to screen**.
4. In the **Sources** list, drag `Map Hidden Image` so it sits **directly below**
   your game capture. The game must be **above** the picture. (Your stream looks
   the same as before, because the game covers the picture.)
5. Right-click your **game capture** (for example *Game Capture*) → **Filters**.
6. In the Filters window, click the **+** under **Effect Filters** (bottom
   left) and pick **Color Correction**.
7. Name it **exactly** `Map Hide` (capitals and space matter) and click **OK**.
8. On the right, drag **Opacity** all the way down to **0**. The game
   disappears in the preview and your picture shows. That's what viewers will
   see while your map is open.
9. Now turn the filter **off**: click the **eye icon** next to `Map Hide` in the
   list on the left. The game comes back. Leave it off; the app turns it on for
   you.
10. Close the Filters window.

**Part 2: Your vertical canvas**

11. Open your vertical canvas's gameplay scene (in SE Live or Aitum Vertical).
12. In that scene's own sources list, right-click its game capture →
    **Filters**.
    - **If `Map Hide` is already in the list**, both canvases use the same game
      capture. You're done with this part. Close the window.
    - **If the list doesn't have it**, your vertical canvas has its own game
      capture. Repeat steps 2 to 10 for this scene: add the picture below the
      game, then add a Color Correction filter named **exactly** `Map Hide`,
      with Opacity at 0, and turned off.

**Part 3: The app**

13. In OBS Map Privacy, under **How to hide**, click **Toggle filter**.
14. Set **Live scene** to your gameplay scene.
15. In **Filter name**, pick `Map Hide`. The line underneath lists every source
    that has the filter, for example *On: Game Capture, Vertical Game Capture*.
    Check that every game capture you set up is listed.

    ![Toggle filter selected, Map Hide found on Game Capture and Vertical Game Capture](https://raw.githubusercontent.com/ceyoung75/OBS-Map-Privacy/main/docs/hide-filter.png)

16. Set up your map key as in step 5 above, and click **Arm**.

**Part 4: Test it**

17. Go into your game and open the map. In OBS, both your horizontal and your
    vertical preview should show your picture. Close the map and both
    should show the game again.
18. If one canvas keeps showing the game while the map is open, that canvas's
    game capture doesn't have the filter. Go back to Part 2 and check the
    filter name is exactly `Map Hide`.

**Good to know:**

- You don't need a Transition Override in this mode, because no scene
  switches happen.
- Prefer a blur to a picture? Use a blur or pixelate filter instead of Color
  Correction, with the same name. You won't need the picture then.
- The picture can be anything, even a looping video, as long as it sits
  under the game capture.

## If Toggle mode gets out of step

If the stream shows the privacy scene while your map is closed (or the other
way round), the game closed the map without a key press, for example when you
died. Press the **Resync** button, or bind a **Resync key** to a key the game
doesn't use, and press it once. Switching scenes by hand in OBS also resets
it (in Toggle filter mode, turning the filter off by hand does the same).

If you never close the map, Toggle mode switches back by itself after
**Max hide** (2 minutes by default).

## Troubleshooting

- **Nothing happens when I press the key.** Check that the right mode is
  **armed**, that OBS is on the scene you picked as **Live scene**, and that
  the game is in the **Only in these apps** list (or that the list is empty).
- **Wrong game's key is armed.** Click the game under **Games** and check
  **Game exe** is right, and that switching on focus is ticked.
- **Toggle filter does nothing.** The note under **Filter name** must list your
  game captures. Filter names are case-sensitive, so `map hide` and `Map Hide`
  are different filters.
- **Vertical still shows the map briefly.** You are on **Switch scene**. Use
  **Toggle filter** (see above).
- **Won't connect.** Check the WebSocket server is enabled in OBS, and the
  port and password match. For OBS on another PC, allow OBS through that PC's
  firewall.
- **What happened?** Everything the app does is logged in
  `%APPDATA%\obs-map-privacy\activity.log`.
