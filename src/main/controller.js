const EventEmitter = require('events');

/**
 * Ties the hotkey to OBS.
 *
 * Two systems, only one armed at a time (settings.activeSystem):
 *
 *   hold    Hide while the key is held, show on release. Rust's hold-G map.
 *   toggle  First press hides, next press shows. For games where the map key
 *           opens the map and the same key closes it. Escape also closes,
 *           when escCloses is on, because most games close the map on Esc.
 *
 * Two ways to hide (settings.hideMethod):
 *
 *   scene   Switch the program scene to the privacy scene, then back. Only the
 *           main canvas follows, so a second canvas (SE Live, Aitum Vertical,
 *           OBS multi-canvas) catches up late and leaks a few frames.
 *   filter  Enable a named filter on every source that has it, then disable
 *           it. A filter belongs to the source, so every scene and every canvas
 *           showing that source changes on the same frame. Separate game
 *           captures per canvas each carry a filter of the same name.
 *
 * States: idle -> active (hidden) -> releasing (release delay running, still
 * hidden) -> idle.
 *
 * Everything on the keydown path is synchronous. The return scene and filter
 * state come from caches rather than a round trip to OBS, so there is no await
 * between "key went down" and "hide it".
 */
class Controller extends EventEmitter {
  constructor(obs, hotkey, store) {
    super();
    this.obs = obs;
    this.hotkey = hotkey;
    this.store = store;

    this.active = false;
    this.returnScene = null;
    this._releaseTimer = null;
    this._maxHoldTimer = null;
    // A restore that ran while the socket was down, so OBS never got it. A scene
    // name in scene mode, true in filter mode.
    this._pendingRestore = null;

    hotkey.on('press', () => this._onPress());
    hotkey.on('release', () => this._onRelease());
    hotkey.on('escape', () => this._onEscape());
    hotkey.on('resync', () => this.resync());

    obs.on('disconnected', () => {
      this.emit('log', 'OBS connection lost.');
    });

    obs.on('connected', () => this._onReconnected());

    // Someone switched scenes (or flipped the filter) in OBS while we were
    // hiding. In toggle mode that is the manual fix for a desync, so stop
    // tracking the map as open rather than fighting it -- otherwise the next
    // press "closes" a map that the user has already dealt with, and the
    // inversion carries on.
    this._lastSentAt = 0;
    obs.on('scene', (name, info) => {
      if (!(info && info.refresh)) this._onSceneChanged(name);
    });
    obs.on('filter', (enabled, info) => {
      if (!(info && info.refresh)) this._onFilterChanged(enabled);
    });
  }

  /** Hidden, about to show, or owing OBS a restore. Not a time to change settings. */
  get busy() {
    return this.active || this._releaseTimer !== null || this._pendingRestore !== null;
  }

  _settings() {
    return this.store.get();
  }

  get mode() {
    return this._settings().activeSystem === 'toggle' ? 'toggle' : 'hold';
  }

  get method() {
    return this._settings().hideMethod === 'filter' ? 'filter' : 'scene';
  }

  /** Null when the hide target is configured, else a reason to log. */
  _targetProblem(s) {
    if (this.method === 'filter') {
      if (!s.filterName) return 'No filter selected.';
      if (this.obs.connected && !this.obs.filterTargets.length) {
        return `No source in OBS has a filter named "${s.filterName}".`;
      }
      return null;
    }
    return s.privacyScene ? null : 'No privacy scene selected.';
  }

  /** Whether OBS is currently showing the hidden state, from the caches. */
  _hiddenInObs() {
    if (this.method === 'filter') return this.obs.filterEnabled === true;
    return this.obs.currentScene === this._settings().privacyScene;
  }

  _hide() {
    this._sent();
    if (this.method === 'filter') {
      this.obs.setFilter(true);
    } else {
      this.obs.setScene(this._settings().privacyScene);
    }
  }

  /** Undo the hide. Returns false when there was nothing to go back to. */
  _show(scene) {
    if (this.method === 'filter') {
      this._sent();
      this.obs.setFilter(false);
      return true;
    }
    if (!scene) return false;
    this._sent();
    this.obs.setScene(scene);
    return true;
  }

  _hiddenLabel(s) {
    return this.method === 'filter'
      ? `filter "${s.filterName}" on ${this.obs.filterTargets.map((t) => `"${t.source}"`).join(', ')}`
      : `"${s.privacyScene}"`;
  }

