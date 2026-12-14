/**
 * Which program owns the foreground window, as a lowercase exe name.
 *
 * The keyboard hook is global, so without this the bound key fires from Discord,
 * a browser or chat too. Each lookup is a handful of synchronous Win32 calls
 * through koffi, a few microseconds, so it is safe on the keydown path without
 * making it async.
 *
 * Asks only for PROCESS_QUERY_LIMITED_INFORMATION, which Windows grants even for
 * protected processes. That matters for games behind anti-cheat, which deny the
 * fuller query rights.
 */

const path = require('path');

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const MAX_PATH_CHARS = 1024;

let api = null; // null = not tried yet, false = unavailable
let loadError = null;

function load() {
  if (api !== null) return api;
  if (process.platform !== 'win32') {
    api = false;
    loadError = 'only supported on Windows';
    return api;
  }
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const kernel32 = koffi.load('kernel32.dll');
    api = {
      GetForegroundWindow: user32.func('void* __stdcall GetForegroundWindow()'),
      GetWindowThreadProcessId: user32.func(
        'uint32 __stdcall GetWindowThreadProcessId(void* hWnd, _Out_ uint32* lpdwProcessId)',
      ),
      OpenProcess: kernel32.func(
        'void* __stdcall OpenProcess(uint32 dwDesiredAccess, int bInheritHandle, uint32 dwProcessId)',
      ),
      QueryFullProcessImageNameW: kernel32.func(
        'int __stdcall QueryFullProcessImageNameW(void* hProcess, uint32 dwFlags, void* lpExeName, _Inout_ uint32* lpdwSize)',
      ),
      CloseHandle: kernel32.func('int __stdcall CloseHandle(void* hObject)'),
    };
  } catch (err) {
    api = false;
    loadError = err && err.message ? err.message : String(err);
  }
  return api;
}

// PIDs get reused, but only after the process exits, and a stale entry would
// at worst misname one keypress. Bounded so a long session can't grow it.
const cache = new Map();

function exeForPid(fns, pid) {
  if (cache.has(pid)) return cache.get(pid);

  let name = null;
  const handle = fns.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (handle) {
    try {
      const buf = Buffer.alloc(MAX_PATH_CHARS * 2);
      const size = [MAX_PATH_CHARS];
      if (fns.QueryFullProcessImageNameW(handle, 0, buf, size)) {
        name = path.win32.basename(buf.toString('utf16le', 0, size[0] * 2)).toLowerCase();
      }
    } finally {
      fns.CloseHandle(handle);
    }
  }

  if (name) {
    if (cache.size > 64) cache.clear();
    cache.set(pid, name);
  }
  return name;
}

/** Lowercase exe name of the foreground window's process, or null if unknown. */
function foregroundExe() {
  const fns = load();
  if (!fns) return null;
  try {
    const hwnd = fns.GetForegroundWindow();
    if (!hwnd) return null;
    const pid = [0];
    fns.GetWindowThreadProcessId(hwnd, pid);
    if (!pid[0]) return null;
    return exeForPid(fns, pid[0]);
  } catch {
    return null;
  }
}

/** Normalise a user-typed list ("RustClient.exe, game") to lowercase exe names. */
function normaliseApps(apps) {
  const list = Array.isArray(apps) ? apps : String(apps || '').split(/[,;\n]/);
  const out = [];
  for (const raw of list) {
    let name = String(raw).trim().toLowerCase();
    if (!name) continue;
    name = path.win32.basename(name);
    if (!name.endsWith('.exe')) name += '.exe';
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

module.exports = {
  foregroundExe,
  normaliseApps,
  available: () => Boolean(load()),
  loadError: () => (load(), loadError),
};
