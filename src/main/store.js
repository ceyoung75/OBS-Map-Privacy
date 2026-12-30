const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const profiles = require('./profiles');

const DEFAULTS = {
  address: '127.0.0.1:4455',
  password: '',
  liveScene: '',
  privacyScene: '',
  // 'scene' switches to privacyScene. 'filter' turns on filterName on every
  // source that has it -- needed when a second canvas (SE Live / Aitum
  // vertical) shows the game, since a scene switch only moves the main canvas.
  hideMethod: 'scene',
  filterName: '',
  requireLiveScene: true,
  releaseDelayMs: 100,
  // Game profiles, see profiles.js. The fields around this are always the
  // profile in use; profiles and sharedHide are filled in by capture().
  autoSwitch: true,
  notifySwitch: false,
  profileId: profiles.DEFAULT_ID,
  // Which system is armed: 'hold', 'toggle', or null for neither. Only one at a
  // time, so a key bound in both can never fight over the scene.
  activeSystem: 'hold',
  hold: {
    keycode: null,
    keyLabel: '',
    apps: [], // lowercase exe names; empty = fire from any app
    maxHoldMs: 30000,
  },
  toggle: {
    keycode: null,
    keyLabel: '',
    apps: [],
    escCloses: true,
    maxHoldMs: 120000,
    resyncKeycode: null, // flips the hide state without the game seeing the map key
    resyncLabel: '',
  },
};

const SYSTEMS = ['hold', 'toggle'];

// v1 kept one key at the top level. Fold it into the hold system so an existing
// install keeps its G binding and armed state after the upgrade.
function migrate(raw) {
  const out = { ...raw };
  if (!out.hold && ('keycode' in out || 'maxHoldMs' in out || 'armed' in out)) {
    out.hold = {
      keycode: out.keycode ?? null,
      keyLabel: out.keyLabel || '',
      maxHoldMs: out.maxHoldMs ?? DEFAULTS.hold.maxHoldMs,
    };
    out.activeSystem = out.armed === false ? null : 'hold';
  }
  delete out.keycode;
  delete out.keyLabel;
  delete out.maxHoldMs;
  delete out.armed;
  return out;
}

function merge(base, partial) {
  const out = { ...base, ...partial };
  for (const sys of SYSTEMS) {
    if (partial && partial[sys]) out[sys] = { ...base[sys], ...partial[sys] };
  }
  if (!['hold', 'toggle'].includes(out.activeSystem)) out.activeSystem = null;
  if (out.hideMethod !== 'filter') out.hideMethod = 'scene';
  return profiles.capture(out);
}

let filePath = null;
let settings = { ...DEFAULTS };

function file() {
  if (!filePath) filePath = path.join(app.getPath('userData'), 'settings.json');
  return filePath;
}

// The password is the only secret here. On Windows safeStorage is DPAPI-backed and
// scoped to the user account, so the on-disk blob is useless if the file is copied
// to another machine. If encryption is unavailable we fall back to plaintext rather
// than silently losing the password, and flag it so the UI can say so.
let encryptionAvailable = false;

function load() {
  encryptionAvailable = safeStorage.isEncryptionAvailable();

  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    // No settings yet, or the file is corrupt. Defaults it is.
  }

  const { passwordEnc, password, ...rest } = migrate(raw);
  settings = merge(DEFAULTS, rest);

  if (passwordEnc && encryptionAvailable) {
    try {
      settings.password = safeStorage.decryptString(Buffer.from(passwordEnc, 'base64'));
    } catch {
      settings.password = '';
    }
  } else if (typeof password === 'string') {
    settings.password = password;
  }

  // Write straight back so the config file exists on first run -- makes it
  // findable when this is deployed to the streaming PC.
  save();
  return settings;
}

function save() {
  const { password, ...rest } = settings;
  const out = { ...rest };

  if (password && encryptionAvailable) {
    out.passwordEnc = safeStorage.encryptString(password).toString('base64');
  } else if (password) {
    out.password = password;
  }

  try {
    fs.writeFileSync(file(), JSON.stringify(out, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to write settings:', err);
  }
}

function get() {
  return settings;
}

/** Shallow merge, except hold/toggle, which merge one level down. */
function patch(partial) {
  settings = merge(settings, partial);
  save();
  return settings;
}

/** Run a profiles.js function over the settings and save the result. */
function updateProfiles(fn) {
  settings = merge(settings, fn(settings));
  save();
  return settings;
}

module.exports = {
  DEFAULTS,
  migrate,
  merge,
  load,
  save,
  get,
  patch,
  updateProfiles,
  isEncryptionAvailable: () => encryptionAvailable,
};
