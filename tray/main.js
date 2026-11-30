const { app, BrowserWindow, Menu, Notification, Tray, ipcMain, nativeImage, powerMonitor, screen, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { promisify } = require('node:util');
const { createQuotaResetTracker } = require('./quota-resets');

const NAME = 'AI Usage Tray';
const USAGE_REFRESH_OPTIONS = [1, 3, 5, 10];
const DEFAULT_USAGE_REFRESH_MINUTES = 5;
const COMPLETION_INTERVAL = 5000;
const MINI_WIDTH = 270;
const MINI_HEIGHT = { full: 388, compact: 230 };
const MAC = process.platform === 'darwin';
const WINDOWS = process.platform === 'win32';
const PROVIDERS = [
  { key: 'claude', name: 'Claude Code', short: 'Cl' },
  { key: 'codex', name: 'Codex', short: 'Cx' },
  { key: 'agy', name: 'Antigravity', short: 'Ag' },
];
const providerKeys = new Set(PROVIDERS.map(provider => provider.key));
const runFile = promisify(execFile);
const dashboardToken = randomBytes(32).toString('hex');
const dateFormats = Object.fromEntries(['ko', 'en'].map(language =>
  [language, new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' })]));
const englishMinutes = value => `${value} ${value === 1 ? 'minute' : 'minutes'}`;
const trayCopy = {
  ko: {
    usage: '사용률 · 5시간 / 7일', tooltip: '에이전트 사용량 · 5시간 / 7일',
    missing: 'CLI 미설치', unavailable: '설치됨 · 조회 불가', checking: '사용량 확인 중', disconnected: '조회 연결 끊김',
    interval: minutes => `${minutes}분마다 사용량 확인`, checked: (time, minutes) => `최근 조회 ${time} · ${minutes}분마다`,
    refreshInterval: '한도 조회 간격', minutes: value => `${value}분`,
    refresh: '지금 새로고침', mini: '미니 위젯', dashboard: '대시보드 열기', notifications: '완료 알림',
    startup: '로그인 시 자동 실행', language: '표시 언어', quit: '종료',
    count: (name, count) => `${name} ${count}건`,
    last: (time, labels) => `최근 완료 ${time} · ${labels}`,
    completed: labels => `${labels} 답변 완료`, notice: '새 답변을 확인해 주세요.',
  },
  en: {
    usage: 'Usage · 5h / 7d', tooltip: 'Agent usage · 5h / 7d',
    missing: 'CLI not installed', unavailable: 'Installed · usage unavailable', checking: 'Checking usage', disconnected: 'Connection lost',
    interval: minutes => `Checks usage every ${englishMinutes(minutes)}`,
    checked: (time, minutes) => `Last checked ${time} · every ${englishMinutes(minutes)}`,
    refreshInterval: 'Usage refresh interval', minutes: englishMinutes,
    refresh: 'Refresh now', mini: 'Mini widget', dashboard: 'Open dashboard', notifications: 'Completion alerts',
    startup: 'Launch at login', language: 'Language', quit: 'Quit',
    count: (name, count) => `${name} (${count})`,
    last: (time, labels) => `Last completed ${time} · ${labels}`,
    completed: labels => `${labels} finished`, notice: 'Open the agent to review the latest reply.',
  },
};
const dashboard = app.isPackaged ? path.join(process.resourcesPath, 'dashboard') : path.join(__dirname, '..');
const python = app.isPackaged
  ? path.join(process.resourcesPath, 'python', ...(WINDOWS ? ['python.exe'] : ['bin', 'python3']))
  : (process.env.AI_USAGE_TRAY_PYTHON || (WINDOWS ? 'python.exe' : 'python3'));

let tray;
let child;
let starting;
let origin;
let previousPort = '0';
let usage;
let refreshPromise;
let polling = false;
let stopping = false;
let connectionLost = false;
let notifications = true;
let lastCompletion;
let currentNotification;
let usageTimer;
let usageRefreshMinutes = DEFAULT_USAGE_REFRESH_MINUTES;
let completionTimer;
let miniWindow;
let miniVisible = true;
let miniLanguage;
let miniCompact = false;
const pendingCompletions = new Set();
const observeQuotaResets = createQuotaResetTracker();
const pendingQuotaResets = new Map();
let resetNoticeId = 0;
const providerIcons = new Map();

function cliEnvironment() {
  if (!MAC) return process.env;
  // Finder launches outside the interactive shell, so include the standard CLI install locations.
  const home = os.homedir();
  const nvm = path.join(process.env.NVM_DIR || path.join(home, '.nvm'), 'versions', 'node');
  let nvmBins = [];
  try {
    nvmBins = fs.readdirSync(nvm, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^v\d+\.\d+\.\d+$/.test(entry.name))
      .map(entry => entry.name)
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map(version => path.join(nvm, version, 'bin'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(error.message);
  }
  const paths = [process.env.PATH, process.env.NVM_BIN, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin',
    ...nvmBins,
    ...['.local/bin', '.npm-global/bin', '.npm/bin', '.volta/bin', '.bun/bin'].map(dir => path.join(home, dir))];
  return { ...process.env, PATH: paths.filter(Boolean).join(path.delimiter) };
}

function startBackend() {
  const cacheDirectory = app.getPath('userData');
  fs.mkdirSync(cacheDirectory, { recursive: true });
  return new Promise((resolve, reject) => {
    const processHandle = spawn(python, ['-I', '-B', path.join(dashboard, 'server.py'), '--port', previousPort,
      '--watch-parent', '--cache', path.join(cacheDirectory, 'usage-cache.json')], {
      cwd: cacheDirectory, env: { ...cliEnvironment(), AI_USAGE_TRAY_TOKEN: dashboardToken },
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    child = processHandle;
    const timer = setTimeout(() => {
      processHandle.kill();
      reject(new Error('Dashboard startup timed out'));
    }, 15000);
    processHandle.on('error', reject);
    processHandle.stdin.on('error', () => {});
    processHandle.stderr.on('data', data => process.stderr.write(data));
    processHandle.once('close', (code) => {
      clearTimeout(timer);
      if (child === processHandle) {
        child = undefined;
        origin = undefined;
      }
      reject(new Error(`Dashboard exited (${code})`));
    });
    readline.createInterface({ input: processHandle.stdout }).on('line', line => {
      const match = /^AI usage dashboard  (http:\/\/127\.0\.0\.1:\d+)\//.exec(line);
      if (!match) return;
      clearTimeout(timer);
      origin = match[1];
      previousPort = new URL(origin).port;
      resolve(origin);
    });
  });
}

function backend() {
  if (origin) return Promise.resolve(origin);
  if (!starting) starting = startBackend().finally(() => { starting = undefined; });
  return starting;
}

async function getJson(base, route, options = {}) {
  const response = await fetch(`${base}${route}`, { ...options, signal: AbortSignal.timeout(options.method === 'POST' ? 135000 : 4000) });
  if (!response.ok) throw new Error(`Dashboard returned HTTP ${response.status}`);
  return response.json();
}

function quota(key, label) {
  return usage?.providers?.[key]?.windows.find(row => row.label === label)?.usedPercent;
}

function reading(key, label) {
  const value = quota(key, label);
  if (value == null) return '—';
  const saved = connectionLost || usage.providers[key].status === 'saved';
  return `${saved ? '~' : ''}${Math.round(value)}%`;
}

function preferencesPath() {
  return path.join(app.getPath('userData'), 'tray-preferences.json');
}

function savePreferences() {
  try {
    const preferences = {
      miniVisible, miniLanguage, miniCompact, usageRefreshMinutes, notifications,
      pendingCompletions: [...pendingCompletions],
    };
    const file = preferencesPath();
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(preferences), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
  } catch (error) {
    console.error(error.message);
  }
}

function sendPendingCompletions() {
  miniWindow?.webContents.send('usage-mini:pending', [...pendingCompletions]);
}

function sendQuotaResetNotice() {
  if (!miniWindow?.isVisible() || !pendingQuotaResets.size) return;
  const notices = [...pendingQuotaResets].map(([provider, periods]) => ({ provider, periods: [...periods] }));
  miniWindow.webContents.send('usage-mini:quota-resets', resetNoticeId, notices);
}

function updateQuotaResetNotice(snapshot) {
  const resets = observeQuotaResets(snapshot);
  if (!resets.length) return;
  for (const { provider, period } of resets) {
    if (!pendingQuotaResets.has(provider)) pendingQuotaResets.set(provider, new Set());
    pendingQuotaResets.get(provider).add(period);
  }
  resetNoticeId++;
  sendQuotaResetNotice();
}

function setTrayLanguage(language) {
  if (language === miniLanguage) return;
  miniLanguage = language;
  savePreferences();
  miniWindow?.webContents.send('usage-mini:language', language);
  renderTray();
}

function savePendingCompletions() {
  savePreferences();
  sendPendingCompletions();
}

async function openDesktopAgent(provider) {
  try {
    const args = ['-I', '-B', path.join(dashboard, 'desktop_agents.py'), provider];
    if (WINDOWS) {
      const handle = miniWindow.getNativeWindowHandle();
      args.push(String(handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()));
    }
    const { stdout } = await runFile(python, args, { windowsHide: true, timeout: 30000 });
    const result = stdout.trim();
    if (result === 'foreground' && pendingCompletions.delete(provider)) savePendingCompletions();
    return result;
  } catch (error) {
    console.error(error.message);
    return 'blocked';
  }
}

function miniHeight() {
  return miniCompact ? MINI_HEIGHT.compact : MINI_HEIGHT.full;
}

function resizeMini() {
  const bounds = miniWindow.getBounds();
  const height = miniHeight();
  if (height === bounds.height) return;
  const area = screen.getDisplayMatching(bounds).workArea;
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  miniWindow.setBounds({ ...bounds, height, y });
}

function loginOptions() {
  return WINDOWS ? { name: NAME, path: process.execPath, args: [] } : {};
}

function launchAtLogin() {
  if (!(MAC || WINDOWS) || !app.isPackaged) return false;
  try {
    const settings = app.getLoginItemSettings(loginOptions());
    return WINDOWS ? settings.executableWillLaunchAtLogin : settings.openAtLogin;
  } catch (error) {
    console.error(error.message);
    return false;
  }
}

async function setMiniVisible(visible, save = true) {
  miniVisible = visible;
  if (save) savePreferences();
  renderTray();
  if (!visible) {
    miniWindow?.hide();
    return;
  }

  try {
    const base = await backend();
    if (!miniVisible || stopping) return;
    if (!miniWindow) {
      const { x, y, width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const mini = { width: MINI_WIDTH, height: miniHeight() };
      const bounds = { ...mini,
        x: Math.max(x, x + width - mini.width - 18),
        y: Math.max(y, y + height - mini.height - 18) };
      miniWindow = new BrowserWindow({ ...bounds, show: false, skipTaskbar: true, frame: false,
        hasShadow: true, backgroundColor: '#141a22', alwaysOnTop: true, resizable: false,
        maximizable: false, fullscreenable: false,
        webPreferences: { preload: path.join(__dirname, 'mini-preload.js'), contextIsolation: true, sandbox: true } });
      miniWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      miniWindow.webContents.on('will-navigate', event => event.preventDefault());
      miniWindow.webContents.on('did-finish-load', () => {
        miniWindow.webContents.send('usage-mini:language', miniLanguage);
        sendPendingCompletions();
      });
      miniWindow.on('close', event => {
        if (stopping) return;
        event.preventDefault();
        void setMiniVisible(false);
      });
      miniWindow.on('closed', () => { miniWindow = undefined; });
    }
    const url = `${base}/mini`;
    if (miniWindow.webContents.getURL().split('#', 1)[0] !== url) {
      const settings = new URLSearchParams({ lang: miniLanguage, compact: miniCompact ? '1' : '0' });
      await miniWindow.loadURL(`${url}#${settings}`);
    }
    if (miniVisible && !stopping) {
      miniWindow.showInactive();
      sendQuotaResetNotice();
    }
  } catch (error) {
    console.error(error.message);
  }
}

function renderTray() {
  if (!tray || stopping) return;
  const text = trayCopy[miniLanguage];
  const dateFormat = dateFormats[miniLanguage];
  const rows = PROVIDERS.map(({ key, name }) => {
    const status = usage?.providers?.[key]?.status;
    if (status === 'missing') return `${name}  ${text.missing}`;
    if (status === 'unavailable') return `${name}  ${text.unavailable}`;
    return `${name}  ${reading(key, '5시간')} / ${reading(key, '7일')}`;
  });
  tray.setToolTip([text.tooltip, ...rows].join('\n'));
  if (MAC) tray.setTitle(PROVIDERS.map(({ key, short }) => `${short} ${reading(key, '5시간')}`).join('  '), { fontType: 'monospacedDigit' });

  const status = refreshPromise ? text.checking : connectionLost ? text.disconnected :
    usage?.checkedAt ? text.checked(dateFormat.format(usage.checkedAt * 1000), usageRefreshMinutes) :
      text.interval(usageRefreshMinutes);
  const items = [{ label: text.usage, enabled: false },
    ...rows.map((label, i) => ({ label, icon: providerIcons.get(PROVIDERS[i].key), enabled: false })),
    { label: status, enabled: false },
    { type: 'separator' },
    { label: text.refresh, enabled: !refreshPromise, click: refresh },
    { label: text.refreshInterval, submenu: USAGE_REFRESH_OPTIONS.map(minutes => ({
      label: text.minutes(minutes), type: 'radio', checked: minutes === usageRefreshMinutes,
      click: () => setUsageRefreshMinutes(minutes),
    })) },
    { label: text.mini, type: 'checkbox', checked: miniVisible, click: item => setMiniVisible(item.checked) },
    { label: text.dashboard, click: openDashboard },
    { label: text.language, submenu: [
      { label: '한국어', type: 'radio', checked: miniLanguage === 'ko', click: () => setTrayLanguage('ko') },
      { label: 'English', type: 'radio', checked: miniLanguage === 'en', click: () => setTrayLanguage('en') },
    ] },
    { label: text.notifications, type: 'checkbox', checked: notifications, click: item => {
      notifications = item.checked;
      savePreferences();
    } },
    { label: text.startup, type: 'checkbox', checked: launchAtLogin(),
      enabled: app.isPackaged && (MAC || WINDOWS), click: item => {
        try { app.setLoginItemSettings({ ...loginOptions(), openAtLogin: item.checked }); }
        catch (error) { console.error(error.message); }
        renderTray();
      } },
  ];
  if (lastCompletion) {
    const { time, counts } = lastCompletion;
    items.push({ label: text.last(dateFormat.format(time), completionLabels(counts, text)), enabled: false });
  }
  items.push({ type: 'separator' }, { label: text.quit, click: () => app.quit() });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function scheduleUsageRefresh() {
  clearInterval(usageTimer);
  usageTimer = setInterval(refresh, usageRefreshMinutes * 60_000);
}

function setUsageRefreshMinutes(minutes) {
  if (minutes === usageRefreshMinutes) return;
  usageRefreshMinutes = minutes;
  scheduleUsageRefresh();
  savePreferences();
  renderTray();
}

function refresh() {
  if (refreshPromise || stopping) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const base = await backend();
      if (!usage) {
        usage = await getJson(base, '/api/usage');
        renderTray();
      }
      usage = await getJson(base, '/api/refresh', { method: 'POST', headers: { 'X-Dashboard-Refresh': '1' } });
      updateQuotaResetNotice(usage);
      connectionLost = false;
    } catch (error) {
      connectionLost = true;
      console.error(error.message);
    }
  })().finally(() => { refreshPromise = undefined; renderTray(); });
  renderTray();
  return refreshPromise;
}

async function openDashboard() {
  try {
    await shell.openExternal(`${await backend()}/#lang=${miniLanguage}`);
  } catch (error) {
    connectionLost = true;
    console.error(error.message);
    renderTray();
  }
}

function completionLabels(counts, text) {
  return PROVIDERS.filter(({ key }) => counts[key] > 0)
    .map(({ key, name }) => counts[key] > 1 ? text.count(name, counts[key]) : name).join(', ');
}

function showCompletions(counts) {
  const finished = PROVIDERS.find(({ key }) => counts[key] > 0);
  if (!finished) return;
  const text = trayCopy[miniLanguage];
  lastCompletion = { time: Date.now(), counts };
  renderTray();
  if (!notifications) return;
  const title = text.completed(completionLabels(counts, text));
  const body = text.notice;
  if (WINDOWS) {
    tray.displayBalloon({ title, content: body, iconType: 'info', largeIcon: false, noSound: true, respectQuietTime: true });
  } else if (Notification.isSupported()) {
    currentNotification = new Notification({ title, body, icon: providerIcons.get(finished.key) });
    currentNotification.on('click', openDashboard);
    currentNotification.on('failed', (_event, error) => console.error('Notification:', error));
    currentNotification.show();
  }
}

async function pollCompletions() {
  if (stopping || polling) return;
  polling = true;
  try {
    if (miniVisible && miniWindow && miniWindow.webContents.getURL().split('#', 1)[0] !== `${origin}/mini`) {
      await setMiniVisible(true, false);
    }
    if (!origin) return;
    const headers = {
      'X-Usage-Tray-Token': dashboardToken, 'X-Dashboard-Pending': pendingCompletions.size ? '1' : '0',
    };
    const { counts, foreground, usageCheckedAt } = await getJson(origin, '/api/completions', { headers });
    if (stopping) return;
    let changed = pendingCompletions.delete(foreground);
    for (const { key } of PROVIDERS) {
      if (counts[key] > 0 && key !== foreground && !pendingCompletions.has(key)) {
        pendingCompletions.add(key);
        changed = true;
      }
    }
    if (changed) savePendingCompletions();
    showCompletions(counts);
    if (!refreshPromise && usageCheckedAt && usageCheckedAt !== usage?.checkedAt) {
      const snapshot = await getJson(origin, '/api/usage');
      if (!refreshPromise && snapshot.checkedAt > (usage?.checkedAt ?? 0)) {
        usage = snapshot;
        updateQuotaResetNotice(usage);
        connectionLost = false;
        renderTray();
      }
    }
  } catch (error) {
    console.error(error.message);
  } finally {
    polling = false;
  }
}

app.setName(NAME);
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => setMiniVisible(true));
  app.on('window-all-closed', () => {});
  app.whenReady().then(() => {
    if (MAC) app.dock?.hide();
    miniLanguage = app.getLocale().toLowerCase().startsWith('ko') ? 'ko' : 'en';
    try {
      const preferences = JSON.parse(fs.readFileSync(preferencesPath(), 'utf8'));
      miniVisible = preferences.miniVisible !== false;
      miniCompact = preferences.miniCompact === true;
      notifications = preferences.notifications !== false;
      if (preferences.miniLanguage === 'ko' || preferences.miniLanguage === 'en') miniLanguage = preferences.miniLanguage;
      if (USAGE_REFRESH_OPTIONS.includes(preferences.usageRefreshMinutes)) {
        usageRefreshMinutes = preferences.usageRefreshMinutes;
      }
      if (Array.isArray(preferences.pendingCompletions)) {
        for (const key of preferences.pendingCompletions) {
          if (providerKeys.has(key)) pendingCompletions.add(key);
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(error.message);
    }
    ipcMain.on('usage-mini:preferences', (event, compact) => {
      if (event.sender !== miniWindow?.webContents || typeof compact !== 'boolean') return;
      miniCompact = compact;
      savePreferences();
      resizeMini();
    });
    ipcMain.on('usage-mini:dashboard', event => {
      if (event.sender === miniWindow?.webContents) void openDashboard();
    });
    ipcMain.handle('usage-mini:activity', async event => {
      if (event.sender !== miniWindow?.webContents || !origin) return null;
      return getJson(origin, '/api/activity', { headers: { 'X-Usage-Tray-Token': dashboardToken } });
    });
    ipcMain.on('usage-mini:reset-notice-dismissed', (event, noticeId) => {
      if (event.sender === miniWindow?.webContents && noticeId === resetNoticeId) pendingQuotaResets.clear();
    });
    ipcMain.handle('usage-mini:open-agent', (event, provider) => {
      if (event.sender !== miniWindow?.webContents || !providerKeys.has(provider)) return 'blocked';
      if (WINDOWS && !miniWindow.isFocused()) miniWindow.focus();
      return openDesktopAgent(provider);
    });
    for (const { key } of PROVIDERS) {
      const localIcon = path.join(dashboard, 'local-assets', 'icons', `${key}.png`);
      const file = fs.existsSync(localIcon) ? localIcon : path.join(dashboard, 'icons', `${key}.png`);
      providerIcons.set(key, nativeImage.createFromPath(file).resize({ width: 20, height: 20 }));
    }
    const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'app-icon.png'));
    tray = new Tray(icon.resize({ width: 20, height: 20, quality: 'best' }));
    if (WINDOWS) {
      tray.on('click', () => tray.popUpContextMenu());
      tray.on('balloon-click', openDashboard);
    }
    scheduleUsageRefresh();
    completionTimer = setInterval(pollCompletions, COMPLETION_INTERVAL);
    powerMonitor.on('resume', refresh);
    refresh();
    if (miniVisible) void setMiniVisible(true, false);
  });
  app.on('before-quit', event => {
    if (stopping) return;
    stopping = true;
    clearInterval(usageTimer);
    clearInterval(completionTimer);
    const backendProcess = child;
    if (!backendProcess?.pid || backendProcess.exitCode !== null || backendProcess.signalCode !== null) return;
    event.preventDefault();
    const deadline = setTimeout(() => backendProcess.kill(), 2500);
    backendProcess.once('exit', () => {
      clearTimeout(deadline);
      app.quit();
    });
    backendProcess.stdin.end();
  });
}
