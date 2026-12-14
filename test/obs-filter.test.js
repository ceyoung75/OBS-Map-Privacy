const EventEmitter = require('events');
const path = require('path');

// Stub obs-websocket-js before obs.js requires it. The fake OBS has a native
// horizontal game capture and a separate SE Live vertical capture, both with a
// "Map Hide" filter, plus a source with an unrelated filter.
const stubPath = require.resolve('obs-websocket-js', { paths: [path.join(__dirname, '..')] });

let fake = null;
const batches = [];

const FILTERS = {
  'Game Capture': [{ filterName: 'Map Hide', filterEnabled: false }, { filterName: 'Sharpen', filterEnabled: true }],
  'Vertical Game Capture': [{ filterName: 'Map Hide', filterEnabled: false }],
  Webcam: [{ filterName: 'Chroma Key', filterEnabled: true }],
  '[Scene] Live Scene': [],
};

class FakeOBS extends EventEmitter {
  constructor() {
    super();
    fake = this;
  }
  async connect() {
    setImmediate(() => this.emit('Identified'));
  }
  async disconnect() {}
  async call(name) {
    if (name === 'GetSceneList') {
      return { scenes: [{ sceneName: '[Scene] Live Scene' }], currentProgramSceneName: '[Scene] Live Scene' };
    }
    if (name === 'GetInputList') {
      return { inputs: ['Game Capture', 'Vertical Game Capture', 'Webcam'].map((inputName) => ({ inputName })) };
    }
    throw new Error(`unexpected ${name}`);
  }
  async callBatch(requests) {
    batches.push(requests);
    return requests.map((r) => {
      if (r.requestType === 'GetSourceFilterList') {
        return {
          requestType: r.requestType,
          requestStatus: { result: true, code: 100 },
          responseData: { filters: FILTERS[r.requestData.sourceName] || [] },
        };
      }
      if (r.requestType === 'SetSourceFilterEnabled') {
        return { requestType: r.requestType, requestStatus: { result: true, code: 100 } };
      }
      return { requestType: r.requestType, requestStatus: { result: false, code: 204, comment: 'nope' } };
    });
  }
}

require.cache[stubPath] = { id: stubPath, filename: stubPath, loaded: true, exports: { OBSWebSocket: FakeOBS } };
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

(async () => {
  const obs = new ObsClient();
  obs.watchFilter('Map Hide');
  obs.configure('127.0.0.1:4455', '');
  await obs.connect();
  await sleep(30);

  console.log('\n1. scan finds the filter on both canvases\' captures');
  const targets = obs.filterTargets.map((t) => t.source).sort();
  check('two targets', targets.join('|') === 'Game Capture|Vertical Game Capture', targets.join('|'));
  check('starts off', obs.filterEnabled === false);
  const names = obs.filterNames.map((f) => f.name);
  check('lists every filter name', ['Chroma Key', 'Map Hide', 'Sharpen'].every((n) => names.includes(n)), names.join(','));

  console.log('\n2. setFilter switches every target in one batch');
  batches.length = 0;
  const ok = await obs.setFilter(true);
  check('succeeded', ok === true);
  check('one batch', batches.length === 1, String(batches.length));
  check('both sources in it', batches[0].length === 2 && batches[0].every((r) => r.requestType === 'SetSourceFilterEnabled' && r.requestData.filterEnabled === true));
  check('cache says on', obs.filterEnabled === true);

  console.log('\n3. OBS event for one source updates the cache');
  let seen = null;
  obs.on('filter', (v, info) => {
    if (!info) seen = v;
  });
  fake.emit('SourceFilterEnableStateChanged', { sourceName: 'Game Capture', filterName: 'Map Hide', filterEnabled: false });
  check('still on while the vertical is on', obs.filterEnabled === true && seen === true);
  fake.emit('SourceFilterEnableStateChanged', { sourceName: 'Vertical Game Capture', filterName: 'Map Hide', filterEnabled: false });
  check('off once both are off', obs.filterEnabled === false && seen === false);

  console.log('\n4. unknown filter name has no targets');
  obs.watchFilter('Nope');
  check('no targets', obs.filterTargets.length === 0);
  check('state unknown', obs.filterEnabled === null);
  check('setFilter refuses', (await obs.setFilter(true)) === false);

  console.log('\n5. a filter added in OBS is picked up by a rescan');
  FILTERS.Webcam.push({ filterName: 'Nope', filterEnabled: false });
  fake.emit('SourceFilterCreated', { sourceName: 'Webcam', filterName: 'Nope' });
  await sleep(400);
  check('now one target', obs.filterTargets.length === 1 && obs.filterTargets[0].source === 'Webcam');

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})();
