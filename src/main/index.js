const { app, BrowserWindow, ipcMain, Notification } = require('electron');
const path = require('path');
const fs = require('fs');

const store = require('./store');
const { ObsClient } = require('./obs');
const { HotkeyListener, labelFor } = require('./hotkey');
const { Controller } = require('./controller');
const foreground = require('./foreground');
const startup = require('./startup');
const profiles = require('./profiles');

const SYSTEM_NAMES = { hold: 'Hold', toggle: 'Toggle' };
const FOCUS_POLL_MS = 500;
const OWN_EXE = path.basename(process.execPath).toLowerCase();

let win = null;
let obs = null;
let hotkey = null;
let controller = null;
let quitting = false;
let captureTarget = null; // 'hold' | 'toggle' | 'toggleResync' while a rebind is waiting
let logFile = null;
let detectTimer = null;
let detecting = null; // { system: 'hold' | 'toggle' | 'profile', until }
let focusTimer = null;
let lastNotifiedId = null;
let lastIgnoredExe = null;

let status = { state: 'idle', message: null };
let startupState = { available: false, reason: null, enabled: false, pointsHere: false, temporary: false };
const logLines = [];

function log(line) {
  const stamp = new Date().toLocaleTimeString();
  logLines.unshift(`[${stamp}] ${line}`);
  if (logLines.length > 100) logLines.pop();
  // Kept on disk so a desync reported after a session can be traced afterwards.
  try {
    if (!logFile) {
      logFile = path.join(app.getPath('userData'), 'activity.log');
      // Roll over at ~1 MB.
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) {
        fs.renameSync(logFile, logFile + '.old');
      }
    }
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // Logging must never break the hotkey path.
  }
  push();
}

function snapshot() {
  const s = store.get();
  return {
    settings: {
      address: s.address,
      password: s.password,
      liveScene: s.liveScene,
      privacyScene: s.privacyScene,
      hideMethod: s.hideMethod,
      filterName: s.filterName,
      requireLiveScene: s.requireLiveScene,
      releaseDelayMs: s.releaseDelayMs,
      activeSystem: s.activeSystem,
      hold: s.hold,
      toggle: s.toggle,
      autoSwitch: s.autoSwitch,
      notifySwitch: s.notifySwitch,
    },
    profileId: s.profileId,
    profiles: s.profiles.map((p) => {
      const sys = profiles.armedSystem(p);
      return {
        id: p.id,
        name: p.name,
        apps: p.apps,
        ownHide: p.ownHide,
        isDefault: profiles.isDefault(p),
        armed: sys ? `${SYSTEM_NAMES[p.activeSystem]} ${sys.keyLabel || '(no key)'}` : 'Off',
      };
    }),
    status,
    scenes: obs ? obs.scenes : [],
    currentScene: obs ? obs.currentScene : null,
    filterNames: obs ? obs.filterNames : [],
    filterEnabled: obs ? obs.filterEnabled : null,
    capturing: hotkey && hotkey.capturing ? captureTarget : null,
    detecting: detecting ? { system: detecting.system, secondsLeft: Math.max(0, Math.ceil((detecting.until - Date.now()) / 1000)) } : null,
    foreground: { available: foreground.available(), error: foreground.loadError() },
    encrypted: store.isEncryptionAvailable(),
    hold: controller ? controller.snapshot() : { active: false, releasing: false },
    startup: startupState,
    log: logLines,
  };
}

function push() {
  if (win && !win.isDestroyed()) win.webContents.send('state', snapshot());
}

function createWindow() {
  win = new BrowserWindow({
    width: 700,
    height: 860,
    show: false,
    autoHideMenuBar: true,
    title: 'OBS Map Privacy',
    backgroundColor: '#14161a',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    // Launched by the Windows startup entry: sit in the taskbar, don't grab focus.
    if (process.argv.includes(startup.MINIMIZED_ARG)) win.minimize();
    else win.show();
    push();
  });
}

