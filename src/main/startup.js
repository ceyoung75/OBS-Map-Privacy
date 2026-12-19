// "Start with Windows" via the per-user Run key. The installer's finish page
// writes the same value, so the app and the installer always agree on what is
// set. reg.exe is used instead of app.setLoginItemSettings so the value name
// and the exact command line are ours, not Electron's defaults.

const { app } = require('electron');
const { execFile } = require('child_process');
const os = require('os');
const path = require('path');

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const VALUE_NAME = 'OBS Map Privacy';
const MINIMIZED_ARG = '--minimized';

/** The exe Windows should launch. For the portable build that is the outer exe, not the temp copy it unpacks. */
function exePath() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function isPortable() {
  return Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
}

/**
 * True when the exe lives somewhere Windows cleans out: run straight from a
 * zip (Explorer unpacks it to %TEMP%) or from the temp folder itself. A
 * startup entry pointing there breaks on the next reboot.
 */
function isTemporaryLocation() {
  const exe = path.resolve(exePath()).toLowerCase();
  const temps = [os.tmpdir(), process.env.TEMP, process.env.TMP]
    .filter(Boolean)
    .map((p) => path.resolve(p).toLowerCase() + path.sep);
  return temps.some((t) => exe.startsWith(t)) || /\\temp\d*_[^\\]*\.zip\\/i.test(exe);
}

function command() {
  return `"${exePath()}" ${MINIMIZED_ARG}`;
}

function reg(args) {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true }, (err, stdout) => resolve({ ok: !err, stdout: stdout || '' }));
  });
}

/** Current Run value, or null when there is none. */
async function readEntry() {
  const { ok, stdout } = await reg(['query', RUN_KEY, '/v', VALUE_NAME]);
  if (!ok) return null;
  const line = stdout.split(/\r?\n/).find((l) => l.trim().startsWith(VALUE_NAME));
  if (!line) return null;
  const m = line.match(/REG_(?:EXPAND_)?SZ\s+(.*)$/);
  return m ? m[1].trim() : null;
}

async function setEnabled(on) {
  if (on) {
    const { ok } = await reg(['add', RUN_KEY, '/v', VALUE_NAME, '/t', 'REG_SZ', '/d', command(), '/f']);
    return ok;
  }
  if ((await readEntry()) == null) return true;
  const { ok } = await reg(['delete', RUN_KEY, '/v', VALUE_NAME, '/f']);
  return ok;
}

/**
 * State for the UI. `available` is false in a dev run (it would register
 * electron.exe) and when running from a temp folder.
 */
async function status() {
  const entry = await readEntry();
  let reason = null;
  if (!app.isPackaged) reason = 'Only available in the installed app.';
  else if (isTemporaryLocation()) reason = 'Running from a temporary folder. Install the app first.';
  return {
    available: reason == null,
    reason,
    enabled: entry != null,
    pointsHere: entry != null && entry.toLowerCase().includes(exePath().toLowerCase()),
  };
}

/**
 * If startup is on but points at an older copy (the user moved the portable
 * exe, or reinstalled elsewhere), point it at this one. Never touches the
 * entry from a temp folder.
 */
async function repair() {
  if (!app.isPackaged || isTemporaryLocation()) return false;
  const entry = await readEntry();
  if (entry == null || entry.toLowerCase().includes(exePath().toLowerCase())) return false;
  return setEnabled(true);
}

module.exports = {
  MINIMIZED_ARG,
  exePath,
  isPortable,
  isTemporaryLocation,
  status,
  setEnabled,
  repair,
};
