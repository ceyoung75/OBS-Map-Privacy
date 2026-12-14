const path = require('path');

// store.js requires electron at load; only migrate/merge are exercised here.
const electronPath = path.join(__dirname, '..', 'node_modules', 'electron', 'index.js');
require.cache[require.resolve(electronPath)] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: { app: {}, safeStorage: {} },
};
require.cache[require.resolve('electron', { paths: [path.join(__dirname, '..')] })] =
  require.cache[require.resolve(electronPath)];

const { HotkeyListener, UiohookKey } = require('../src/main/hotkey.js');
const store = require('../src/main/store.js');
const { normaliseApps } = require('../src/main/foreground.js');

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

function listener() {
  const h = new HotkeyListener();
  const events = [];
  h.on('press', () => events.push('press'));
  h.on('release', () => events.push('release'));
  h.on('escape', () => events.push('escape'));
  h.setKey(UiohookKey.G);
  h.setArmed(true);
  return { h, events };
}

console.log('\n1. app filter blocks the keydown but never the keyup');
{
  const { h, events } = listener();
  let focused = 'discord.exe';
  h.setFilter(() => focused === 'rustclient.exe');

  h._handleDown({ keycode: UiohookKey.G });
  h._handleUp({ keycode: UiohookKey.G });
  check('no press from another app', events.length === 0, events.join(','));

  focused = 'rustclient.exe';
  h._handleDown({ keycode: UiohookKey.G });
  focused = 'discord.exe'; // alt-tab mid-hold
  h._handleUp({ keycode: UiohookKey.G });
  check('press in game, release elsewhere still releases', events.join(',') === 'press,release', events.join(','));
}

console.log('\n2. a throwing filter fails open');
{
  const { h, events } = listener();
  h.setFilter(() => {
    throw new Error('boom');
  });
  h._handleDown({ keycode: UiohookKey.G });
  check('still pressed', events[0] === 'press', events.join(','));
}

console.log('\n3. Escape is reported while armed, filtered, and not while disarmed');
{
  const { h, events } = listener();
  let ok = true;
  h.setFilter(() => ok);
  h._handleDown({ keycode: UiohookKey.Escape });
  check('escape emitted', events[0] === 'escape', events.join(','));
  ok = false;
  h._handleDown({ keycode: UiohookKey.Escape });
  check('escape filtered by app', events.length === 1, events.join(','));
  ok = true;
  h.setArmed(false);
  h._handleDown({ keycode: UiohookKey.Escape });
  check('no escape when disarmed', events.length === 1, events.join(','));
}

console.log('\n4. v1 settings migrate into the hold system');
{
  const raw = store.migrate({ keycode: 34, keyLabel: 'G', armed: true, maxHoldMs: 20000, liveScene: 'Live' });
  const s = store.merge(store.DEFAULTS, raw);
  check('key moved to hold', s.hold.keycode === 34 && s.hold.keyLabel === 'G', JSON.stringify(s.hold));
  check('max hold moved', s.hold.maxHoldMs === 20000);
  check('hold armed', s.activeSystem === 'hold');
  check('toggle gets defaults', s.toggle.escCloses === true && s.toggle.keycode === null);
  check('old keys gone', !('keycode' in s) && !('armed' in s) && !('maxHoldMs' in s));
  check('other settings kept', s.liveScene === 'Live');

  const off = store.merge(store.DEFAULTS, store.migrate({ keycode: 34, armed: false }));
  check('disarmed v1 stays disarmed', off.activeSystem === null);
}

console.log('\n5. nested patch keeps sibling fields');
{
  const s = store.merge(store.DEFAULTS, { hold: { keycode: 34, keyLabel: 'G' } });
  const after = store.merge(s, { hold: { apps: ['rustclient.exe'] } });
  check('key kept', after.hold.keycode === 34 && after.hold.apps[0] === 'rustclient.exe');
  check('bad system name disarms', store.merge(s, { activeSystem: 'bogus' }).activeSystem === null);
}

console.log('\n6. app list normalisation');
{
  const out = normaliseApps(' RustClient.exe, C:\\Games\\Foo.EXE ;bar, rustclient ');
  check('lowercased, basenamed, .exe added, deduped', out.join(',') === 'rustclient.exe,foo.exe,bar.exe', out.join(','));
  check('empty string is empty list', normaliseApps('').length === 0);
}

console.log('\n7. lost keyup does not swallow the next press');
{
  const { h, events } = listener();
  const realNow = Date.now;
  let t = 1000;
  Date.now = () => t;
  h._handleDown({ keycode: UiohookKey.G });
  t += 40; h._handleDown({ keycode: UiohookKey.G }); // auto-repeat
  check('repeat suppressed', events.join(',') === 'press', events.join(','));
  t += 3000; h._handleDown({ keycode: UiohookKey.G }); // keyup never came
  check('fresh press after silence', events.join(',') === 'press,press', events.join(','));
  Date.now = realNow;
}

console.log('\n8. resync key emits resync, unfiltered, only while armed');
{
  const { h, events } = listener();
  h.on('resync', () => events.push('resync'));
  h.setResyncKey(UiohookKey.F10);
  h.setFilter(() => false);
  h._handleDown({ keycode: UiohookKey.F10 });
  check('resync fires even when app filter says no', events.join(',') === 'resync', events.join(','));
  h.setArmed(false);
  h._handleDown({ keycode: UiohookKey.F10 });
  check('not while disarmed', events.length === 1, events.join(','));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