  _onPress() {
    const s = this._settings();

    // Toggle: a press while the map is open is the close.
    if (this.mode === 'toggle' && this.active && !this._releaseTimer) {
      this._scheduleRestore();
      return;
    }

    const problem = this._targetProblem(s);
    if (problem) {
      this.emit('log', problem);
      return;
    }

    // Re-press during the release delay: we are still hidden, so cancel the
    // pending restore and keep the stashed return scene. In toggle mode this is
    // the map being reopened straight after a close.
    if (this._releaseTimer) {
      clearTimeout(this._releaseTimer);
      this._releaseTimer = null;
      this._armMaxHold();
      this.emit('state');
      return;
    }

    if (this.active) return;

    if (!this.obs.connected) {
      // Hold can just drop it. Toggle can't: the map is now open in game, and
      // forgetting that inverts every press after. Track it and let the
      // reconnect handler hide it.
      if (this.mode === 'toggle' && (this.method === 'filter' || s.liveScene)) {
        this.returnScene = this.method === 'scene' ? s.liveScene : null;
        this._pendingRestore = null;
        this.active = true;
        this._armMaxHold();
        this.emit('log', 'Map opened while OBS is not connected -- will hide on reconnect.');
        this.emit('state');
      } else {
        this.emit('log', 'Key pressed but OBS is not connected.');
      }
      return;
    }

    const current = this.obs.currentScene;

    if (s.requireLiveScene && s.liveScene && current !== s.liveScene) {
      this.emit('log', `Ignored: active scene is "${current}", not "${s.liveScene}".`);
      return;
    }

    if (this.method === 'scene') {
      this.returnScene = current || s.liveScene || null;
      if (!this.returnScene) {
        this.emit('log', 'Ignored: no scene to return to.');
        return;
      }
    } else {
      this.returnScene = null;
    }

    this._pendingRestore = null;
    this.active = true;
    this._hide();
    this._armMaxHold();
    this.emit('log', `Hidden -> ${this._hiddenLabel(s)}`);
    this.emit('state');
  }

  _onRelease() {
    if (this.mode !== 'hold') return;
    if (!this.active) return;
    this._scheduleRestore();
  }

  _onEscape() {
    if (this.mode !== 'toggle' || !this.active || this._releaseTimer) return;
    const toggle = this._settings().toggle || {};
    if (toggle.escCloses === false) return;
    this.emit('log', 'Esc closed the map.');
    this._scheduleRestore();
  }

  _scheduleRestore() {
    this._clearMaxHold();
    if (this._releaseTimer) return;

    const delay = Math.max(0, Number(this._settings().releaseDelayMs) || 0);
    this._releaseTimer = setTimeout(() => {
      this._releaseTimer = null;
      this._restore(false);
    }, delay);

    this.emit('state');
  }

  _restore(quiet) {
    const scene = this.returnScene;
    this.active = false;
    this.returnScene = null;
    this._clearMaxHold();

    if (this.method === 'filter') {
      if (this.obs.connected) this._show();
      else this._pendingRestore = true;
      if (!quiet) this.emit('log', 'Shown -> filter off');
    } else if (scene) {
      if (this.obs.connected) this._show(scene);
      else this._pendingRestore = scene;
      if (!quiet) this.emit('log', `Shown -> "${scene}"`);
    }
    this.emit('state');
  }

  _sent() {
    this._lastSentAt = Date.now();
  }

  /** The hide was undone from inside OBS: drop our open-map state. */
  _externallyClosed(why) {
    // Our own changes echo back as events, sometimes late. Ignore anything
    // arriving shortly after we sent one.
    if (Date.now() - this._lastSentAt < 1500) return;

    if (this._releaseTimer) {
      clearTimeout(this._releaseTimer);
      this._releaseTimer = null;
    }
    this._clearMaxHold();
    this.active = false;
    this.returnScene = null;
    this.hotkey.forceRelease();
    this.emit('log', `${why} -- map treated as closed.`);
    this.emit('state');
  }

  _onSceneChanged(name) {
    // In filter mode scene changes are the streamer's business: the filter
    // follows the source into whatever scene they switch to.
    if (this.method !== 'scene') return;
    if (!this.active || !name) return;
    if (name === this._settings().privacyScene) return;
    this._externallyClosed(`Scene changed to "${name}" in OBS`);
  }

  _onFilterChanged(enabled) {
    if (this.method !== 'filter') return;
    if (!this.active || enabled) return;
    this._externallyClosed('Filter turned off in OBS');
  }

