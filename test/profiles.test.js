const profiles = require('../src/main/profiles.js');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  ok  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}` + (extra ? ` -> ${extra}` : ''));
  }
}

const G = 34;
const M = 50;
const base = () =>
  profiles.capture({
    liveScene: 'Live',
    privacyScene: 'Hide',
    hideMethod: 'scene',
    filterName: '',
    requireLiveScene: true,
    releaseDelayMs: 300,
    activeSystem: 'hold',
    hold: { keycode: G, keyLabel: 'G', apps: [], maxHoldMs: 30000 },
    toggle: { keycode: null, keyLabel: '', apps: [], maxHoldMs: 120000 },
  });

console.log('\n1. settings from before profiles become Default');
{
  const s = base();
  check('one profile, Default, in use', s.profiles.length === 1 && s.profileId === 'default');
  check('key and timing kept', s.profiles[0].hold.keycode === G && s.profiles[0].releaseDelayMs === 300);
  const bad = profiles.capture({ ...s, profiles: [null, { id: 'a' }, { id: 'a' }, 5], profileId: 'gone' });
  check('damaged list repaired', bad.profiles.map((p) => p.id).join() === 'default,a' && bad.profileId === 'default');
}

console.log('\n2. profiles keep their own key and timing');
{
  let s = profiles.add(base(), 'b', 'Game B');
  check('new one is selected and copies the last', s.profileId === 'b' && s.hold.keycode === G);
  s = profiles.capture({
    ...s,
    activeSystem: 'toggle',
    releaseDelayMs: 50,
    toggle: { ...s.toggle, keycode: M, keyLabel: 'M' },
  });
  s = profiles.select(s, 'default');
  check('back to Default', s.activeSystem === 'hold' && s.releaseDelayMs === 300 && s.toggle.keycode === null);
  s = profiles.select(s, 'b');
  check('and to B', s.activeSystem === 'toggle' && s.releaseDelayMs === 50 && s.toggle.keycode === M);
  s = profiles.remove(s, 'b');
  check('removing the one in use falls back to Default', s.profileId === 'default' && s.activeSystem === 'hold' && s.profiles.length === 1);
  check('Default cannot be removed', profiles.remove(s, 'default').profiles.length === 1);
}

console.log('\n3. hide setup is shared unless separated');
{
  let s = profiles.add(base(), 'b');
  s = profiles.capture({ ...s, privacyScene: 'Renamed' });
  check('change in B reaches Default', profiles.select(s, 'default').privacyScene === 'Renamed');
  s = profiles.edit(s, 'b', { ownHide: true });
  s = profiles.capture({ ...s, hideMethod: 'filter', filterName: 'Map Hide' });
  s = profiles.select(s, 'default');
  check('own setup stays in B', s.hideMethod === 'scene' && s.privacyScene === 'Renamed');
  s = profiles.select(s, 'b');
  check('and comes back with B', s.hideMethod === 'filter' && s.filterName === 'Map Hide');
  s = profiles.edit(s, 'b', { ownHide: false });
  check('turning it off returns to shared', s.hideMethod === 'scene' && s.privacyScene === 'Renamed');
}

console.log('\n4. matching the focused app');
{
  let s = profiles.edit(profiles.add(base(), 'rust'), 'rust', { apps: ['rustclient.exe'] });
  const id = (exe) => (profiles.forApp(s, exe) || {}).id;
  check('game matches', id('rustclient.exe') === 'rust');
  check('other apps match nothing', id('discord.exe') === undefined && id(null) === undefined);
  check('Default takes its key in an uncovered app', profiles.defaultWantsKey(s, 'other.exe', G) === true);
  check('but not other keys', profiles.defaultWantsKey(s, 'other.exe', M) === false);
  check('nor inside a profiled game', profiles.defaultWantsKey(s, 'rustclient.exe', G) === false);
  check('key limited to the game', profiles.allowedApps(s).join() === 'rustclient.exe');

  s = profiles.edit(profiles.add(s, 'two'), 'two', { apps: ['rustclient.exe'] });
  check('an exe belongs to one profile', id('rustclient.exe') === 'two' && s.profiles.find((p) => p.id === 'rust').apps.length === 0);

  s = profiles.select(s, 'default');
  s = profiles.capture({ ...s, hold: { ...s.hold, apps: ['tarkov.exe'] } });
  check('Default matches its own app list', id('tarkov.exe') === 'default');
  check('a restricted Default leaves other apps alone', profiles.defaultWantsKey(s, 'other.exe', G) === false);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
