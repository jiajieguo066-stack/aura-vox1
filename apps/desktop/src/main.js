// Floating HUD window. It shows the bridge's own page and adds a keyboard stop
// that works while any other application is in front.
import { app, BrowserWindow, globalShortcut, screen } from 'electron';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const STOP = 'CommandOrControl+Shift+.';
const TOGGLE = 'CommandOrControl+Shift+Space';
const port = process.env.AURA_PORT || '4170';
const origin = `http://127.0.0.1:${port}`;
const dataDir = process.env.AURA_DATA_DIR || join(homedir(), '.aura-vox1');

/** The bridge writes the token on first start, so it may not exist yet. */
function token() {
  if (process.env.AURA_TOKEN) return process.env.AURA_TOKEN;
  try {
    return readFileSync(join(dataDir, 'token'), 'utf8').trim();
  } catch {
    return '';
  }
}

let link = null;
/** Separate from the page, so the stop shortcut survives a frozen renderer. */
function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/ui?token=${encodeURIComponent(token())}`);
  ws.onopen = () => { link = ws; };
  ws.onclose = () => {
    if (link === ws) link = null;
    setTimeout(connect, 1_000);
  };
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 420;
  const win = new BrowserWindow({
    width, height: 620, x: workArea.x + workArea.width - width - 16, y: workArea.y + 16,
    frame: false, transparent: true, hasShadow: false, resizable: true, fullscreenable: false, skipTaskbar: true,
    // The spell checker would fetch dictionaries from the internet.
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== origin) e.preventDefault();
  });
  const load = () => win.loadURL(`${origin}/hud.html#token=${encodeURIComponent(token())}`).catch(() => {});
  win.webContents.on('did-fail-load', (_e, code) => {
    // -3 is a load replaced by a newer one.
    if (code !== -3 && !win.isDestroyed()) setTimeout(load, 1_500);
  });
  load();
  return win;
}

app.whenReady().then(() => {
  const win = createWindow();
  connect();
  const ok = globalShortcut.register(STOP, () => link?.send(JSON.stringify({ type: 'kill' })));
  if (!ok) console.error(`无法注册急停快捷键 ${STOP}，可能已被其他应用占用`);
  globalShortcut.register(TOGGLE, () => (win.isVisible() ? win.hide() : win.showInactive()));
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
