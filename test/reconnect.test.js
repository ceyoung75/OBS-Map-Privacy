const EventEmitter = require('events');
const path = require('path');

// Stub obs-websocket-js before obs.js requires it, so we can drive the exact
// failure sequence that caused the reconnect loop.
const stubPath = require.resolve('obs-websocket-js', { paths: [path.join(__dirname, '..')] });

let fake = null;
let connectAttempts = 0;
let disconnectCalls = 0;
let nextConnectFails = false;

class FakeOBS extends EventEmitter {
  constructor() {
    super();
    fake = this;
    this.open = false;
  }

  async connect() {
    connectAttempts++;
    if (nextConnectFails) {
      const err = new Error('connect ETIMEDOUT');
      err.code = 1006;
      // Real client emits before the promise rejects.
      setImmediate(() => this.emit('ConnectionError', err));
      throw err;
    }
    this.open = true;
    setImmediate(() => this.emit('Identified'));
  }

  async disconnect() {
    disconnectCalls++;
    const was = this.open;
    this.open = false;
    if (was) setImmediate(() => this.emit('ConnectionClosed', { code: 1000 }));
  }

  async call(name) {
    if (name === 'GetSceneList') {
      return {
        scenes: [{ sceneName: '[Scene] Live Panel' }, { sceneName: '[Scene] Privacy Panel' }],
        currentProgramSceneName: '[Scene] Live Panel',
      };
    }
    return {};
  }

  /** Simulate OBS dropping the socket on its own. */
  serverDrop(code) {
    this.open = false;
    this.emit('ConnectionClosed', Object.assign(new Error('closed'), { code }));
  }
}

require.cache[stubPath] = {
  id: stubPath,
  filename: stubPath,
  loaded: true,
  exports: { OBSWebSocket: FakeOBS },
};

const { ObsClient } = require('../src/main/obs.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function reset() {
  connectAttempts = 0;
  disconnectCalls = 0;
  nextConnectFails = false;
}

(async () => {
  console.log('\n1. failed attempt then success does not keep flapping');
  {
    reset();
    const c = new ObsClient();
    c.configure('192.168.1.80:4455', 'pw');

    nextConnectFails = true;
    c.connect();
    await sleep(50);
    check('first attempt made', connectAttempts === 1, `attempts=${connectAttempts}`);

    // Retry fires at ~1000ms and succeeds -- this is the sequence that used to
    // leave a stale timer armed behind a healthy socket.
    nextConnectFails = false;
    await sleep(1200);
    check('retry connected', c.connected === true);
    check('exactly two attempts', connectAttempts === 2, `attempts=${connectAttempts}`);

    await sleep(2500);
    check('no further attempts after success', connectAttempts === 2, `attempts=${connectAttempts}`);
    check('still connected', c.connected === true);
    check('scenes loaded', c.scenes.length === 2, c.scenes.join(','));
    check('current scene cached', c.currentScene === '[Scene] Live Panel', String(c.currentScene));

    await c.disconnect();
  }

  console.log('\n2. connect() on a live socket closes cleanly, no retry storm');
  {
    reset();
    const c = new ObsClient();
    c.configure('192.168.1.80:4455', 'pw');
    c.connect();
    await sleep(80);
    check('connected', c.connected === true);

    // What settings:patch does when the address or password changes.
    c.connect();
    await sleep(80);
    check('closed the old socket first', disconnectCalls === 1, `disconnects=${disconnectCalls}`);
    check('one new attempt', connectAttempts === 2, `attempts=${connectAttempts}`);

    await sleep(2500);
    check('no retry storm', connectAttempts === 2, `attempts=${connectAttempts}`);
    check('connected', c.connected === true);

    await c.disconnect();
  }

  console.log('\n3. a genuine server-side drop still reconnects');
  {
    reset();
    const c = new ObsClient();
    c.configure('192.168.1.80:4455', 'pw');
    c.connect();
    await sleep(80);

    let sawDisconnect = false;
    c.on('disconnected', () => {
      sawDisconnect = true;
    });

    fake.serverDrop(1006);
    await sleep(50);
    check('reported the drop', sawDisconnect === true);
    check('marked disconnected', c.connected === false);

    await sleep(1300);
    check('reconnected', c.connected === true);
    check('one extra attempt only', connectAttempts === 2, `attempts=${connectAttempts}`);

    await c.disconnect();
  }

  console.log('\n4. deliberate disconnect does not schedule a reconnect');
  {
    reset();
    const c = new ObsClient();
    c.configure('192.168.1.80:4455', 'pw');
    c.connect();
    await sleep(80);

    await c.disconnect();
    await sleep(2500);
    check('stayed down', c.connected === false);
    check('no reconnect attempts', connectAttempts === 1, `attempts=${connectAttempts}`);
  }

  console.log('\n5. auth failure is reported in plain language');
  {
    reset();
    const c = new ObsClient();
    c.configure('192.168.1.80:4455', 'wrong');
    const messages = [];
    c.on('status', (s) => s.message && messages.push(s.message));

    c.connect();
    await sleep(80);
    fake.serverDrop(4009);
    await sleep(50);

    check(
      'says wrong password',
      messages.some((m) => m.includes('wrong password')),
      messages.join(' | '),
    );
    c._wantConnection = false;
    await c.disconnect();
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})();