function wire() {
  obs = new ObsClient();
  hotkey = new HotkeyListener();
  controller = new Controller(obs, hotkey, store);

  obs.on('status', (s) => {
    status = s;
    push();
  });
  obs.on('scenes', push);
  obs.on('scene', push);
  obs.on('filters', push);
  obs.on('filter', push);
  obs.on('log', log);
  obs.on('connected', () => log('Connected to OBS.'));

  controller.on('log', log);
  controller.on('state', push);

  hotkey.on('captured', ({ keycode, label }) => {
    const target = captureTarget || 'hold';
    captureTarget = null;
    if (target === 'toggleResync') {
      store.patch({ toggle: { resyncKeycode: keycode, resyncLabel: label } });
      log(`Toggle resync bound to ${label}.`);
    } else {
      store.patch({ [target]: { keycode, keyLabel: label } });
      log(`${SYSTEM_NAMES[target]} bound to ${label}.`);
    }
    applyArmed();
    push();
  });

  hotkey.on('capture-cancelled', () => {
    captureTarget = null;
    log('Rebind cancelled.');
    push();
  });

  hotkey.setFilter(appFilter);
  hotkey.setBeforeKey(followKey);
  focusTimer = setInterval(followFocus, FOCUS_POLL_MS);
  applyArmed();
  hotkey.start();

  const s = store.get();

  obs.watchFilter(s.filterName);
  obs.configure(s.address, s.password);
  obs.connect();
}

/** Point the listener at the armed system's key, or disarm it. */
function applyArmed() {
  const s = store.get();
  const sys = s.activeSystem ? s[s.activeSystem] : null;
  hotkey.setKey(sys ? sys.keycode : null);
  hotkey.setResyncKey(s.activeSystem === 'toggle' ? s.toggle.resyncKeycode : null);
  hotkey.setArmed(Boolean(sys));
}

/**
 * Keydown filter: only fire while one of the profile's apps is focused.
 * Empty list means any app (the v1 behaviour). If the foreground process can't
 * be read, fire anyway: a stray scene swap is better than a leaked map.
 */
function appFilter() {
  const s = store.get();
  const apps = profiles.allowedApps(s);
  if (!apps.length) return true;

  const exe = foreground.foregroundExe();
  if (!exe) return true;
  if (apps.includes(exe)) {
    lastIgnoredExe = null;
    return true;
  }
  // One line per app switch, not one per keypress.
  if (exe !== lastIgnoredExe) {
    lastIgnoredExe = exe;
    log(`Ignored key in ${exe} (not in the ${profileLabel(s)} app list).`);
  }
  return false;
}

/** "Rust", or for Default the armed system's name, as it was before profiles. */
function profileLabel(s) {
  const p = profiles.current(s);
  return profiles.isDefault(p) ? SYSTEM_NAMES[s.activeSystem] || 'Default' : p.name;
}

/** Bring everything in line after the profile in use changed. */
function applyProfile() {
  const s = store.get();
  lastIgnoredExe = null;
  obs.watchFilter(s.filterName);
  applyArmed();
}

function switchProfile(id, auto) {
  if (id === store.get().profileId) return;
  // Undo any hide under the old profile's settings before they go.
  controller.cancel();
  const s = store.updateProfiles((cur) => profiles.select(cur, id));
  applyProfile();

  const p = profiles.current(s);
  const sys = profiles.armedSystem(p);
  const armed = sys ? `${SYSTEM_NAMES[p.activeSystem]} ${sys.keyLabel || 'has no key'}` : 'nothing armed';
  log(`Profile: ${p.name} (${armed}).`);
  if (auto && s.notifySwitch && !profiles.isDefault(p) && p.id !== lastNotifiedId && Notification.isSupported()) {
    new Notification({ title: `Map Privacy: ${p.name}`, body: armed, silent: true }).show();
  }
  if (auto && !profiles.isDefault(p)) lastNotifiedId = p.id;
  push();
}

/** A rebind or Detect in progress belongs to the profile on screen. */
function canFollow() {
  return store.get().autoSwitch && !detecting && !hotkey.capturing;
}

/**
 * Follow the focused game. Waits while the stream is hidden: alt-tabbing with
 * the map open must not put the map on stream.
 */
function followFocus() {
  if (!canFollow() || controller.busy) return;
  const match = profiles.forApp(store.get(), foreground.foregroundExe());
  if (match) switchProfile(match.id, true);
}

/** Same, on the keydown itself, for a press that beats the poll. */
function followKey(keycode) {
  if (!canFollow()) return;
  const s = store.get();
  const exe = foreground.foregroundExe();
  // Typing in this window must not move the profile being edited.
  if (exe === OWN_EXE) return;

  const match = profiles.forApp(s, exe);
  if (match) {
    if (match.id === s.profileId) return;
    // Still hidden from the last game. Hand over only if this press is the new
    // game's own map key, which hides again straight away.
    const sys = profiles.armedSystem(match);
    if (controller.busy && !(sys && sys.keycode === keycode)) return;
    switchProfile(match.id, true);
  } else if (!controller.busy && profiles.defaultWantsKey(s, exe, keycode)) {
    switchProfile(profiles.DEFAULT_ID, true);
  }
}

