const EventEmitter = require('events');

const mod = require('obs-websocket-js');
const OBSWebSocket = mod.OBSWebSocket || mod.default || mod;

const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 15000;

// obs-websocket 5 close codes worth naming. A bare number here is almost
// impossible to act on, and these three cover most real misconfigurations.
const CLOSE_CODES = {
  1001: 'OBS is shutting down',
  1006: 'connection dropped (network or OBS not reachable)',
  4009: 'authentication failed — wrong password',
  4010: 'unsupported RPC version',
  4011: 'session invalidated by OBS (another client may be using this session)',
};

function describeError(err) {
  if (!err) return null;
  const code = err.code;
  const named = CLOSE_CODES[code];
  if (named) return `${named} (code ${code})`;
  const msg = err.message || String(err);
  return code ? `${msg} (code ${code})` : msg;
}

/**
 * Thin wrapper over obs-websocket v5 that keeps a cached copy of the current
 * program scene.
 *
 * The cache matters: the hotkey path has to decide and fire on keydown without
 * awaiting a round trip to OBS, both because the leading edge is the frame-leak
 * risk and because an await there races the keyup.
 */
class ObsClient extends EventEmitter {
  constructor() {
    super();
    this.obs = new OBSWebSocket();
    this.connected = false;
    this.scenes = [];
    this.currentScene = null;
    this.lastError = null;

    this._target = null;
    this._retryMs = RECONNECT_MIN_MS;
    this._retryTimer = null;
    this._wantConnection = false;
    this._connecting = false;
    this._deliberateClose = false;

    this.obs.on('Identified', () => this._onIdentified());
    this.obs.on('ConnectionClosed', (err) => this._onClosed(err));
    this.obs.on('ConnectionError', (err) => this._onClosed(err));

    this.obs.on('CurrentProgramSceneChanged', ({ sceneName }) => {
      this.currentScene = sceneName;
      this.emit('scene', sceneName);
    });

    this.obs.on('SceneListChanged', ({ scenes }) => {
      this.scenes = (scenes || []).map((s) => s.sceneName);
      this.emit('scenes', this.scenes);
    });

    // A scene collection swap replaces every scene name at once, so re-read
    // rather than trusting the incremental events.
    this.obs.on('CurrentSceneCollectionChanged', () => this._refresh());
  }

  configure(address, password) {
    this._target = { address, password };
  }

  connect() {
    this._wantConnection = true;
    this._retryMs = RECONNECT_MIN_MS;
    this._clearRetry();
    return this._reconnectNow();
  }

  async disconnect() {
    this._wantConnection = false;
    this._clearRetry();
    this._deliberateClose = true;
    try {
      await this.obs.disconnect();
    } catch {
      // Already closed.
    }
    this._deliberateClose = false;
  }

  /**
   * Tear down any live socket before opening a new one. Calling connect() on an
   * already-connected obs-websocket instance makes it close and reopen, which
   * shows up in the OBS log as a connect/disconnect flap.
   */
  async _reconnectNow() {
    if (this.connected || this._connecting) {
      this._deliberateClose = true;
      try {
        await this.obs.disconnect();
      } catch {
        // Nothing to close.
      }
      this._deliberateClose = false;
      this.connected = false;
    }
    return this._attempt();
  }

  async _attempt() {
    if (!this._target || !this._wantConnection) return;
    // Without these guards a stale retry timer can fire against a healthy
    // socket and knock it over.
    if (this._connecting || this.connected) return;

    const { address, password } = this._target;
    const url = /^wss?:\/\//i.test(address) ? address : `ws://${address}`;

    this._connecting = true;
    this.emit('status', { state: 'connecting' });

    try {
      await this.obs.connect(url, password || undefined);
    } catch (err) {
      // ConnectionError also fires and schedules the retry, so just record it.
      this.lastError = describeError(err);
      this.emit('status', { state: 'error', message: this.lastError });
    } finally {
      this._connecting = false;
    }
  }

  async _onIdentified() {
    this.connected = true;
    this.lastError = null;
    this._retryMs = RECONNECT_MIN_MS;
    // A retry queued by an earlier failed attempt is now stale. Leaving it armed
    // is what caused the reconnect loop.
    this._clearRetry();
    await this._refresh();
    this.emit('status', { state: 'connected' });
    this.emit('connected');
  }

  _onClosed(err) {
    if (this._deliberateClose) return;

    const wasConnected = this.connected;
    this.connected = false;

    if (err) this.lastError = describeError(err);
    if (wasConnected) {
      this.emit('disconnected');
      this.emit('log', `OBS closed the connection: ${this.lastError || 'no reason given'}`);
    }

    if (this._wantConnection) this._scheduleRetry();
    this.emit('status', {
      state: this._wantConnection ? 'reconnecting' : 'idle',
      message: this.lastError,
    });
  }

  _scheduleRetry() {
    if (this._retryTimer) return;
    const delay = this._retryMs;
    this._retryMs = Math.min(this._retryMs * 2, RECONNECT_MAX_MS);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      this._attempt();
    }, delay);
  }

  _clearRetry() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
  }

  async _refresh() {
    try {
      const res = await this.obs.call('GetSceneList');
      this.scenes = (res.scenes || []).map((s) => s.sceneName);
      this.currentScene = res.currentProgramSceneName || null;
      this.emit('scenes', this.scenes);
      // Flagged so the controller can tell a re-read from a real scene change.
      this.emit('scene', this.currentScene, { refresh: true });
    } catch (err) {
      this.lastError = err && err.message ? err.message : String(err);
    }
  }

  /** Fire-and-forget on purpose: the keydown path must not await. */
  setScene(sceneName) {
    if (!this.connected || !sceneName) return Promise.resolve(false);
    // Update the cache now rather than waiting for CurrentProgramSceneChanged to
    // come back. Otherwise a press in that round-trip window sees the old scene,
    // the scene guard ignores it, and toggle mode loses track of the map.
    this.currentScene = sceneName;
    return this.obs
      .call('SetCurrentProgramScene', { sceneName })
      .then(() => true)
      .catch((err) => {
        this.emit('log', `Scene switch failed: ${err.message}`);
        return false;
      });
  }
}

module.exports = { ObsClient };
