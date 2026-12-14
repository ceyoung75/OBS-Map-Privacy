const EventEmitter = require('events');
const { Controller } = require('../src/main/controller.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function harness(overrides = {}) {
  const calls = [];
  const obs = new EventEmitter();
  obs.connected = true;
  obs.currentScene = '[Scene] Live Panel';
  obs.setScene = (n) => {
    calls.push(n);
    obs.currentScene = n;
    return Promise.resolve(true);
  };
  // Filter method: two sources carry the filter, like a native horizontal
  // capture plus a separate SE Live vertical capture.
  obs.filterTargets = [
    { source: 'Game Capture', enabled: false },
    { source: 'Vertical Game Capture', enabled: false },
  ];
  Object.defineProperty(obs, 'filterEnabled', {
    get: () => (obs.filterTargets.length ? obs.filterTargets.some((t) => t.enabled) : null),
  });
  obs.setFilter = (on) => {
    calls.push(on ? 'filter:on' : 'filter:off');
    for (const t of obs.filterTargets) t.enabled = on;
    return Promise.resolve(true);
  };

  const hotkey = new EventEmitter();
  hotkey._down = false;
  Object.defineProperty(hotkey, 'isDown', { get: () => hotkey._down });
  hotkey.forceRelease = () => {
    hotkey._down = false;
  };
  hotkey.press = () => {
    hotkey._down = true;
    hotkey.emit('press');
  };
  hotkey.release = () => {
    hotkey._down = false;
    hotkey.emit('release');
  };

  const settings = {
    liveScene: '[Scene] Live Panel',
    privacyScene: '[Scene] Privacy Panel',
    requireLiveScene: true,
    releaseDelayMs: 100,
    activeSystem: 'hold',
    hold: { maxHoldMs: 30000 },
    toggle: { maxHoldMs: 120000, escCloses: true },
    ...overrides,
  };

  const logs = [];
  const c = new Controller(obs, hotkey, { get: () => settings });
  c.on('log', (l) => logs.push(l));
  return { c, obs, hotkey, calls, logs, settings };
}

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

