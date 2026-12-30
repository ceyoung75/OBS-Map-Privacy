const EventEmitter = require('events');
const { uIOhook, UiohookKey } = require('uiohook-napi');

// uIOhook is a passive listener, not a filter. It observes the keypress and the
// game still receives it -- which is the whole point here, since the same G press
// has to open Rust's map.

const KEY_NAMES = (() => {
  const out = new Map();
  for (const [name, code] of Object.entries(UiohookKey)) {
    if (typeof code === 'number' && !out.has(code)) out.set(code, name);
  }
  return out;
})();

const STUCK_KEY_MS = 1100;

function labelFor(keycode) {
  if (keycode == null) return '';
  return KEY_NAMES.get(keycode) || `Key ${keycode}`;
}

class HotkeyListener extends EventEmitter {
  constructor() {
    super();
    this.started = false;
    this.keycode = null;
    this.armed = false;
    this.capturing = false;
    this._down = false;
    this._lastDownAt = 0;
    // Second key that flips the toggle state without the game seeing the map
    // key. Fixes a desync in one press, whichever way round it went.
    this.resyncKeycode = null;
    // Returns false to ignore a keydown, e.g. because the game isn't focused.
    this._filter = null;
    // Runs before a keydown is judged, so the right game's key can be armed
    // first. Polling the focused window alone would miss a fast alt-tab.
    this._beforeKey = null;

    this._onDown = (e) => this._handleDown(e);
    this._onUp = (e) => this._handleUp(e);
  }

  start() {
    if (this.started) return;
    uIOhook.on('keydown', this._onDown);
    uIOhook.on('keyup', this._onUp);
    uIOhook.start();
    this.started = true;
  }

  stop() {
    if (!this.started) return;
    uIOhook.off('keydown', this._onDown);
    uIOhook.off('keyup', this._onUp);
    try {
      uIOhook.stop();
    } catch {
      // Already torn down; nothing useful to do during shutdown.
    }
    this.started = false;
  }

  setKey(keycode) {
    this.keycode = keycode;
    this._down = false;
  }

  setResyncKey(keycode) {
    this.resyncKeycode = keycode;
  }

  setArmed(armed) {
    this.armed = armed;
    // Disarming mid-hold has to release, or the caller is stranded on the
    // privacy scene with no key event coming to get it back.
    if (!armed && this._down) {
      this._down = false;
      this.emit('release');
    }
  }

  /** fn(kind) -> bool, kind is 'press' or 'escape'. Applied to keydowns only. */
  setFilter(fn) {
    this._filter = typeof fn === 'function' ? fn : null;
  }

  /** fn(keycode), called on every keydown outside a rebind, armed or not. */
  setBeforeKey(fn) {
    this._beforeKey = typeof fn === 'function' ? fn : null;
  }

  _allowed(kind) {
    if (!this._filter) return true;
    try {
      return this._filter(kind) !== false;
    } catch {
      // A broken filter must not stop the hide. A stray swap beats a leaked map.
      return true;
    }
  }

  get isDown() {
    return this._down;
  }

  beginCapture() {
    this.capturing = true;
  }

  cancelCapture() {
    this.capturing = false;
  }

  _handleDown(e) {
    if (this.capturing) {
      this.capturing = false;
      if (e.keycode === UiohookKey.Escape) {
        this.emit('capture-cancelled');
      } else {
        this.emit('captured', { keycode: e.keycode, label: labelFor(e.keycode) });
      }
      return;
    }

    if (this._beforeKey) {
      try {
        this._beforeKey(e.keycode);
      } catch {
        // Carry on with whatever is armed.
      }
    }

    if (!this.armed) return;

    // Escape is reported separately: in toggle mode it closes the map in most
    // games, so the controller treats it as a close.
    if (e.keycode === UiohookKey.Escape && e.keycode !== this.keycode) {
      if (this._allowed('escape')) this.emit('escape');
      return;
    }

    if (this.resyncKeycode != null && e.keycode === this.resyncKeycode && e.keycode !== this.keycode) {
      // Explicit user action, so no app filter: it must work from anywhere.
      this.emit('resync');
      return;
    }

    if (this.keycode == null || e.keycode !== this.keycode) return;

    const now = Date.now();
    const sinceLast = now - this._lastDownAt;
    this._lastDownAt = now;
    // OS key-repeat fires keydown over and over, at 30+ per second once it
    // starts (at most ~1s after the press). A keydown after a longer silence
    // while still "down" means the keyup was lost (focus change, game eating
    // it), so treat it as a fresh press instead of swallowing it. A swallowed
    // press is exactly how toggle mode ends up inverted.
    if (this._down && sinceLast < STUCK_KEY_MS) return;

    // Only the keydown is filtered. A keyup always counts, so a key pressed in
    // the game and released after alt-tabbing still ends the hold.
    if (!this._allowed('press')) return;

    this._down = true;
    this.emit('press');
  }

  _handleUp(e) {
    if (!this.armed || this.keycode == null) return;
    if (e.keycode !== this.keycode) return;
    if (!this._down) return;

    this._down = false;
    this.emit('release');
  }

  /** Used by the max-hold watchdog to drop a keyup that never arrived. */
  forceRelease() {
    this._down = false;
  }
}

module.exports = { HotkeyListener, labelFor, UiohookKey };