function setActiveSystem(system) {
  const next = system === 'hold' || system === 'toggle' ? system : null;
  // Restore first: switching systems mid-hide would otherwise strand the scene.
  controller.cancel();
  store.patch({ activeSystem: next });
  applyArmed();
  const p = profiles.current(store.get());
  const prefix = profiles.isDefault(p) ? '' : `${p.name}: `;
  log(prefix + (next ? `${SYSTEM_NAMES[next]} armed.` : 'Disarmed.'));
  push();
}

function stopDetect() {
  if (detectTimer) clearInterval(detectTimer);
  detectTimer = null;
  detecting = null;
}

// Gives the user a few seconds to click into the game, then records whatever
// owns the foreground window. Saves typing exe names.
function startDetect(system) {
  stopDetect();
  detecting = { system, until: Date.now() + 5000 };
  log(`Switch to the game -- reading the focused app in 5 seconds.`);
  detectTimer = setInterval(() => {
    if (Date.now() < detecting.until) {
      push();
      return;
    }
    const exe = foreground.foregroundExe();
    const target = detecting.system;
    stopDetect();
    if (!exe) {
      log('Could not read the focused app.');
    } else if (exe === OWN_EXE) {
      log('This window was still focused -- click into the game and try again.');
    } else if (target === 'profile') {
      const p = profiles.current(store.get());
      const changes = { apps: foreground.normaliseApps([...p.apps, exe]) };
      if (p.name === profiles.NEW_NAME) changes.name = profiles.nameFromExe(exe);
      editProfile(p.id, changes);
      log(`Added ${exe} to ${profiles.current(store.get()).name}.`);
    } else {
      const apps = foreground.normaliseApps([...(store.get()[target].apps || []), exe]);
      store.patch({ [target]: { apps } });
      log(`Added ${exe} to ${SYSTEM_NAMES[target]}.`);
    }
    push();
  }, 250);
}

function editProfile(id, changes) {
  const before = store.get();
  const clean = {};
  if ('name' in changes) clean.name = changes.name;
  if ('apps' in changes) {
    clean.apps = foreground.normaliseApps(changes.apps);
    for (const p of before.profiles) {
      const taken = p.id === id ? [] : p.apps.filter((a) => clean.apps.includes(a));
      if (taken.length) log(`Moved ${taken.join(', ')} here from ${p.name}.`);
    }
  }
  if ('ownHide' in changes) {
    clean.ownHide = changes.ownHide;
    // This can change the scenes or filter in use, so undo any hide first.
    controller.cancel();
  }
  store.updateProfiles((s) => profiles.edit(s, id, clean));
  obs.watchFilter(store.get().filterName);
}

