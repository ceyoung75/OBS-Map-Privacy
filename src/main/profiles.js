/**
 * Game profiles. Pure functions over the settings object, no Electron, so the
 * whole thing is testable from node.
 *
 * The top level of settings (activeSystem, hold, toggle, hideMethod, ...) is
 * always the profile in use, so the controller and the UI never need to know
 * profiles exist. Every save copies the top level back into the current
 * profile, and selecting another profile copies that one up.
 *
 * The first profile is always Default: what the app was before profiles, used
 * for anything without a profile of its own.
 *
 * Hide settings (scenes, method, filter) are shared by every profile unless a
 * profile sets ownHide. Otherwise renaming one OBS scene would mean fixing it
 * in every game.
 */

const DEFAULT_ID = 'default';
const GAME_FIELDS = ['activeSystem', 'releaseDelayMs', 'hold', 'toggle'];
const HIDE_FIELDS = ['hideMethod', 'filterName', 'liveScene', 'privacyScene', 'requireLiveScene'];
const NEW_NAME = 'New game';

const pick = (from, fields) => {
  const out = {};
  for (const f of fields) {
    if (from[f] === undefined) continue;
    const v = from[f];
    out[f] = v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : v;
  }
  return out;
};

const isDefault = (p) => p.id === DEFAULT_ID;

function current(s) {
  return s.profiles.find((p) => p.id === s.profileId) || s.profiles[0];
}

/** Repair the profile list, then copy the top level into the current profile. */
function capture(s) {
  const seen = new Set();
  let list = (Array.isArray(s.profiles) ? s.profiles : [])
    .filter((p) => p && typeof p.id === 'string' && !seen.has(p.id) && seen.add(p.id))
    .map((p) => ({
      ...p,
      name: String(p.name || NEW_NAME),
      apps: Array.isArray(p.apps) ? p.apps : [],
      ownHide: !isDefault(p) && Boolean(p.ownHide),
    }));
  const def = list.find(isDefault) || { id: DEFAULT_ID, ...pick(s, GAME_FIELDS) };
  list = [{ ...def, name: 'Default', apps: [], ownHide: false }, ...list.filter((p) => !isDefault(p))];

  const id = list.some((p) => p.id === s.profileId) ? s.profileId : DEFAULT_ID;
  const own = list.find((p) => p.id === id).ownHide;
  const hide = pick(s, HIDE_FIELDS);
  return {
    ...s,
    profileId: id,
    sharedHide: own ? s.sharedHide || hide : hide,
    profiles: list.map((p) =>
      p.id === id ? { ...p, ...pick(s, GAME_FIELDS), ...(own ? { hide } : {}) } : p,
    ),
  };
}

/** Make a profile the one in use. Unknown ids leave things as they are. */
function select(s, id) {
  const base = capture(s);
  const p = base.profiles.find((x) => x.id === id);
  if (!p || id === base.profileId) return base;
  return capture({
    ...base,
    profileId: id,
    ...pick(p, GAME_FIELDS),
    ...pick((p.ownHide && p.hide) || base.sharedHide, HIDE_FIELDS),
  });
}

/** New profile, starting as a copy of the one in use, and selected. */
function add(s, id, name = NEW_NAME) {
  const base = capture(s);
  const from = current(base);
  const p = {
    id,
    name,
    apps: [],
    ownHide: from.ownHide,
    ...pick(from, GAME_FIELDS),
    ...(from.ownHide ? { hide: { ...from.hide } } : {}),
  };
  return select({ ...base, profiles: [...base.profiles, p] }, id);
}

function remove(s, id) {
  if (id === DEFAULT_ID) return capture(s);
  const base = id === s.profileId ? select(s, DEFAULT_ID) : capture(s);
  return { ...base, profiles: base.profiles.filter((p) => p.id !== id) };
}

/**
 * Change a game profile's name, apps or ownHide. An exe belongs to one profile
 * only, so claiming one takes it from whichever profile had it.
 */
function edit(s, id, changes) {
  const base = capture(s);
  const target = base.profiles.find((p) => p.id === id);
  if (!target || isDefault(target)) return base;

  const next = { ...target };
  if ('name' in changes) next.name = String(changes.name).trim() || target.name;
  if ('apps' in changes) next.apps = changes.apps;
  if ('ownHide' in changes) {
    next.ownHide = Boolean(changes.ownHide);
    if (next.ownHide && !next.hide) next.hide = { ...base.sharedHide };
  }

  const out = {
    ...base,
    profiles: base.profiles.map((p) => {
      if (p.id === id) return next;
      return 'apps' in changes ? { ...p, apps: p.apps.filter((a) => !next.apps.includes(a)) } : p;
    }),
  };
  if (id === base.profileId && next.ownHide !== target.ownHide) {
    Object.assign(out, pick(next.ownHide ? next.hide : base.sharedHide, HIDE_FIELDS));
  }
  return capture(out);
}

const armedSystem = (p) => (p.activeSystem ? p[p.activeSystem] : null);

/**
 * The profile that names this exe, or null. Null means "stay put": alt-tabbing
 * to Discord must not disturb the game's profile.
 */
function forApp(s, exe) {
  if (!exe) return null;
  const game = s.profiles.find((p) => !isDefault(p) && p.apps.includes(exe));
  if (game) return game;
  const sys = armedSystem(s.profiles[0]);
  return sys && (sys.apps || []).includes(exe) ? s.profiles[0] : null;
}

/**
 * Default with an empty app list means "any app", but that can't count as a
 * match on focus or every alt-tab would switch to it. It takes over only when
 * its own key is pressed somewhere no profile covers.
 */
function defaultWantsKey(s, exe, keycode) {
  if (!exe || forApp(s, exe)) return false;
  const sys = armedSystem(s.profiles[0]);
  return Boolean(sys && !(sys.apps || []).length && sys.keycode != null && sys.keycode === keycode);
}

/** Exe names the armed key may fire in. Empty means any. */
function allowedApps(s) {
  const p = current(s);
  if (!isDefault(p)) return p.apps;
  const sys = armedSystem(s);
  return (sys && sys.apps) || [];
}

/** "rustclient.exe" -> "Rustclient". Only a starting point; it is editable. */
function nameFromExe(exe) {
  const base = String(exe).replace(/\.exe$/i, '').replace(/[-_]+/g, ' ').trim();
  return base ? base[0].toUpperCase() + base.slice(1) : NEW_NAME;
}

module.exports = {
  DEFAULT_ID,
  NEW_NAME,
  HIDE_FIELDS,
  isDefault,
  current,
  capture,
  select,
  add,
  remove,
  edit,
  armedSystem,
  forApp,
  defaultWantsKey,
  allowedApps,
  nameFromExe,
};
