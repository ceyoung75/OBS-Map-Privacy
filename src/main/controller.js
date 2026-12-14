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
 * States: idle -> active (privacy scene showing) -> releasing (release delay
 * running, still on privacy) -> idle.
 *
 * Everything on the keydown path is synchronous. The return scene comes from the
 * cached program scene rather than a GetCurrentProgramScene call, so there is no
 * await between "key went down" and "switch the scene".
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
    // A restore that ran while the socket was down, so OBS never got it.
    this._pendingRestore = null;

    hotkey.on('press', () => this._onPress());
    hotkey.on('release', () => this._onRelease());
    hotkey.on('escape', () => this._onEscape());
    hotkey.on('resync', () => this.resync());

    obs.on('disconnected', () => {
      this.emit('log', 'OBS connection lost.');
    });

    obs.on('connected', () => this._onReconnected());

    // Someone switched scenes in OBS while we were hiding. In toggle mode that
    // is the manual fix for a desync, so stop tracking the map as open rather
    // than fighting it -- otherwise the next press "closes" a map that the
    // user has already dealt with, and the inversion carries on.
    this._lastSentAt = 0;
    obs.on('scene', (name, info) => {
      if (!(info && info.refresh)) this._onSceneChanged(name);
    });
  }

  _settings() {
    return this.store.get();
  }

  get mode() {
    return this._settings().activeSystem === 'toggle' ? 'toggle' : 'hold';
  }

  _onPress() {
    const s = this._settings();

    // Toggle: a press while the map is open is the close.
    if (this.mode === 'toggle' && this.active && !this._releaseTimer) {
      this._scheduleRestore();
      return;
    }

    if (!s.privacyScene) {
      this.emit('log', 'No privacy scene selected.');
      return;
    }

    // Re-press during the release delay: we are still showing the privacy
    // scene, so cancel the pending restore and keep the stashed return scene.
    // In toggle mode this is the map being reopened straight after a close.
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
      // reconnect handler put the privacy scene up.
      if (this.mode === 'toggle' && s.liveScene) {
        this.returnScene = s.liveScene;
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

    this.returnScene = current || s.liveScene || null;
    if (!this.returnScene) {
      this.emit('log', 'Ignored: no scene to return to.');
      return;
    }

    this._pendingRestore = null;
    this.active = true;
    this._sent();
    this.obs.setScene(s.privacyScene);
    this._armMaxHold();
    this.emit('log', `Hidden -> "${s.privacyScene}"`);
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

    if (scene) {
      if (this.obs.connected) {
        this._sent();
        this.obs.setScene(scene);
      } else {
        this._pendingRestore = scene;
      }
      if (!quiet) this.emit('log', `Shown -> "${scene}"`);
    }
    this.emit('state');
  }

  _sent() {
    this._lastSentAt = Date.now();
  }

  _onSceneChanged(name) {
    if (!this.active || !name) return;
    const s = this._settings();
    if (name === s.privacyScene) return;
    // Our own switches echo back as events, sometimes late. Ignore anything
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
    this.emit('log', `Scene changed to "${name}" in OBS -- map treated as closed.`);
    this.emit('state');
  }

  _onReconnected() {
    const s = this._settings();

    if (this.active) {
      // Hold: the key is no longer down, so the restore was lost in the gap.
      if (this.mode === 'hold' && !this.hotkey.isDown) {
        this.emit('log', 'Reconnected while hidden -- restoring live scene.');
        this._restore(true);
        return;
      }
      // Still meant to be hidden (key held, or toggle map open). Make sure OBS
      // agrees, in case the hide itself was the request that got lost.
      if (s.privacyScene && this.obs.currentScene !== s.privacyScene) {
        this._sent();
        this.obs.setScene(s.privacyScene);
      }
      return;
    }

    const pending = this._pendingRestore;
    this._pendingRestore = null;
    // Only undo the privacy scene. If someone switched scenes in OBS meanwhile,
    // leave their choice alone.
    if (pending && this.obs.currentScene === s.privacyScene) {
      this.emit('log', 'Reconnected -- applying the restore that was missed.');
      this._sent();
      this.obs.setScene(pending);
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
    // way, without this the privacy scene stays up live indefinitely.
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

    if (!s.privacyScene) return;
    const current = this.obs.currentScene;

    // Stuck on the privacy scene while we think the map is closed: the stream
    // is visibly hidden, so the fix is to show it.
    if (current === s.privacyScene) {
      if (s.liveScene) {
        this.emit('log', 'Resync: privacy scene was stuck up -- showing live.');
        this._sent();
        this.obs.setScene(s.liveScene);
      }
      return;
    }

    this.returnScene = current || s.liveScene || null;
    if (!this.returnScene) return;
    this.active = true;
    this._pendingRestore = null;
    if (this.obs.connected) {
      this._sent();
      this.obs.setScene(s.privacyScene);
    }
    this._armMaxHold();
    this.emit('log', 'Resync: treating the map as open.');
    this.emit('state');
  }

  /**
   * Show the live scene now, skipping the release delay. Used when the armed
   * system changes or everything is disarmed, so the scene isn't stranded.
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

    if (scene && this.obs.connected) {
      await Promise.race([
        this.obs.setScene(scene),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    }
  }

  snapshot() {
    return {
      active: this.active,
      releasing: this._releaseTimer !== null,
      returnScene: this.returnScene,
      mode: this.mode,
    };
  }
}

module.exports = { Controller };