function registerIpc() {
  ipcMain.handle('profile:select', (_e, id) => {
    stopDetect();
    switchProfile(id, false);
    return snapshot();
  });

  ipcMain.handle('profile:add', () => {
    stopDetect();
    controller.cancel();
    store.updateProfiles((s) => profiles.add(s, `game-${Date.now().toString(36)}`));
    applyProfile();
    log('New game profile. Click Detect, then click into the game.');
    return snapshot();
  });

  ipcMain.handle('profile:remove', (_e, id) => {
    const p = store.get().profiles.find((x) => x.id === id);
    if (!p || profiles.isDefault(p)) return snapshot();
    stopDetect();
    if (id === store.get().profileId) controller.cancel();
    store.updateProfiles((s) => profiles.remove(s, id));
    applyProfile();
    log(`Removed profile ${p.name}.`);
    return snapshot();
  });

  ipcMain.handle('profile:edit', (_e, id, changes) => {
    editProfile(id, changes || {});
    push();
    return snapshot();
  });

  ipcMain.handle('state:get', () => snapshot());

  // Deliberately does not reconnect. Every keystroke in the address or password
  // field lands here, and reconnecting on each one tears down a live socket
  // mid-type. The renderer asks for a reconnect explicitly once the field is
  // committed.
  ipcMain.handle('settings:patch', (_e, partial) => {
    const clean = { ...partial };
    // Arming goes through system:arm so the restore + listener update happen.
    delete clean.activeSystem;
    // Profiles have their own calls.
    for (const k of ['profiles', 'profileId', 'sharedHide']) delete clean[k];
    for (const sys of ['hold', 'toggle']) {
      if (clean[sys] && 'apps' in clean[sys]) {
        clean[sys] = { ...clean[sys], apps: foreground.normaliseApps(clean[sys].apps) };
      }
    }
    const before = store.get();
    // Changing how or what we hide mid-hide would leave the old target stuck
    // hidden. Undo it under the old settings first.
    const retarget =
      ('hideMethod' in clean && clean.hideMethod !== before.hideMethod) ||
      ('filterName' in clean && clean.filterName !== before.filterName) ||
      ('privacyScene' in clean && clean.privacyScene !== before.privacyScene);
    if (retarget) controller.cancel();
    const after = store.patch(clean);
    obs.watchFilter(after.filterName);
    if ('hideMethod' in clean && clean.hideMethod !== before.hideMethod) {
      log(after.hideMethod === 'filter' ? 'Hide method: toggle filter.' : 'Hide method: switch scene.');
    }
    obs.configure(after.address, after.password);
    push();
    return snapshot();
  });

  ipcMain.handle('obs:reconnect', () => {
    const s = store.get();
    obs.configure(s.address, s.password);
    obs.connect();
    return snapshot();
  });

  ipcMain.handle('system:arm', (_e, system) => {
    setActiveSystem(system);
    return snapshot();
  });

  ipcMain.handle('system:resync', () => {
    controller.resync();
    return snapshot();
  });

  ipcMain.handle('system:detect', (_e, system) => {
    if (!['hold', 'toggle', 'profile'].includes(system)) return snapshot();
    if (detecting && detecting.system === system) stopDetect();
    else startDetect(system);
    push();
    return snapshot();
  });

  ipcMain.handle('startup:set', async (_e, on) => {
    await refreshStartup();
    if (!startupState.available) return snapshot();
    const ok = await startup.setEnabled(Boolean(on));
    if (!ok) log('Could not change the Windows startup setting.');
    else log(on ? 'Will start with Windows.' : 'Will not start with Windows.');
    await refreshStartup();
    push();
    return snapshot();
  });

  ipcMain.handle('hotkey:capture', (_e, system) => {
    captureTarget = ['toggle', 'toggleResync'].includes(system) ? system : 'hold';
    hotkey.beginCapture();
    log(`Press a key to bind ${captureTarget === 'toggleResync' ? 'Toggle resync' : SYSTEM_NAMES[captureTarget]} (Esc to cancel).`);
    push();
    return snapshot();
  });

  ipcMain.handle('hotkey:capture-cancel', () => {
    hotkey.cancelCapture();
    captureTarget = null;
    push();
    return snapshot();
  });
}

async function refreshStartup() {
  try {
    startupState = { ...(await startup.status()), temporary: app.isPackaged && startup.isTemporaryLocation() };
  } catch {
    // Leave the last known state; the checkbox just won't change.
  }
}

// Two instances would both hook the keyboard and fight over the scene.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    // Windows shows notifications only for an app with a matching id.
    app.setAppUserModelId('com.perilousoutlaw.obsmapprivacy');
    store.load();
    registerIpc();
    wire();
    createWindow();

    const s = store.get();
    const sys = s.activeSystem ? s[s.activeSystem] : null;
    if (!foreground.available()) log(`App filter unavailable: ${foreground.loadError()}. Keys fire from any app.`);
    const profile = profiles.current(s);
    if (!profiles.isDefault(profile)) log(`Profile: ${profile.name}.`);
    if (!sys) log('Ready. Nothing armed.');
    else if (sys.keycode == null) log(`${SYSTEM_NAMES[s.activeSystem]} is armed but has no key. Click Rebind.`);
    else log(`Ready. ${SYSTEM_NAMES[s.activeSystem]} armed on ${labelFor(sys.keycode)}.`);

    if (app.isPackaged && startup.isTemporaryLocation()) {
      log('Running from a temporary folder (inside a zip?). Windows may delete it. Use the installer or move the exe to its own folder.');
    }
    startup
      .repair()
      .then((fixed) => fixed && log('Startup entry pointed at an old copy. Updated it to this one.'))
      .catch(() => {})
      .finally(() => refreshStartup().then(push));
  });

  // Never leave the privacy scene up on the way out.
  app.on('before-quit', (e) => {
    if (quitting || !controller) return;
    e.preventDefault();
    quitting = true;

    controller
      .restoreForShutdown()
      .catch(() => {})
      .finally(() => {
        stopDetect();
        clearInterval(focusTimer);
        hotkey.stop();
        obs.disconnect().finally(() => app.exit(0));
      });
  });

  app.on('window-all-closed', () => app.quit());
}
