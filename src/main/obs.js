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

    // Filter hide method. The filter is picked by name, and every source that
    // has a filter of that name is switched together. One shared game capture
    // on both canvases needs one filter; separate captures per canvas (native
    // horizontal + SE Live / Aitum vertical) each get a filter of that name.
    this.filterName = '';
    // filter name -> [{ source, enabled }], across every input and scene.
    this.filterIndex = new Map();
    this._scanTimer = null;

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

    this.obs.on('SourceFilterEnableStateChanged', ({ sourceName, filterName, filterEnabled }) => {
      const list = this.filterIndex.get(filterName);
      const entry = list && list.find((t) => t.source === sourceName);
      if (!entry) return;
      entry.enabled = Boolean(filterEnabled);
      if (filterName === this.filterName) this.emit('filter', this.filterEnabled);
    });

    // Sources and filters coming and going change which sources the filter
    // name covers. Rescan, debounced: a collection load fires dozens of these.
    const rescan = () => this._queueScan();
    for (const ev of [
      'InputCreated',
      'InputRemoved',
      'InputNameChanged',
      'SceneCreated',
      'SceneRemoved',
      'SceneNameChanged',
      'SourceFilterCreated',
      'SourceFilterRemoved',
      'SourceFilterNameChanged',
    ]) {
      this.obs.on(ev, rescan);
    }
  }

  /** Sources carrying the chosen filter. */
  get filterTargets() {
    return this.filterIndex.get(this.filterName) || [];
  }

  /** True if any target has the filter on, null if no source has it. */
  get filterEnabled() {
    const targets = this.filterTargets;
    if (!targets.length) return null;
    return targets.some((t) => t.enabled);
  }

  /** Every filter name in the collection, with how many sources carry it. */
  get filterNames() {
    return [...this.filterIndex.entries()]
      .map(([name, list]) => ({ name, sources: list.map((t) => t.source) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  watchFilter(filterName) {
    if ((filterName || '') === this.filterName) return;
    this.filterName = filterName || '';
    this.emit('filters', this.filterNames);
    this.emit('filter', this.filterEnabled, { refresh: true });
  }

  _queueScan() {
    if (this._scanTimer) clearTimeout(this._scanTimer);
    this._scanTimer = setTimeout(() => {
      this._scanTimer = null;
      this._scanFilters();
    }, 300);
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
    await this._scanFilters();
  }

  /**
   * Build the filter index: every input and scene, and the filters on each.
   * Inputs that only live on a plugin canvas (SE Live, Aitum Vertical) are still
   * ordinary OBS inputs, so GetInputList sees them.
   */
  async _scanFilters() {
    if (!this.connected) return;
    try {
      const [inputs, scenes] = await Promise.all([
        this.obs.call('GetInputList'),
        this.obs.call('GetSceneList'),
      ]);
      const sources = [
        ...new Set([
          ...(inputs.inputs || []).map((i) => i.inputName),
          ...(scenes.scenes || []).map((s) => s.sceneName),
        ]),
      ];
      const results = sources.length
        ? await this.obs.callBatch(
            sources.map((sourceName) => ({
              requestType: 'GetSourceFilterList',
              requestData: { sourceName },
            })),
          )
        : [];

      const index = new Map();
      results.forEach((res, i) => {
        if (!res || !res.requestStatus || !res.requestStatus.result) return;
        for (const f of (res.responseData && res.responseData.filters) || []) {
          if (!index.has(f.filterName)) index.set(f.filterName, []);
          index.get(f.filterName).push({ source: sources[i], enabled: Boolean(f.filterEnabled) });
        }
      });
      this.filterIndex = index;
    } catch (err) {
      this.emit('log', `Could not read filters: ${err && err.message ? err.message : err}`);
    }
    this.emit('filters', this.filterNames);
    this.emit('filter', this.filterEnabled, { refresh: true });
  }

  /**
   * Fire-and-forget like setScene: the keydown path must not await. Every
   * source carrying the filter goes in one batch, so OBS applies them together.
   */
  setFilter(enabled) {
    const targets = this.filterTargets;
    if (!this.connected || !targets.length) return Promise.resolve(false);
    const on = Boolean(enabled);
    // Cache now so a press inside the round trip sees the new state.
    for (const t of targets) t.enabled = on;
    return this.obs
      .callBatch(
        targets.map((t) => ({
          requestType: 'SetSourceFilterEnabled',
          requestData: { sourceName: t.source, filterName: this.filterName, filterEnabled: on },
        })),
      )
      .then((results) => {
        const failed = (results || []).filter((r) => !r.requestStatus || !r.requestStatus.result);
        if (failed.length) {
          this.emit('log', `Filter switch failed on ${failed.length} source(s): ${failed[0].requestStatus && failed[0].requestStatus.comment}`);
        }
        return failed.length === 0;
      })
      .catch((err) => {
        this.emit('log', `Filter switch failed: ${err.message}`);
        return false;
      });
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