(async () => {
  console.log('\n1. hold + release restores the pre-press scene');
  {
    const h = harness();
    h.hotkey.press();
    check('switched to privacy immediately', h.calls[0] === '[Scene] Privacy Panel', h.calls.join(','));
    check('marked active', h.c.active === true);
    h.hotkey.release();
    check('still hidden during release delay', h.calls.length === 1);
    await sleep(160);
    check('restored to live', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
    check('no longer active', h.c.active === false);
  }

  console.log('\n2. keydown auto-repeat does not re-fire');
  {
    const h = harness();
    h.hotkey.press();
    h.hotkey.emit('press');
    h.hotkey.emit('press');
    check('one switch only', h.calls.length === 1, h.calls.join(','));
  }

  console.log('\n3. re-press during release delay cancels the restore');
  {
    const h = harness();
    h.hotkey.press();
    h.hotkey.release();
    await sleep(40);
    h.hotkey.press();
    await sleep(160);
    check('never restored', h.calls.length === 1, h.calls.join(','));
    check('still active', h.c.active === true);
    h.hotkey.release();
    await sleep(160);
    check('restores after real release', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
  }

  console.log('\n4. scene guard blocks when not on the live scene');
  {
    const h = harness();
    h.obs.currentScene = '[Scene] BRB';
    h.hotkey.press();
    check('no switch', h.calls.length === 0, h.calls.join(','));
    check('not active', h.c.active === false);
    h.hotkey.release();
    await sleep(160);
    check('release is a no-op', h.calls.length === 0);
  }

  console.log('\n5. guard off allows firing from any scene, returns to that scene');
  {
    const h = harness({ requireLiveScene: false });
    h.obs.currentScene = '[Scene] BRB';
    h.hotkey.press();
    h.hotkey.release();
    await sleep(160);
    check('returned to BRB, not the configured live scene', h.calls[1] === '[Scene] BRB', h.calls.join(','));
  }

  console.log('\n6. max-hold watchdog recovers a swallowed key-up');
  {
    const h = harness({ hold: { maxHoldMs: 120 } });
    h.hotkey.press();
    // Simulate alt-tab: no keyup ever arrives.
    await sleep(220);
    check('force-restored', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
    check('hotkey down flag cleared', h.hotkey.isDown === false);
    check('logged the reason', h.logs.some((l) => l.includes('Max hide')), h.logs.join(' | '));
  }

  console.log('\n7. press while OBS disconnected is ignored');
  {
    const h = harness();
    h.obs.connected = false;
    h.hotkey.press();
    check('no switch attempted', h.calls.length === 0);
    check('not active', h.c.active === false);
  }

  console.log('\n8. reconnect while hidden and key released self-heals');
  {
    const h = harness();
    h.hotkey.press();
    h.obs.connected = false;
    h.hotkey.release();
    await sleep(160);
    // Restore fired but the socket was down, so OBS never got it.
    h.c.active = true;
    h.c.returnScene = '[Scene] Live Panel';
    h.obs.connected = true;
    h.obs.emit('connected');
    await sleep(20);
    check('restored on reconnect', h.calls[h.calls.length - 1] === '[Scene] Live Panel', h.calls.join(','));
  }

  console.log('\n9. shutdown restores before quitting');
  {
    const h = harness();
    h.hotkey.press();
    await h.c.restoreForShutdown();
    check('restored during shutdown', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
    check('no pending timers', h.c._releaseTimer === null && h.c._maxHoldTimer === null);
  }

  console.log('\n10. disarm mid-hold releases');
  {
    const h = harness();
    h.hotkey.press();
    // setArmed(false) in the real listener emits release when down.
    h.hotkey.release();
    await sleep(160);
    check('restored', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
  }

  const TOGGLE = { activeSystem: 'toggle' };

  console.log('\n11. toggle: press hides, key-up does nothing, next press shows');
  {
    const h = harness(TOGGLE);
    h.hotkey.press();
    check('hidden on first press', h.calls[0] === '[Scene] Privacy Panel', h.calls.join(','));
    h.hotkey.release();
    await sleep(160);
    check('key-up did not restore', h.calls.length === 1 && h.c.active === true, h.calls.join(','));
    h.hotkey.press();
    check('still hidden during release delay', h.calls.length === 1);
    h.hotkey.release();
    await sleep(160);
    check('restored on second press', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
    check('idle again', h.c.active === false);
    h.hotkey.press();
    check('third press hides again', h.calls[2] === '[Scene] Privacy Panel', h.calls.join(','));
  }

  console.log('\n12. toggle: reopening during the release delay keeps it hidden');
  {
    const h = harness(TOGGLE);
    h.hotkey.press();
    h.hotkey.release();
    h.hotkey.press(); // close
    h.hotkey.release();
    await sleep(40);
    h.hotkey.press(); // reopen inside the 100ms window
    h.hotkey.release();
    await sleep(160);
    check('never restored', h.calls.length === 1, h.calls.join(','));
    check('still active', h.c.active === true);
  }

  console.log('\n13. toggle: Esc closes the map');
  {
    const h = harness(TOGGLE);
    h.hotkey.press();
    h.hotkey.release();
    h.hotkey.emit('escape');
    await sleep(160);
    check('restored on Esc', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
    h.hotkey.emit('escape');
    await sleep(20);
    check('Esc while idle does nothing', h.calls.length === 2, h.calls.join(','));
  }

  console.log('\n14. Esc is ignored when escCloses is off, and in hold mode');
  {
    const h = harness({ activeSystem: 'toggle', toggle: { escCloses: false, maxHoldMs: 0 } });
    h.hotkey.press();
    h.hotkey.emit('escape');
    await sleep(160);
    check('toggle with escCloses off stays hidden', h.calls.length === 1 && h.c.active, h.calls.join(','));

    const h2 = harness();
    h2.hotkey.press();
    h2.hotkey.emit('escape');
    await sleep(160);
    check('hold mode ignores Esc while held', h2.calls.length === 1 && h2.c.active, h2.calls.join(','));
  }

  console.log('\n15. toggle: max hide recovers a map the game closed on its own');
  {
    const h = harness({ activeSystem: 'toggle', toggle: { maxHoldMs: 120, escCloses: true } });
    h.hotkey.press();
    h.hotkey.release();
    await sleep(220);
    check('force-restored', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
    h.hotkey.press();
    check('next press hides again, not a stale close', h.calls[2] === '[Scene] Privacy Panel', h.calls.join(','));
  }

  console.log('\n16. restore missed while disconnected is applied on reconnect');
  {
    const h = harness();
    h.hotkey.press();
    h.obs.connected = false;
    h.hotkey.release();
    await sleep(160);
    check('nothing sent while down', h.calls.length === 1, h.calls.join(','));
    h.obs.connected = true;
    h.obs.emit('connected');
    check('restored after reconnect', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
  }

  console.log('\n17. reconnect does not override a scene changed in OBS meanwhile');
  {
    const h = harness();
    h.hotkey.press();
    h.obs.connected = false;
    h.hotkey.release();
    await sleep(160);
    h.obs.currentScene = '[Scene] BRB';
    h.obs.connected = true;
    h.obs.emit('connected');
    check('left BRB alone', h.calls.length === 1, h.calls.join(','));
  }

  console.log('\n18. toggle: reconnect while the map is open keeps it hidden');
  {
    const h = harness(TOGGLE);
    h.hotkey.press();
    h.hotkey.release();
    h.obs.currentScene = '[Scene] Live Panel'; // pretend the hide never landed
    h.obs.emit('connected');
    check('re-sent the privacy scene', h.calls[1] === '[Scene] Privacy Panel', h.calls.join(','));
    check('still active', h.c.active === true);
  }

  console.log('\n19. cancel() restores immediately, skipping the delay');
  {
    const h = harness(TOGGLE);
    h.hotkey.press();
    h.c.cancel();
    check('restored at once', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
    check('no timers left', h.c._releaseTimer === null && h.c._maxHoldTimer === null);
    await sleep(160);
    check('nothing else fired', h.calls.length === 2, h.calls.join(','));
  }

  console.log('\n20. toggle: open press right after a restore is not dropped by the guard');
  {
    const h = harness(TOGGLE);
    // Real ObsClient updates its cache on send; mirror that, and hold back the
    // OBS event so the press lands in the round-trip window.
    h.hotkey.press(); h.hotkey.release();
    h.hotkey.press(); h.hotkey.release();
    await sleep(130); // restore sent
    check('cache already shows live', h.obs.currentScene === '[Scene] Live Panel', h.obs.currentScene);
    h.hotkey.press();
    check('reopen hid again', h.c.active === true && h.calls[2] === '[Scene] Privacy Panel', h.calls.join(','));
  }

  console.log('\n21. toggle: map opened while OBS is down is remembered');
  {
    const h = harness(TOGGLE);
    h.obs.connected = false;
    h.hotkey.press(); h.hotkey.release();
    check('tracked as open', h.c.active === true);
    h.obs.connected = true;
    h.obs.emit('connected');
    check('hidden on reconnect', h.calls[0] === '[Scene] Privacy Panel', h.calls.join(','));
    h.hotkey.press(); h.hotkey.release();
    await sleep(130);
    check('next press closes, not inverted', h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
  }

  console.log('\n22. resync flips the state either way');
  {
    const h = harness(TOGGLE);
    // Inverted: map open in game, stream showing, we think closed.
    h.c.resync();
    check('hides when we thought closed', h.c.active && h.calls[0] === '[Scene] Privacy Panel', h.calls.join(','));
    h.c.resync();
    check('shows when we thought open', !h.c.active && h.calls[1] === '[Scene] Live Panel', h.calls.join(','));
  }

  console.log('\n23. resync when OBS is stuck on the privacy scene shows live in one press');
  {
    const h = harness(TOGGLE);
    h.obs.currentScene = '[Scene] Privacy Panel';
    h.c.resync();
    check('one press back to live', h.calls[0] === '[Scene] Live Panel' && !h.c.active, h.calls.join(','));
  }

  console.log('\n24. resync during the release delay means the map is open again');
  {
    const h = harness(TOGGLE);
    h.hotkey.press(); h.hotkey.release();
    h.hotkey.press(); h.hotkey.release();
    h.c.resync();
    await sleep(160);
    check('stays hidden', h.c.active && h.calls.length === 1, h.calls.join(','));
  }

  console.log('\n25. resync does nothing in hold mode');
  {
    const h = harness();
    h.c.resync();
    check('no switch', h.calls.length === 0);
  }

  console.log('\n26. manual scene change in OBS while hidden resets toggle state');
  {
    const h = harness(TOGGLE);
    h.hotkey.press(); h.hotkey.release();
    h.c._lastSentAt = 0; // pretend our own switch was long ago
    h.obs.currentScene = '[Scene] Live Panel'; // ObsClient updates its cache before emitting
    h.obs.emit('scene', '[Scene] Live Panel');
    check('no longer active', h.c.active === false);
    h.hotkey.press();
    check('next press hides (not inverted)', h.c.active && h.calls[1] === '[Scene] Privacy Panel', h.calls.join(','));
  }

  console.log('\n27. our own late scene echo does not reset state');
  {
    const h = harness(TOGGLE);
    h.hotkey.press(); h.hotkey.release();
    h.obs.emit('scene', '[Scene] Live Panel'); // stale echo, just after our send
    check('still active', h.c.active === true);
    h.obs.emit('scene', '[Scene] Live Panel', { refresh: true });
    check('refresh re-read ignored too', h.c.active === true);
  }

  const FILTER = { hideMethod: 'filter', filterName: 'Map Hide' };

  console.log('\n28. filter hold: on at press, off after release delay, no scene switches');
  {
    const h = harness(FILTER);
    h.hotkey.press();
    check('filter on immediately', h.calls[0] === 'filter:on', h.calls.join(','));
    check('both canvases covered', h.obs.filterTargets.every((t) => t.enabled));
    h.hotkey.release();
    check('still on during release delay', h.calls.length === 1);
    await sleep(160);
    check('filter off', h.calls[1] === 'filter:off', h.calls.join(','));
    check('never touched scenes', !h.calls.some((c) => c.startsWith('[')), h.calls.join(','));
    check('idle', h.c.active === false);
  }

  console.log('\n29. filter toggle: press hides, press shows');
  {
    const h = harness({ ...TOGGLE, ...FILTER });
    h.hotkey.press(); h.hotkey.release();
    check('on', h.calls.join(',') === 'filter:on', h.calls.join(','));
    h.hotkey.press(); h.hotkey.release();
    await sleep(160);
    check('off', h.calls.join(',') === 'filter:on,filter:off', h.calls.join(','));
  }

  console.log('\n30. filter mode ignores scene changes while hidden');
  {
    const h = harness({ ...TOGGLE, ...FILTER });
    h.hotkey.press(); h.hotkey.release();
    h.c._lastSentAt = 0;
    h.obs.currentScene = '[Scene] Other';
    h.obs.emit('scene', '[Scene] Other');
    check('still active', h.c.active === true);
  }

  console.log('\n31. filter turned off in OBS resets toggle state');
  {
    const h = harness({ ...TOGGLE, ...FILTER });
    h.hotkey.press(); h.hotkey.release();
    h.c._lastSentAt = 0;
    for (const t of h.obs.filterTargets) t.enabled = false;
    h.obs.emit('filter', false);
    check('no longer active', h.c.active === false);
    h.hotkey.press();
    check('next press hides again', h.c.active && h.calls[h.calls.length - 1] === 'filter:on', h.calls.join(','));
  }

  console.log('\n32. filter mode with no source carrying the filter does nothing');
  {
    const h = harness(FILTER);
    h.obs.filterTargets = [];
    h.hotkey.press();
    check('no calls', h.calls.length === 0, h.calls.join(','));
    check('not active', h.c.active === false);
    check('logged why', h.logs.some((l) => l.includes('No source in OBS has a filter named')), h.logs.join(' | '));
  }

  console.log('\n33. filter mode honours the live scene guard');
  {
    const h = harness(FILTER);
    h.obs.currentScene = '[Scene] BRB';
    h.hotkey.press();
    check('no calls', h.calls.length === 0, h.calls.join(','));
  }

  console.log('\n34. filter restore missed while offline is applied on reconnect');
  {
    const h = harness(FILTER);
    h.hotkey.press();
    h.obs.connected = false;
    h.hotkey.release();
    await sleep(160);
    check('nothing sent offline', h.calls.join(',') === 'filter:on', h.calls.join(','));
    h.obs.connected = true;
    h.obs.emit('connected');
    check('filter off after reconnect', h.calls[h.calls.length - 1] === 'filter:off', h.calls.join(','));
  }

  console.log('\n35. filter resync turns off a stuck filter');
  {
    const h = harness({ ...TOGGLE, ...FILTER });
    h.obs.filterTargets[1].enabled = true; // stuck on the vertical only
    h.c.resync();
    check('filter off', h.calls.join(',') === 'filter:off', h.calls.join(','));
    check('not active', h.c.active === false);
  }

  console.log('\n36. filter shutdown restore');
  {
    const h = harness(FILTER);
    h.hotkey.press();
    await h.c.restoreForShutdown();
    check('filter off on quit', h.calls[h.calls.length - 1] === 'filter:off', h.calls.join(','));
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})();
