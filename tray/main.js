const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, powerMonitor, screen, shell } = require('electron');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { createQuotaResetTracker, quotaLabel, quotaSlots } = require('./quota-resets');
const { checkForUpdate, downloadUpdate, hasDiskSpace, verifyInstaller } = require('./updates');

const NAME = 'AI Usage Tray';
const USAGE_REFRESH_OPTIONS = [1, 3, 5, 10];
const DEFAULT_USAGE_REFRESH_MINUTES = 5;
const CHRISTMAS_THEMES = ['auto', 'on', 'off'];
const PET_MODES = ['off', 'rabbit', 'cat'];
const PET_SIZE = 128;
const PET_AUTONOMOUS_ACTIONS = [
  { action: 'walk', weight: 0.30 },
  { action: 'look', weight: 0.20 },
  { action: 'groom', weight: 0.18 },
  { action: 'play', weight: 0.16 },
  { action: 'sleep', weight: 0.16 },
];
const COMPLETION_INTERVAL = 5000;
const UPDATE_CHECK_INTERVAL = 60 * 60_000;
const MINI_WIDTH = 270;
const MINI_HEIGHT = { full: 388, compact: 230 };
const MINI_SNAP_DISTANCE = 20;
const MAC = process.platform === 'darwin';
const WINDOWS = process.platform === 'win32';
const PROVIDERS = [
  { key: 'claude', name: 'Claude Code', short: 'Cl' },
  { key: 'codex', name: 'Codex', short: 'Cx' },
  { key: 'agy', name: 'Antigravity', short: 'Ag' },
];
const providerKeys = new Set(PROVIDERS.map(provider => provider.key));
const dashboardToken = randomBytes(32).toString('hex');
const completionSince = String(Date.now() / 1000);
const dateFormats = Object.fromEntries(['ko', 'en'].map(language =>
  [language, new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' })]));
const englishMinutes = value => `${value} ${value === 1 ? 'minute' : 'minutes'}`;
const trayCopy = {
  ko: {
    usage: '사용률 · 5시간 / 7일', tooltip: '에이전트 사용량 · 5시간 / 7일',
    missing: 'CLI 미설치', unavailable: '설치됨 · 조회 불가', auth: '로그인 필요', checking: '사용량 확인 중', disconnected: '조회 연결 끊김',
    interval: minutes => `${minutes}분마다 사용량 확인`, checked: (time, minutes) => `최근 조회 ${time} · ${minutes}분마다`,
    refreshInterval: '한도 조회 간격', minutes: value => `${value}분`,
    refresh: '지금 새로고침', mini: '미니 위젯', dashboard: '대시보드 열기', notifications: '완료 알림',
    startup: '로그인 시 자동 실행', language: '표시 언어', quit: '종료',
    christmas: '크리스마스 테마', christmasModes: { auto: '자동 (12월 1~25일)', on: '항상 켜기', off: '끄기' },
    pet: '데스크톱 펫', petModes: { off: '끄기', rabbit: '흰색 아기 토끼', cat: '검은색 아기 고양이' },
    petBubble: {
      waiting: name => `${name} 대기중?`,
      done: name => `${name} 완료!`,
      charging: () => '한도 충전 ⚡',
      working: name => `${name} 작업중…`,
    },
    appVersion: version => `현재 버전 v${version}`,
    updateCheck: '앱 업데이트 확인', updateReady: tag => `앱 업데이트 ${tag}`, updateBusy: '업데이트 확인 또는 다운로드 중',
    updateDownloading: percent => `업데이트 다운로드 중 (${percent}%)`,
    updateVerifying: '설치본 검증 중...', updateInstalling: '설치 및 재시작 준비 중...',
    updateStartedBody: tag => `${tag} 업데이트를 다운로드하고 있습니다. 완료되면 자동으로 재시작됩니다.`,
    updateCurrent: '최신 버전을 사용 중입니다.', updateInstall: '다운로드 및 설치', updateCancel: '나중에',
    updatePrompt: '설치가 완료되면 AI Usage Tray가 다시 열립니다.', updateError: '업데이트를 진행하지 못했습니다.',
    updateManual: 'GitHub에서 보기', updateUnsigned: '이 설치본은 앱에서 게시자 서명을 확인할 수 없습니다. GitHub 릴리스 페이지에서 직접 설치할 수 있습니다.',
    updateVersionMismatch: '다운로드한 설치본의 제품명 또는 버전 정보가 일치하지 않습니다. GitHub 릴리스 페이지에서 직접 확인해 주세요.',
    updateVerifyError: '설치본 검증을 완료하지 못했습니다(보안 정책 또는 시스템 환경 제한). GitHub 릴리스 페이지에서 직접 설치할 수 있습니다.',
    updateDiskSpace: '업데이트에 필요한 디스크 여유 공간(약 450MB)이 부족합니다. 공간을 확보한 뒤 다시 시도해 주세요.',
    count: (name, count) => `${name} ${count}건`,
    last: (time, labels) => `최근 완료 ${time} · ${labels}`,
    completed: labels => `${labels} 답변 완료`, notice: '새 답변을 확인해 주세요.',
  },
  en: {
    usage: 'Usage · 5h / 7d', tooltip: 'Agent usage · 5h / 7d',
    missing: 'CLI not installed', unavailable: 'Installed · usage unavailable', auth: 'Login required', checking: 'Checking usage', disconnected: 'Connection lost',
    interval: minutes => `Checks usage every ${englishMinutes(minutes)}`,
    checked: (time, minutes) => `Last checked ${time} · every ${englishMinutes(minutes)}`,
    refreshInterval: 'Usage refresh interval', minutes: englishMinutes,
    refresh: 'Refresh now', mini: 'Mini widget', dashboard: 'Open dashboard', notifications: 'Completion alerts',
    startup: 'Launch at login', language: 'Language', quit: 'Quit',
    christmas: 'Christmas theme', christmasModes: { auto: 'Automatic (December 1–25)', on: 'Always on', off: 'Off' },
    pet: 'Desktop pet', petModes: { off: 'Off', rabbit: 'Baby white rabbit', cat: 'Baby black cat' },
    petBubble: {
      waiting: name => `${name} waiting?`,
      done: name => `${name} done!`,
      charging: () => 'Quota reset ⚡',
      working: name => `${name} working…`,
    },
    appVersion: version => `Current version v${version}`,
    updateCheck: 'Check for app updates', updateReady: tag => `Update available · ${tag}`, updateBusy: 'Checking or downloading update',
    updateDownloading: percent => `Downloading update (${percent}%)`,
    updateVerifying: 'Verifying installer...', updateInstalling: 'Preparing install and restart...',
    updateStartedBody: tag => `Downloading ${tag}. AI Usage Tray will restart automatically when ready.`,
    updateCurrent: 'You have the latest version.', updateInstall: 'Download and install', updateCancel: 'Later',
    updatePrompt: 'AI Usage Tray will reopen after setup.', updateError: 'Could not complete the update.',
    updateManual: 'View on GitHub', updateUnsigned: 'The publisher signature could not be verified. You can install manually from the GitHub release page.',
    updateVersionMismatch: 'The downloaded installer version or product metadata did not match. Please verify on the GitHub release page.',
    updateVerifyError: 'Could not verify the downloaded installer due to system policy or environment restrictions. You can install manually from GitHub.',
    updateDiskSpace: 'Not enough free disk space (about 450 MB required) to download and back up the update.',
    count: (name, count) => `${name} (${count})`,
    last: (time, labels) => `Last completed ${time} · ${labels}`,
    completed: labels => `${labels} finished`, notice: 'Open the agent to review the latest reply.',
  },
};
const dashboard = app.isPackaged ? path.join(process.resourcesPath, 'dashboard') : path.join(__dirname, '..');
const python = app.isPackaged
  ? path.join(process.resourcesPath, 'python', ...(WINDOWS ? ['python.exe'] : ['bin', 'python3']))
  : (process.env.AI_USAGE_TRAY_PYTHON || (WINDOWS ? 'python.exe' : 'python3'));
const updateReadyFile = process.env.AI_USAGE_TRAY_UPDATE_READY;
delete process.env.AI_USAGE_TRAY_UPDATE_READY;

let tray;
let child;
let starting;
let origin;
let previousPort = '0';
let usage;
let refreshPromise;
let polling = false;
let stopping = false;
let waitingForBackend = false;
let connectionLost = false;
let notifications = true;
let lastCompletion;
let currentNotification;
let usageTimer;
let usageRefreshMinutes = DEFAULT_USAGE_REFRESH_MINUTES;
let completionTimer;
let updateTimer;
let initialUpdateTimer;
let updateInProgress = false;
let updateProgress = null;
let availableUpdate;
let miniWindow;
let miniVisible = true;
let miniLanguage;
let miniCompact = false;
let miniPos = null;
let miniSnapping = false;
let miniMoveTimer;
let christmasTheme = 'auto';
let petMode = 'rabbit';
let petWindow;
let petAttached = true;
let petOffsetX = 82;
let petCustomPos = null;
let petDragging = false;
let petFacing = 1;
let petAction = 'idle';
let petLastAction = 'idle';
let petActivityStreak = 0;
let petWalking = false;
let petWalkTargetX = null;
let petStrollTimer;
let petActionTimer;
let petTurnTimer;
let petStepTimer;
let petAgentState = 'idle';
let petTargetProvider = null;
let powerPaused = false;
const pendingCompletions = new Set();
const MAX_DELIVERED_COMPLETIONS = 500;
const deliveredCompletions = new Set();
let completionAcknowledgments = [];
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
      '--watch-parent', '--completion-since', completionSince, '--cache', path.join(cacheDirectory, 'usage-cache.json')], {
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

function reading(key, row) {
  const value = row?.usedPercent;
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
      miniVisible, miniLanguage, miniCompact, miniPos, christmasTheme, petMode, petAttached, petOffsetX, petCustomPos,
      usageRefreshMinutes, notifications,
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

function setChristmasTheme(theme) {
  if (theme === christmasTheme) return;
  christmasTheme = theme;
  savePreferences();
  miniWindow?.webContents.send('usage-mini:christmas-theme', theme);
  sendPetState();
  renderTray();
}

function isChristmasActive(now = new Date()) {
  return christmasTheme === 'on' || (christmasTheme === 'auto' && now.getMonth() === 11 && now.getDate() <= 25);
}

function stopPetWalk() {
  clearTimeout(petTurnTimer);
  petTurnTimer = undefined;
  clearInterval(petStepTimer);
  petStepTimer = undefined;
  petWalking = false;
  petWalkTargetX = null;
  if (petAction === 'walk') petAction = 'idle';
}

function stopPetTimers() {
  clearTimeout(petStrollTimer);
  petStrollTimer = undefined;
  clearTimeout(petActionTimer);
  petActionTimer = undefined;
  stopPetWalk();
  petAction = 'idle';
}

function raisePetWindow() {
  if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
  petWindow.setAlwaysOnTop(true, 'pop-up-menu');
  petWindow.moveTop();
}

function clampPetBounds(x, y) {
  const display = screen.getDisplayNearestPoint({ x: Math.round(x + PET_SIZE / 2), y: Math.round(y + PET_SIZE / 2) });
  const area = display.workArea;
  return {
    x: Math.max(area.x, Math.min(Math.round(x), area.x + area.width - PET_SIZE)),
    y: Math.max(area.y, Math.min(Math.round(y), area.y + area.height - PET_SIZE)),
    area,
  };
}

function petFootOverlap() {
  return petMode === 'rabbit' ? 18 : 12;
}

function petAnchorBounds() {
  if (petAttached && miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()) {
    const b = miniWindow.getBounds();
    const minX = b.x + 8;
    const maxX = Math.max(minX, b.x + b.width - PET_SIZE - 8);
    const x = Math.max(minX, Math.min(b.x + petOffsetX, maxX));
    const y = b.y - PET_SIZE + petFootOverlap();
    const clamped = clampPetBounds(x, y);
    return { x: clamped.x, y: clamped.y, minX, maxX };
  }
  if (!petAttached && petCustomPos && Number.isFinite(petCustomPos.x) && Number.isFinite(petCustomPos.y)) {
    const clamped = clampPetBounds(petCustomPos.x, petCustomPos.y);
    return {
      x: clamped.x, y: clamped.y,
      minX: Math.max(clamped.area.x, clamped.x - 80),
      maxX: Math.min(clamped.area.x + clamped.area.width - PET_SIZE, clamped.x + 80),
    };
  }
  const area = screen.getPrimaryDisplay().workArea;
  const x = area.x + area.width - PET_SIZE - 28;
  const y = area.y + area.height - PET_SIZE - 4;
  return { x, y, minX: Math.max(area.x, x - 120), maxX: area.x + area.width - PET_SIZE - 8 };
}

function syncPetPosition() {
  if (!petWindow || petWindow.isDestroyed() || petDragging) return;
  const { x, y } = petAnchorBounds();
  petWindow.setBounds({ x, y, width: PET_SIZE, height: PET_SIZE });
  raisePetWindow();
}

function petBubbleFor(effectiveState, text) {
  if (effectiveState === 'waiting' || effectiveState === 'done' || effectiveState === 'charging' || effectiveState === 'working') {
    const provider = PROVIDERS.find(p => p.key === petTargetProvider);
    const shortName = provider ? provider.name.split(' ')[0] : 'AI';
    const formatter = text.petBubble?.[effectiveState];
    return { bubble: formatter ? formatter(shortName) : '', bubbleTone: effectiveState };
  }
  if (effectiveState === 'sleep') return { bubble: 'zZz', bubbleTone: 'sleep' };
  if (effectiveState === 'play') return { bubble: '♪', bubbleTone: '' };
  if (effectiveState === 'groom') return { bubble: '✨', bubbleTone: '' };
  if (effectiveState === 'look') return { bubble: '?', bubbleTone: '' };
  return { bubble: '', bubbleTone: '' };
}

function sendPetState() {
  if (!petWindow || petWindow.isDestroyed() || petMode === 'off') return;
  const text = trayCopy[miniLanguage];
  const petName = text.petModes[petMode] || text.pet;
  const effectiveState = petAgentState !== 'idle' ? petAgentState : petAction;
  const { bubble, bubbleTone } = petBubbleFor(effectiveState, text);
  petWindow.webContents.send('usage-pet:state', {
    kind: petMode,
    state: effectiveState,
    facing: petFacing,
    paused: powerPaused,
    bubble,
    bubbleTone,
    title: petTargetProvider
      ? `${petName} · ${PROVIDERS.find(p => p.key === petTargetProvider)?.name ?? petTargetProvider}`
      : petName,
  });
}

function updatePetActivity(activityData) {
  const activity = activityData || {};
  const waiting = PROVIDERS.find(({ key }) => activity[key]?.state === 'waiting')?.key;
  const charged = [...pendingQuotaResets.keys()].find(key => providerKeys.has(key));
  const working = PROVIDERS.find(({ key }) => activity[key]?.state === 'working')?.key;
  const done = PROVIDERS.find(({ key }) => pendingCompletions.has(key))?.key;
  petTargetProvider = waiting ?? charged ?? working ?? done ?? null;
  const nextAgentState = waiting ? 'waiting' : charged ? 'charging' : working ? 'working' : done ? 'done' : 'idle';
  const wasBusy = petAgentState !== 'idle';
  petAgentState = nextAgentState;
  if (petAgentState !== 'idle' && petAction !== 'idle') {
    clearTimeout(petActionTimer);
    petActionTimer = undefined;
    stopPetWalk();
    petAction = 'idle';
  }
  sendPetState();
  if (wasBusy && petAgentState === 'idle') schedulePetStroll();
}

function pickPetAction(canWalk) {
  const weighted = PET_AUTONOMOUS_ACTIONS
    .filter(item => (canWalk || item.action !== 'walk') && item.action !== petLastAction)
    .map(item => {
      let weight = item.weight;
      if (petActivityStreak >= 3 && (item.action === 'sleep' || item.action === 'groom')) weight *= 2.1;
      if (petActivityStreak === 0 && item.action === 'sleep') weight *= 0.45;
      return { action: item.action, weight };
    });
  const candidates = weighted.length ? weighted : PET_AUTONOMOUS_ACTIONS.filter(item => canWalk || item.action !== 'walk');
  const total = candidates.reduce((sum, item) => sum + item.weight, 0);
  let r = Math.random() * total;
  for (const item of candidates) {
    r -= item.weight;
    if (r <= 0) return item.action;
  }
  return candidates[0]?.action || 'look';
}

function schedulePetStroll() {
  clearTimeout(petStrollTimer);
  petStrollTimer = undefined;
  if (stopping || powerPaused || petMode === 'off' || !petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
  const delay = 4500 + Math.floor(Math.random() * 4000);
  petStrollTimer = setTimeout(() => {
    if (stopping || powerPaused || petDragging || petMode === 'off' || !petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
    if (petAgentState !== 'idle') {
      schedulePetStroll();
      return;
    }
    const anchor = petAnchorBounds();
    const span = anchor.maxX - anchor.minX;
    const chosen = pickPetAction(span >= 28);
    petLastAction = chosen;
    petActivityStreak = (chosen === 'sleep' || chosen === 'groom') ? 0 : petActivityStreak + 1;

    if (chosen !== 'walk') {
      petAction = chosen;
      sendPetState();
      clearTimeout(petActionTimer);
      const holdMs = chosen === 'sleep' ? 8500 + Math.floor(Math.random() * 5500) : 3900;
      petActionTimer = setTimeout(() => {
        petActionTimer = undefined;
        if (petAction === chosen) petAction = 'idle';
        sendPetState();
        schedulePetStroll();
      }, holdMs);
      return;
    }

    const currentX = petWindow.getBounds().x;
    const minStep = Math.min(36, Math.floor(span * 0.45));
    const maxStep = Math.min(116, span);
    const goRight = currentX - anchor.minX < minStep
      ? true
      : anchor.maxX - currentX < minStep
        ? false
        : Math.random() < 0.5;
    const distance = Math.round(minStep + Math.random() * Math.max(1, maxStep - minStep));
    const rawTarget = goRight ? currentX + distance : currentX - distance;
    const targetX = Math.max(anchor.minX, Math.min(anchor.maxX, rawTarget));
    if (Math.abs(targetX - currentX) < 12) {
      petAction = 'look';
      sendPetState();
      clearTimeout(petActionTimer);
      petActionTimer = setTimeout(() => {
        petActionTimer = undefined;
        petAction = 'idle';
        sendPetState();
        schedulePetStroll();
      }, 3900);
      return;
    }

    const nextFacing = targetX >= currentX ? 1 : -1;
    const needsTurn = nextFacing !== petFacing;
    petFacing = nextFacing;
    petWalking = true;
    petWalkTargetX = targetX;

    const beginSteps = () => {
      if (stopping || powerPaused || petDragging || petAgentState !== 'idle' || !petWindow || petWindow.isDestroyed()) {
        stopPetWalk();
        sendPetState();
        schedulePetStroll();
        return;
      }
      petAction = 'walk';
      sendPetState();
      clearInterval(petStepTimer);
      petStepTimer = setInterval(() => {
        if (stopping || powerPaused || petDragging || petAgentState !== 'idle' || !petWindow || petWindow.isDestroyed()) {
          stopPetWalk();
          sendPetState();
          schedulePetStroll();
          return;
        }
        const b = petWindow.getBounds();
        const diff = petWalkTargetX - b.x;
        if (Math.abs(diff) <= 2) {
          const nextX = petWalkTargetX;
          petWindow.setBounds({ x: nextX, y: b.y, width: PET_SIZE, height: PET_SIZE });
          if (petAttached && miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()) {
            petOffsetX = nextX - miniWindow.getBounds().x;
          } else if (!petAttached) {
            petCustomPos = { x: nextX, y: b.y };
          }
          stopPetWalk();
          sendPetState();
          schedulePetStroll();
          return;
        }
        const step = diff > 0 ? 2 : -2;
        const nextX = b.x + step;
        petWindow.setBounds({ x: nextX, y: b.y, width: PET_SIZE, height: PET_SIZE });
        if (petAttached && miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()) {
          petOffsetX = nextX - miniWindow.getBounds().x;
        }
      }, 40);
    };

    if (needsTurn) {
      // Turn smoothly first before starting forward steps
      sendPetState();
      clearTimeout(petTurnTimer);
      petTurnTimer = setTimeout(() => {
        petTurnTimer = undefined;
        beginSteps();
      }, 190);
    } else {
      beginSteps();
    }
  }, delay);
}

async function setPetMode(mode, save = true) {
  if (!PET_MODES.includes(mode)) return;
  petMode = mode;
  if (save) savePreferences();
  renderTray();
  if (mode === 'off') {
    stopPetTimers();
    if (petWindow && !petWindow.isDestroyed()) petWindow.hide();
    return;
  }
  try {
    const base = await backend();
    if (petMode === 'off' || stopping) return;
    if (!petWindow || petWindow.isDestroyed()) {
      const { x, y } = petAnchorBounds();
      petWindow = new BrowserWindow({
        x, y, width: PET_SIZE, height: PET_SIZE,
        show: false, transparent: true, frame: false, hasShadow: false,
        alwaysOnTop: true, skipTaskbar: true, resizable: false,
        maximizable: false, minimizable: false, fullscreenable: false, focusable: false,
        webPreferences: { preload: path.join(__dirname, 'pet-preload.js'), contextIsolation: true, sandbox: true },
      });
      petWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      petWindow.webContents.on('will-navigate', event => event.preventDefault());
      petWindow.webContents.on('did-finish-load', () => {
        sendPetState();
        schedulePetStroll();
      });
      petWindow.on('closed', () => {
        stopPetTimers();
        petWindow = undefined;
      });
    }
    const url = `${base}/pet`;
    if (petWindow.webContents.getURL().split('#', 1)[0] !== url) {
      await petWindow.loadURL(`${url}#kind=${petMode}`);
    }
    if (petMode !== 'off' && !stopping) {
      syncPetPosition();
      petWindow.showInactive();
      raisePetWindow();
      sendPetState();
      schedulePetStroll();
    }
  } catch (error) {
    console.error('Desktop pet:', error.message);
  }
}

function savePendingCompletions() {
  savePreferences();
  sendPendingCompletions();
}

async function openDesktopAgent(provider) {
  try {
    const base = await backend();
    const payload = { provider };
    if (WINDOWS && miniWindow && !miniWindow.isDestroyed()) {
      const handle = miniWindow.getNativeWindowHandle();
      payload.source = Number(handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE());
    }
    const response = await fetch(`${base}/api/focus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Usage-Tray-Token': dashboardToken },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`Focus returned HTTP ${response.status}`);
    const { result } = await response.json();
    if (result === 'foreground' && pendingCompletions.delete(provider)) savePendingCompletions();
    return result || 'blocked';
  } catch (error) {
    console.error(error.message);
    return 'blocked';
  }
}

function miniHeight() {
  return miniCompact ? MINI_HEIGHT.compact : MINI_HEIGHT.full;
}

function snapMiniBounds(bounds, area) {
  const minX = area.x;
  const maxX = Math.max(minX, area.x + area.width - bounds.width);
  const minY = area.y;
  const maxY = Math.max(minY, area.y + area.height - bounds.height);

  let x = bounds.x;
  let y = bounds.y;

  if (Math.abs(x - minX) <= MINI_SNAP_DISTANCE) x = minX;
  else if (Math.abs(maxX - x) <= MINI_SNAP_DISTANCE) x = maxX;
  else x = Math.max(minX, Math.min(x, maxX));

  if (Math.abs(y - minY) <= MINI_SNAP_DISTANCE) y = minY;
  else if (Math.abs(maxY - y) <= MINI_SNAP_DISTANCE) y = maxY;
  else y = Math.max(minY, Math.min(y, maxY));

  return { x: Math.round(x), y: Math.round(y), width: bounds.width, height: bounds.height };
}

function snapMiniWindow() {
  clearTimeout(miniMoveTimer);
  miniMoveTimer = undefined;
  if (!miniWindow || miniWindow.isDestroyed() || miniSnapping) return;
  const current = miniWindow.getBounds();
  const area = screen.getDisplayMatching(current).workArea;
  const snapped = snapMiniBounds(current, area);
  const changed = snapped.x !== current.x || snapped.y !== current.y;
  if (changed) {
    miniSnapping = true;
    try {
      miniWindow.setBounds(snapped);
    } finally {
      miniSnapping = false;
    }
  }
  const posChanged = !miniPos || miniPos.x !== snapped.x || miniPos.y !== snapped.y;
  miniPos = { x: snapped.x, y: snapped.y };
  if (petAttached && petMode !== 'off') syncPetPosition();
  if (posChanged) savePreferences();
}

function resizeMini() {
  const bounds = miniWindow.getBounds();
  const height = miniHeight();
  if (height === bounds.height) return;
  const area = screen.getDisplayMatching(bounds).workArea;
  const bottomAnchored = Math.abs((bounds.y + bounds.height) - (area.y + area.height)) <= 4;
  const rawY = bottomAnchored ? area.y + area.height - height : bounds.y;
  const y = Math.max(area.y, Math.min(rawY, area.y + area.height - height));
  miniSnapping = true;
  try {
    miniWindow.setBounds({ ...bounds, height, y });
  } finally {
    miniSnapping = false;
  }
  miniPos = { x: bounds.x, y };
  if (petAttached && petMode !== 'off') syncPetPosition();
  savePreferences();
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
      const mini = { width: MINI_WIDTH, height: miniHeight() };
      let bounds;
      if (miniPos && Number.isFinite(miniPos.x) && Number.isFinite(miniPos.y)) {
        const raw = { ...mini, x: miniPos.x, y: miniPos.y };
        bounds = snapMiniBounds(raw, screen.getDisplayMatching(raw).workArea);
      } else {
        const { x, y, width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
        bounds = { ...mini,
          x: Math.max(x, x + width - mini.width - 18),
          y: Math.max(y, y + height - mini.height - 18) };
      }
      miniWindow = new BrowserWindow({ ...bounds, show: false, skipTaskbar: true, frame: false,
        hasShadow: true, backgroundColor: '#141a22', alwaysOnTop: true, resizable: false,
        maximizable: false, fullscreenable: false,
        webPreferences: { preload: path.join(__dirname, 'mini-preload.js'), contextIsolation: true, sandbox: true } });
      miniWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      miniWindow.webContents.on('will-navigate', event => event.preventDefault());
      miniWindow.webContents.on('did-finish-load', () => {
        miniWindow.webContents.send('usage-mini:language', miniLanguage);
        miniWindow.webContents.send('usage-mini:christmas-theme', christmasTheme);
        miniWindow.webContents.send('usage-mini:power-paused', powerPaused);
        if (updateProgress) miniWindow.webContents.send('usage-mini:update-progress', updateProgress);
        sendPendingCompletions();
      });
      miniWindow.on('move', () => {
        if (petAttached && petMode !== 'off') syncPetPosition();
      });
      miniWindow.on('moved', () => {
        if (!miniSnapping) snapMiniWindow();
      });
      miniWindow.on('focus', () => {
        if (petMode !== 'off') raisePetWindow();
      });
      miniWindow.on('hide', () => {
        if (petAttached && petMode !== 'off') syncPetPosition();
      });
      miniWindow.on('show', () => {
        if (petAttached && petMode !== 'off') syncPetPosition();
        else if (petMode !== 'off') raisePetWindow();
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
      const settings = new URLSearchParams({ lang: miniLanguage, compact: miniCompact ? '1' : '0', christmas: christmasTheme });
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
    if (status === 'auth') return `${name}  ${text.auth}`;
    if (status === 'unavailable') return `${name}  ${text.unavailable}`;
    const slots = quotaSlots(usage?.providers[key]?.windows);
    if (slots.some((row, index) => row && row.label !== ['5시간', '7일'][index])) {
      return `${name}  ${slots.filter(Boolean).map(row =>
        `${quotaLabel(row.label, miniLanguage === 'en')} ${reading(key, row)}`).join(' / ')}`;
    }
    return `${name}  ${slots.map(row => reading(key, row)).join(' / ')}`;
  });
  tray.setToolTip([text.tooltip, ...rows, ...(availableUpdate ? [text.updateReady(availableUpdate.tag)] : [])].join('\n'));
  if (MAC) tray.setTitle(PROVIDERS.map(({ key, short }) => {
    const row = quotaSlots(usage?.providers[key]?.windows).find(Boolean);
    return `${short} ${reading(key, row)}${row && row.label !== '5시간' ? ` ${quotaLabel(row.label, true)}` : ''}`;
  }).join('  '), { fontType: 'monospacedDigit' });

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
    { label: text.christmas, submenu: CHRISTMAS_THEMES.map(theme => ({
      label: text.christmasModes[theme], type: 'radio', checked: theme === christmasTheme,
      click: () => setChristmasTheme(theme),
    })) },
    { label: text.pet, submenu: PET_MODES.map(mode => ({
      label: text.petModes[mode], type: 'radio', checked: mode === petMode,
      click: () => void setPetMode(mode),
    })) },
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
  items.push({ type: 'separator' }, { label: text.appVersion(app.getVersion()), enabled: false });
  if (supportsUpdate()) {
    if (updateInProgress || availableUpdate) {
      const updateStatus = updateProgress?.stage === 'downloading'
        ? text.updateDownloading(updateProgress.percent ?? 0)
        : updateProgress?.stage === 'verifying' ? text.updateVerifying
          : updateProgress?.stage === 'installing' ? text.updateInstalling
            : updateInProgress ? text.updateBusy : text.updateReady(availableUpdate.tag);
      items.push({ label: updateStatus, enabled: false });
    }
    items.push({ label: text.updateCheck, enabled: !updateInProgress, click: () => checkUpdates(true) });
  }
  items.push({ type: 'separator' }, { label: text.quit, click: () => app.quit() });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function supportsUpdate() {
  return WINDOWS && process.arch === 'x64' && app.isPackaged &&
    fs.existsSync(path.join(path.dirname(process.execPath), 'Uninstall.exe'));
}

function setUpdateProgress(next, refreshMenu = false) {
  updateProgress = next;
  miniWindow?.webContents.send('usage-mini:update-progress', updateProgress);
  if (refreshMenu) renderTray();
}

function setPowerPaused(paused) {
  if (paused === powerPaused) return;
  powerPaused = paused;
  miniWindow?.webContents.send('usage-mini:power-paused', powerPaused);
  if (powerPaused) stopPetTimers();
  else schedulePetStroll();
  sendPetState();
}

async function openManualUpdate(text, detail = text.updateUnsigned) {
  const choice = await dialog.showMessageBox({
    type: 'info', title: NAME, message: text.updateReady(availableUpdate.tag), detail,
    buttons: [text.updateManual, text.updateCancel], defaultId: 1, cancelId: 1,
  });
  if (choice.response === 0 && !stopping) await shell.openExternal(availableUpdate.release);
}

async function handOffUpdate(cache, installer, tag) {
  const worker = path.join(cache, 'worker');
  await fs.promises.rm(worker, { recursive: true, force: true });
  await fs.promises.mkdir(worker, { recursive: true });
  await fs.promises.cp(path.dirname(python), path.join(worker, 'python'), { recursive: true });
  const script = path.join(worker, 'update-worker.py');
  await fs.promises.copyFile(path.join(__dirname, 'update-worker.py'), script);
  if (stopping) return;
  await new Promise((resolve, reject) => {
    const setup = spawn(path.join(worker, 'python', 'python.exe'), ['-I', '-B', script, String(process.pid),
      installer, process.execPath, tag.replace(/^v/, ''), miniLanguage], {
      detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, cwd: worker,
    });
    const timer = setTimeout(() => fail(new Error('Update worker startup timed out')), 10_000);
    const fail = error => {
      clearTimeout(timer);
      setup.kill();
      reject(error);
    };
    setup.once('error', fail);
    const onExit = code => fail(new Error(`Update worker exited (${code})`));
    setup.once('exit', onExit);
    readline.createInterface({ input: setup.stdout }).once('line', line => {
      if (line !== 'ready') return fail(new Error('Update worker did not initialize'));
      clearTimeout(timer);
      setup.removeListener('exit', onExit);
      setup.stdout.destroy();
      setup.unref();
      resolve();
    });
  });
  app.quit();
}

async function checkUpdates(interactive = false) {
  if (stopping || updateInProgress || !supportsUpdate()) return;
  const text = trayCopy[miniLanguage];
  const cache = path.join(app.getPath('userData'), 'updates');
  updateInProgress = true;
  renderTray();
  try {
    availableUpdate = await checkForUpdate(app.getVersion());
    if (stopping || !interactive) return;
    if (!availableUpdate) {
      await dialog.showMessageBox({ type: 'info', title: NAME, message: text.updateCurrent });
      return;
    }
    const signer = (await fs.promises.readFile(path.join(__dirname, 'update-signer.txt'), 'utf8')
      .catch(error => { if (error.code !== 'ENOENT') throw error; return ''; })).trim().toLowerCase();
    const choice = await dialog.showMessageBox({
      type: 'question', title: NAME, message: text.updateReady(availableUpdate.tag), detail: text.updatePrompt,
      buttons: [text.updateInstall, text.updateCancel], defaultId: 1, cancelId: 1,
    });
    if (choice.response !== 0 || stopping) return;
    if (!await hasDiskSpace(cache)) {
      if (!stopping) await dialog.showMessageBox({ type: 'error', title: NAME, message: text.updateDiskSpace });
      return;
    }
    setUpdateProgress({ stage: 'downloading', tag: availableUpdate.tag, percent: 0 }, true);
    if (WINDOWS && !miniWindow?.isVisible()) {
      tray?.displayBalloon({
        title: text.updateReady(availableUpdate.tag), content: text.updateStartedBody(availableUpdate.tag),
        iconType: 'info', largeIcon: false, noSound: true, respectQuietTime: true,
      });
    }
    let lastMenuPercent = -10;
    const installer = await downloadUpdate(availableUpdate, cache, fetch, ({ percent }) => {
      if (stopping) return;
      const shouldRenderMenu = percent >= lastMenuPercent + 10 || percent === 100;
      if (shouldRenderMenu) lastMenuPercent = percent;
      setUpdateProgress({ stage: 'downloading', tag: availableUpdate.tag, percent }, shouldRenderMenu);
    });
    if (stopping) return;
    setUpdateProgress({ stage: 'verifying', tag: availableUpdate.tag, percent: 100 }, true);
    const verification = await verifyInstaller(installer, availableUpdate.tag, signer);
    if (!verification.ok) {
      await fs.promises.rm(installer, { force: true });
      setUpdateProgress(null, true);
      const detail = verification.reason === 'version_mismatch' ? text.updateVersionMismatch :
        verification.reason === 'verify_error' ? text.updateVerifyError : text.updateUnsigned;
      if (!stopping) await openManualUpdate(text, detail);
      return;
    }
    setUpdateProgress({ stage: 'installing', tag: availableUpdate.tag, percent: 100 }, true);
    await handOffUpdate(cache, installer, availableUpdate.tag);
  } catch (error) {
    console.error('App update:', error.message);
    if (interactive && !stopping) {
      await dialog.showMessageBox({ type: 'error', title: NAME, message: text.updateError });
    }
  } finally {
    updateInProgress = false;
    setUpdateProgress(null, true);
  }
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
      const authHeaders = { 'X-Usage-Tray-Token': dashboardToken };
      if (!usage) {
        usage = await getJson(base, '/api/usage', { headers: authHeaders });
        renderTray();
      }
      usage = await getJson(base, '/api/refresh', {
        method: 'POST', headers: { ...authHeaders, 'X-Dashboard-Refresh': '1' },
      });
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
    const base = await backend();
    if (miniVisible && (!miniWindow || miniWindow.webContents.getURL().split('#', 1)[0] !== `${base}/mini`)) {
      await setMiniVisible(true, false);
    }
    const headers = {
      'X-Usage-Tray-Token': dashboardToken, 'X-Dashboard-Pending': pendingCompletions.size ? '1' : '0',
      'X-Dashboard-Ack': completionAcknowledgments.join(','),
    };
    const { events, foreground, usageCheckedAt } = await getJson(base, '/api/completions', { headers });
    if (stopping) return;
    const counts = {};
    for (const { id, provider } of events) {
      if (!providerKeys.has(provider) || deliveredCompletions.has(id)) continue;
      deliveredCompletions.add(id);
      if (deliveredCompletions.size > MAX_DELIVERED_COMPLETIONS) {
        deliveredCompletions.delete(deliveredCompletions.values().next().value);
      }
      counts[provider] = (counts[provider] ?? 0) + 1;
    }
    completionAcknowledgments = events.map(event => event.id);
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
      const snapshot = await getJson(origin, '/api/usage', { headers: { 'X-Usage-Tray-Token': dashboardToken } });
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
      if (preferences.miniPos && Number.isFinite(preferences.miniPos.x) && Number.isFinite(preferences.miniPos.y)) {
        miniPos = { x: preferences.miniPos.x, y: preferences.miniPos.y };
      }
      if (CHRISTMAS_THEMES.includes(preferences.christmasTheme)) christmasTheme = preferences.christmasTheme;
      if (PET_MODES.includes(preferences.petMode)) petMode = preferences.petMode;
      if (typeof preferences.petAttached === 'boolean') petAttached = preferences.petAttached;
      if (Number.isFinite(preferences.petOffsetX)) petOffsetX = preferences.petOffsetX;
      if (preferences.petCustomPos && Number.isFinite(preferences.petCustomPos.x) && Number.isFinite(preferences.petCustomPos.y)) {
        petCustomPos = { x: preferences.petCustomPos.x, y: preferences.petCustomPos.y };
      }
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
      const data = await getJson(origin, '/api/activity', { headers: { 'X-Usage-Tray-Token': dashboardToken } });
      if (data?.activity) updatePetActivity(data.activity);
      return data;
    });
    ipcMain.on('usage-pet:drag-start', event => {
      if (event.sender !== petWindow?.webContents) return;
      petDragging = true;
      stopPetTimers();
      sendPetState();
    });
    ipcMain.on('usage-pet:drag-move', (event, dx, dy) => {
      if (event.sender !== petWindow?.webContents || !petWindow || petWindow.isDestroyed()) return;
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      const b = petWindow.getBounds();
      const clamped = clampPetBounds(b.x + dx, b.y + dy);
      if (dx) petFacing = dx > 0 ? 1 : -1;
      petWindow.setBounds({ x: clamped.x, y: clamped.y, width: PET_SIZE, height: PET_SIZE });
      sendPetState();
    });
    ipcMain.on('usage-pet:drag-end', event => {
      if (event.sender !== petWindow?.webContents || !petWindow || petWindow.isDestroyed()) return;
      petDragging = false;
      const b = petWindow.getBounds();
      if (miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()) {
        const mb = miniWindow.getBounds();
        const withinX = b.x + PET_SIZE >= mb.x - 16 && b.x <= mb.x + mb.width + 16;
        const nearTop = Math.abs((b.y + PET_SIZE - petFootOverlap()) - mb.y) <= 48;
        if (withinX && nearTop) {
          petAttached = true;
          petOffsetX = Math.max(8, Math.min(b.x - mb.x, mb.width - PET_SIZE - 8));
          petCustomPos = null;
          syncPetPosition();
        } else {
          petAttached = false;
          petCustomPos = { x: b.x, y: b.y };
        }
      } else {
        petAttached = false;
        petCustomPos = { x: b.x, y: b.y };
      }
      savePreferences();
      sendPetState();
      schedulePetStroll();
    });
    ipcMain.on('usage-pet:activate', event => {
      if (event.sender !== petWindow?.webContents) return;
      if (petTargetProvider) void openDesktopAgent(petTargetProvider);
      else void setMiniVisible(true);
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
    if (supportsUpdate()) {
      initialUpdateTimer = setTimeout(() => checkUpdates(), 20_000);
      updateTimer = setInterval(() => checkUpdates(), UPDATE_CHECK_INTERVAL);
    }
    powerMonitor.on('lock-screen', () => setPowerPaused(true));
    powerMonitor.on('unlock-screen', () => setPowerPaused(false));
    powerMonitor.on('suspend', () => setPowerPaused(true));
    powerMonitor.on('resume', () => {
      setPowerPaused(false);
      refresh();
    });
    refresh();
    if (miniVisible) void setMiniVisible(true, false);
    if (petMode !== 'off') void setPetMode(petMode, false);
    if (WINDOWS && updateReadyFile === path.join(app.getPath('userData'), 'updates', 'worker', 'app-ready')) {
      fs.writeFileSync(updateReadyFile, app.getVersion(), { encoding: 'ascii' });
    }
  });
  app.on('before-quit', event => {
    if (waitingForBackend) {
      event.preventDefault();
      return;
    }
    if (stopping) return;
    stopping = true;
    clearInterval(usageTimer);
    clearInterval(completionTimer);
    clearInterval(updateTimer);
    clearTimeout(initialUpdateTimer);
    clearTimeout(miniMoveTimer);
    stopPetTimers();
    if (petWindow && !petWindow.isDestroyed()) petWindow.destroy();
    const backendProcess = child;
    if (!backendProcess?.pid || backendProcess.exitCode !== null || backendProcess.signalCode !== null) return;
    event.preventDefault();
    waitingForBackend = true;
    const deadline = setTimeout(() => backendProcess.kill(), 2500);
    backendProcess.once('exit', () => {
      clearTimeout(deadline);
      waitingForBackend = false;
      app.quit();
    });
    backendProcess.stdin.end();
  });
}