  _onReconnected() {
    if (this.active) {
      // Hold: the key is no longer down, so the restore was lost in the gap.
      if (this.mode === 'hold' && !this.hotkey.isDown) {
        this.emit('log', 'Reconnected while hidden -- restoring.');
        this._restore(true);
        return;
      }
      // Still meant to be hidden (key held, or toggle map open). Make sure OBS
      // agrees, in case the hide itself was the request that got lost.
      if (!this._targetProblem(this._settings()) && !this._hiddenInObs()) this._hide();
      return;
    }

    const pending = this._pendingRestore;
    this._pendingRestore = null;
    // Only undo our own hide. If someone switched scenes in OBS meanwhile,
    // leave their choice alone.
    if (pending && this._hiddenInObs()) {
      this.emit('log', 'Reconnected -- applying the restore that was missed.');
      this._show(typeof pending === 'string' ? pending : null);
    }
  }

  _maxHoldMs() {
    const s = this._settings();
    const sys = this.mode === 'toggle' ? s.toggle : s.hold;
    return Number(sys && sys.maxHoldMs) || 0;
  }

  _armMaxHold() {
    this._clearMaxHold();
    const ms = this._maxHoldMs();
    if (ms <= 0) return;

    // Hold: alt-tabbing mid-hold can eat the keyup. Toggle: the game can close
    // the map on its own (death, menus), and we never hear about it. Either
    // way, without this the stream stays hidden indefinitely.
    this._maxHoldTimer = setTimeout(() => {
      this._maxHoldTimer = null;
      this.emit('log', `Max hide time (${ms}ms) exceeded -- forcing restore.`);
      this.hotkey.forceRelease();
      this._restore(false);
    }, ms);
  }

  _clearMaxHold() {
    if (this._maxHoldTimer) {
      clearTimeout(this._maxHoldTimer);
      this._maxHoldTimer = null;
    }
  }

  /**
   * Toggle only: flip what we think the map is doing, without the game seeing a
   * map key. If the stream is hidden with the map closed, this shows it. If the
   * map is open on stream, this hides it. One press fixes either desync.
   */
  resync() {
    if (this.mode !== 'toggle') return;
    const s = this._settings();

    // Releasing means we already believe the map is closed. Flip to open.
    if (this._releaseTimer) {
      clearTimeout(this._releaseTimer);
      this._releaseTimer = null;
      this._armMaxHold();
      this.emit('log', 'Resync: treating the map as open.');
      this.emit('state');
      return;
    }

    if (this.active) {
      this.emit('log', 'Resync: treating the map as closed.');
      this._restore(true);
      return;
    }

    if (this._targetProblem(s)) return;

    // Stuck hidden while we think the map is closed: the stream is visibly
    // hidden, so the fix is to show it.
    if (this._hiddenInObs()) {
      if (this.method === 'filter') {
        this.emit('log', 'Resync: filter was stuck on -- turning it off.');
        this._show();
      } else if (s.liveScene) {
        this.emit('log', 'Resync: privacy scene was stuck up -- showing live.');
        this._show(s.liveScene);
      }
      return;
    }

    if (this.method === 'scene') {
      this.returnScene = this.obs.currentScene || s.liveScene || null;
      if (!this.returnScene) return;
    }
    this.active = true;
    this._pendingRestore = null;
    if (this.obs.connected) this._hide();
    this._armMaxHold();
    this.emit('log', 'Resync: treating the map as open.');
    this.emit('state');
  }

  /**
   * Show the stream now, skipping the release delay. Used when the armed system
   * or the hide method changes, or everything is disarmed, so nothing is
   * stranded hidden.
   */
  cancel() {
    if (this._releaseTimer) {
      clearTimeout(this._releaseTimer);
      this._releaseTimer = null;
    }
    if (this.active) this._restore(false);
    this.hotkey.forceRelease();
  }

  /** Best-effort restore on shutdown. Returns a promise the quit path can await. */
  async restoreForShutdown() {
    if (this._releaseTimer) {
      clearTimeout(this._releaseTimer);
      this._releaseTimer = null;
    }
    this._clearMaxHold();

    if (!this.active) return;
    const scene = this.returnScene;
    this.active = false;
    this.returnScene = null;
    if (!this.obs.connected) return;

    let undo = null;
    if (this.method === 'filter') undo = this.obs.setFilter(false);
    else if (scene) undo = this.obs.setScene(scene);
    if (undo) await Promise.race([undo, new Promise((r) => setTimeout(r, 1500))]);
  }

  snapshot() {
    return {
      active: this.active,
      releasing: this._releaseTimer !== null,
      returnScene: this.returnScene,
      mode: this.mode,
      method: this.method,
    };
  }
}

module.exports = { Controller };
