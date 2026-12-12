const names = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };
const usageWindows = { session: '5시간', weekly: '7일' };
const copy = {
  ko: {
    title: '에이전트 사용량', agents: '에이전트 상태', dashboard: '대시보드 열기',
    periods: { session: '5시간', weekly: '주간' },
    usage: { session: '5시간 사용률', weekly: '주간 사용률' },
    resetTime: '초기화 시각', resetUnavailable: '초기화 시각 미제공',
    rabbit: '토끼 비서', nextCharge: '다음 충전', charged: '한도 충전 완료',
    compact: '간소화 보기', expanded: '전체 보기', checking: '작업 확인 중', reconnecting: '앱 연결 확인 중',
    active: count => count ? `활성 작업 ${count}개` : '활성 작업 없음',
    states: { working: '작업 중', waiting: '입력 대기', done: '최근 완료', idle: '대기 중', missing: '미설치', auth: '로그인 필요' },
    missing: 'CLI를 찾지 못했습니다', untitled: '제목 없는 작업', empty: '최근 작업 없음',
    authHelp: {
      claude: '로그인 필요 · claude auth login',
      codex: '로그인 필요 · codex login',
      agy: '로그인 필요 · Antigravity 로그인',
    },
    more: count => ` 외 ${count}개`,
    open: name => `${name} 열기`, pending: '확인할 완료 작업 있음',
    appMissing: '데스크톱 앱 없음', appBlocked: '앱 전환 실패', appRequested: '앱 열기 요청됨',
    appRunning: '앱이 이미 실행 중',
    geminiOpened: 'Gemini 열림', geminiOpening: 'Gemini 여는 중',
    reset: '한도 재설정', dismiss: '확인', dismissReset: '한도 재설정 알림 닫기',
    updating: tag => `업데이트 ${tag}`,
    updateDownloading: percent => `다운로드 중 · ${percent}%`,
    updateVerifying: '설치본 검증 중...',
    updateInstalling: '설치 및 재시작 중...',
  },
  en: {
    title: 'Agent Usage', agents: 'Agent status', dashboard: 'Open dashboard',
    periods: { session: '5h', weekly: '7d' },
    usage: { session: '5-hour usage', weekly: 'Weekly usage' },
    resetTime: 'Reset time', resetUnavailable: 'Reset time unavailable',
    rabbit: 'Rabbit assistant', nextCharge: 'Next recharge', charged: 'Limit recharged',
    compact: 'Compact view', expanded: 'Full view', checking: 'Checking tasks', reconnecting: 'Checking connection',
    active: count => count === 1 ? '1 active task' : count ? `${count} active tasks` : 'No active tasks',
    states: { working: 'Working', waiting: 'Awaiting input', done: 'Done', idle: 'Idle', missing: 'Not installed', auth: 'Login needed' },
    missing: 'CLI not found', untitled: 'Untitled task', empty: 'No recent tasks',
    authHelp: {
      claude: 'Login needed · claude auth login',
      codex: 'Login needed · codex login',
      agy: 'Login needed · sign in to Antigravity',
    },
    more: count => ` +${count} more`,
    open: name => `Open ${name}`, pending: 'Completed task to review',
    appMissing: 'Desktop app missing', appBlocked: 'Could not switch', appRequested: 'App launch requested',
    appRunning: 'App already running',
    geminiOpened: 'Gemini opened', geminiOpening: 'Opening Gemini',
    reset: 'Usage limits reset', dismiss: 'OK', dismissReset: 'Dismiss usage limit reset notice',
    updating: tag => `Updating ${tag}`,
    updateDownloading: percent => `Downloading · ${percent}%`,
    updateVerifying: 'Verifying...',
    updateInstalling: 'Installing & restarting...',
  },
};
const resetFormats = Object.fromEntries(Object.keys(copy).map(locale => [
  locale, new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }),
]));
const settings = new URLSearchParams(location.hash.slice(1));
const christmasThemes = ['auto', 'on', 'off'];
const savedChristmasTheme = settings.get('christmas');
let christmasTheme = christmasThemes.includes(savedChristmasTheme) ? savedChristmasTheme : 'auto';
const savedLanguage = settings.get('lang');
let language = savedLanguage === 'ko' || savedLanguage === 'en'
  ? savedLanguage : (navigator.language.toLowerCase().startsWith('ko') ? 'ko' : 'en');
let compact = settings.get('compact') === '1';
let powerPaused = false;
let snapshot;
let connectionLost = false;
let pending = new Set();
let rabbitTarget;
let launchMessage;
let launchMessageTimer;
let quotaResetNotice;
let quotaResetTimer;
let updateProgress = null;
const main = document.querySelector('main');
const setChristmasSnow = createChristmasSnow(document.querySelector('#christmas-snow'));
const heading = document.querySelector('h1');
const list = document.querySelector('#agents');
const template = document.querySelector('#agent');
const summary = document.querySelector('#summary span');
const mascot = document.querySelector('.mascot');
const setRabbitState = createPixelRabbit(mascot.querySelector('canvas'));
const chargeLabel = document.querySelector('#charge-label');
const chargeDetail = document.querySelector('#charge-detail');
const captions = document.querySelectorAll('.usage-caption [data-period]');
const dashboardButton = document.querySelector('#dashboard');
const densityButton = document.querySelector('#density');
const resetNotice = document.querySelector('#quota-reset-notice');
const resetHeading = document.querySelector('#quota-reset-heading');
const resetList = document.querySelector('#quota-reset-list');
const resetDismiss = document.querySelector('#quota-reset-dismiss');
const updateBanner = document.querySelector('#update-progress-banner');
const updateTitle = document.querySelector('#update-progress-title');
const updateDetail = document.querySelector('#update-progress-detail');
const updateBarFill = document.querySelector('#update-bar-fill');
const rows = {};

for (const [key, name] of Object.entries(names)) {
  const row = template.content.firstElementChild.cloneNode(true);
  row.querySelector('.provider-icon').src = `/icons/${key}.png`;
  row.querySelector('.provider-name').textContent = name;
  row.querySelector('.provider-name').title = name;
  row.querySelector('.state').id = `${key}-state`;
  row.querySelector('.work').id = `${key}-work`;
  const descriptions = [`${key}-state`, `${key}-work`];
  for (const reading of row.querySelectorAll('.usage-reading')) {
    reading.id = `${key}-${reading.dataset.period}-usage`;
    descriptions.push(reading.id);
  }
  const card = row.querySelector('.agent-card');
  card.setAttribute('aria-describedby', descriptions.join(' '));
  card.addEventListener('click', () => openAgent(key, card));
  rows[key] = row;
  list.append(row);
}

function labelControl(control, label) {
  control.title = label;
  control.setAttribute('aria-label', label);
}

function renderTaskTitle(element, content) {
  if (element.title === content && element.textContent === content) return;
  element.title = content;
  element.textContent = content;
}

async function openAgent(key, card) {
  if (card.getAttribute('aria-busy') === 'true') return;
  card.setAttribute('aria-busy', 'true');
  let result;
  try {
    result = await window.usageMini?.openAgent(key);
  } catch {
    result = 'blocked';
  } finally {
    card.removeAttribute('aria-busy');
  }
  clearTimeout(launchMessageTimer);
  const message = {
    missing: 'appMissing', requested: 'appRequested', 'already-open': 'appRunning',
    gemini: 'geminiOpened', 'gemini-requested': 'geminiOpening',
  };
  launchMessage = result === 'foreground' ? null : message[result] ?? 'appBlocked';
  render();
  if (launchMessage) {
    launchMessageTimer = setTimeout(() => {
      launchMessage = null;
      render();
    }, 3500);
  }
}

function renderUsage(row, name, quota, text) {
  const saved = quota?.status === 'saved' || quota?.status === 'auth';
  const slots = quotaSlots(quota?.windows);
  for (const reading of row.querySelectorAll('.usage-reading')) {
    const { period } = reading.dataset;
    const limit = slots[period === 'session' ? 0 : 1];
    const custom = limit && limit.label !== usageWindows[period];
    const label = limit?.label ?? usageWindows[period];
    const usageTitle = custom ? quotaLabel(label, language === 'en') : text.usage[period];
    const duplicate = slots[0] && slots[1] && slots[0].label === slots[1].label;
    const suffix = limit?.slot === 'secondary' ? (language === 'en' ? 'Secondary' : '보조') :
      (language === 'en' ? 'Primary' : '기본');
    const usageName = duplicate && limit?.slot ? `${usageTitle} · ${suffix}` : usageTitle;
    const value = limit?.usedPercent;
    const meter = reading.querySelector('meter');
    reading.dataset.custom = Boolean(custom);
    reading.querySelector('.usage-period').textContent = compact
      ? quotaLabel(label, true) : custom ? quotaLabel(label, language === 'en') : text.periods[period];
    reading.querySelector('.usage-value').textContent = value == null ? '—' : `${saved ? '~' : ''}${Math.round(value)}%`;
    const deadline = new Date(limit?.resetsAt * 1000);
    const resetTime = limit?.resetsAt > 0 && Number.isFinite(deadline.getTime())
      ? resetFormats[language].format(deadline) : limit?.resetText;
    const resetHint = resetTime ? `${text.resetTime} · ${resetTime}` : text.resetUnavailable;
    reading.title = `${usageName}\n${resetHint}`;
    reading.dataset.saved = saved;
    meter.setAttribute('aria-label', `${name} · ${usageName}`);
    meter.value = value ?? 0;
    meter.hidden = value == null;
    meter.dataset.level = value >= 90 ? 'high' : value >= 70 ? 'caution' : 'ok';
  }
}

function renderRabbit(text) {
  const activity = connectionLost ? {} : snapshot?.activity ?? {};
  const providers = Object.keys(names);
  const waiting = providers.find(key => activity[key]?.state === 'waiting');
  const charged = quotaResetNotice?.notices.find(({ provider }) => Object.hasOwn(names, provider))?.provider;
  const working = providers.find(key => activity[key]?.state === 'working');
  const done = providers.find(key => pending.has(key));
  rabbitTarget = waiting ?? charged ?? working ?? done;
  const state = waiting ? 'waiting' : charged ? 'charging' : working ? 'working' : done ? 'done' : 'idle';
  const action = state === 'charging' ? text.charged : text.states[state];
  mascot.disabled = !rabbitTarget;
  labelControl(mascot, rabbitTarget
    ? `${names[rabbitTarget]} · ${action} · ${text.open(names[rabbitTarget])}`
    : `${text.rabbit} · ${text.states.idle}`);
  const allIdle = providers.every(key => activity[key]?.state === 'idle');
  const anyInstalled = providers.some(key => {
    const status = snapshot?.usage[key]?.status;
    return status && status !== 'missing';
  });
  setRabbitState(state, main.dataset.christmas === 'true' && state === 'idle' && allIdle && anyInstalled);
}

function christmasEnabled(theme, now = new Date()) {
  return theme === 'on' || (theme === 'auto' && now.getMonth() === 11 && now.getDate() <= 25);
}

function chargeTime(seconds) {
  const minutes = Math.ceil(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return language === 'ko' ? `${days}일 ${hours % 24}시간` : `${days}d ${hours % 24}h`;
  if (hours) return language === 'ko' ? `${hours}시간 ${minutes % 60}분` : `${hours}h ${minutes % 60}m`;
  return language === 'ko' ? `${minutes}분` : `${minutes}m`;
}

function renderCharge(text) {
  const now = Date.now() / 1000;
  const next = snapshot && !connectionLost && nextQuotaReset(snapshot.usage, snapshot.checkedAt, now);
  chargeLabel.textContent = text.nextCharge;
  if (!next) {
    chargeDetail.textContent = text.resetUnavailable;
    chargeDetail.removeAttribute('title');
    return;
  }
  const target = `${names[next.provider]} · ${text.periods[next.period] ?? quotaLabel(next.label, language === 'en')}`;
  chargeDetail.textContent = `${target} · ${chargeTime(next.due - now)}`;
  chargeDetail.title = `${target} · ${text.resetTime} ${resetFormats[language].format(next.due * 1000)}`;
}

function render() {
  const text = copy[language];
  const christmas = christmasEnabled(christmasTheme);
  main.dataset.christmas = christmas;
  setChristmasSnow(christmas, compact, powerPaused);
  let active = 0;
  for (const [key, row] of Object.entries(rows)) {
    const unread = pending.has(key);
    row.dataset.pending = unread;
    const action = text.open(names[key]);
    labelControl(row.querySelector('.agent-card'), unread ? `${action} · ${text.pending}` : action);
    const title = row.querySelector('.work');
    const quota = snapshot?.usage[key];
    renderUsage(row, names[key], quota, text);
    if (!snapshot) {
      renderTaskTitle(title, text.checking);
      continue;
    }
    const task = snapshot.activity[key];
    const working = task.state === 'working' || task.state === 'waiting';
    if (working) active += task.others + 1;
    const state = quota.status === 'auth' ? 'auth'
      : task.state === 'idle' && quota.status === 'missing' ? 'missing'
        : task.state;
    const pill = row.querySelector('.state');
    row.dataset.activity = state;
    pill.dataset.activity = state;
    pill.textContent = text.states[state];
    pill.title = pill.textContent;
    const more = task.others ? text.more(task.others) : '';
    const taskTitle = state === 'auth' ? text.authHelp[key]
      : task.title ? `${task.title}${more}` :
        state === 'missing' ? text.missing : (working || state === 'done') ? text.untitled : text.empty;
    renderTaskTitle(title, taskTitle);
  }
  main.dataset.active = Boolean(active);
  const description = launchMessage ? text[launchMessage] : connectionLost ? text.reconnecting :
    snapshot ? text.active(active) : text.checking;
  if (summary.textContent !== description) summary.textContent = description;
  summary.title = description;
  renderRabbit(text);
  renderCharge(text);
}

function renderQuotaResetNotice() {
  if (!quotaResetNotice) {
    resetNotice.hidden = true;
    return;
  }
  const text = copy[language];
  resetNotice.hidden = false;
  resetHeading.textContent = text.reset;
  resetDismiss.textContent = text.dismiss;
  labelControl(resetDismiss, text.dismissReset);
  resetList.replaceChildren(...quotaResetNotice.notices.map(({ provider, periods }) => {
    const item = document.createElement('li');
    const labels = Object.keys(text.periods).filter(period => periods.includes(period)).map(period => text.periods[period]);
    item.textContent = `${names[provider]} · ${labels.join(', ')}`;
    return item;
  }));
}

function dismissQuotaResetNotice() {
  if (!quotaResetNotice) return;
  clearTimeout(quotaResetTimer);
  window.usageMini?.dismissResetNotice?.(quotaResetNotice.id);
  quotaResetNotice = undefined;
  renderQuotaResetNotice();
  renderRabbit(copy[language]);
}

function renderUpdateProgress() {
  if (!updateBanner) return;
  if (!updateProgress) {
    updateBanner.hidden = true;
    return;
  }
  const text = copy[language];
  const percent = Math.max(0, Math.min(100, Number(updateProgress.percent ?? 0)));
  updateBanner.hidden = false;
  updateTitle.textContent = text.updating(updateProgress.tag ?? '');
  updateDetail.textContent = updateProgress.stage === 'verifying' ? text.updateVerifying
    : updateProgress.stage === 'installing' ? text.updateInstalling
      : text.updateDownloading(percent);
  updateBarFill.style.width = `${percent}%`;
}

function renderLayout() {
  const text = copy[language];
  document.documentElement.lang = language;
  document.title = text.title;
  heading.textContent = text.title;
  for (const caption of captions) caption.textContent = text.periods[caption.dataset.period];
  list.setAttribute('aria-label', text.agents);
  labelControl(dashboardButton, text.dashboard);
  labelControl(densityButton, compact ? text.expanded : text.compact);
  densityButton.setAttribute('aria-expanded', String(!compact));
  main.dataset.compact = compact;
  render();
  renderQuotaResetNotice();
  renderUpdateProgress();
}

let loading = false;
async function refresh() {
  if (loading || document.hidden) return;
  loading = true;
  try {
    const update = await window.usageMini?.activity();
    if (!update) throw new Error('Activity request failed');
    snapshot = update;
    connectionLost = false;
  } catch {
    connectionLost = true;
  } finally {
    loading = false;
  }
  render();
}

window.usageMini?.onLanguage(next => {
  if (next !== 'ko' && next !== 'en') return;
  language = next;
  renderLayout();
});
window.usageMini?.onChristmasTheme?.(next => {
  if (!christmasThemes.includes(next)) return;
  christmasTheme = next;
  render();
});
window.usageMini?.onPowerPaused?.(paused => {
  powerPaused = Boolean(paused);
  render();
});
window.usageMini?.onUpdateProgress?.(progress => {
  updateProgress = progress || null;
  renderUpdateProgress();
});
densityButton.addEventListener('click', () => {
  compact = !compact;
  renderLayout();
  window.usageMini?.saveView(compact);
});
dashboardButton.addEventListener('click', () => window.usageMini?.dashboard());
mascot.addEventListener('click', () => {
  if (rabbitTarget) void openAgent(rabbitTarget, rows[rabbitTarget].querySelector('.agent-card'));
});
window.usageMini?.onPending(providers => {
  pending = new Set(providers);
  render();
});
window.usageMini?.onQuotaResets?.((id, notices) => {
  quotaResetNotice = { id, notices };
  renderQuotaResetNotice();
  renderRabbit(copy[language]);
  clearTimeout(quotaResetTimer);
  quotaResetTimer = setTimeout(() => {
    if (!document.hidden) dismissQuotaResetNotice();
  }, 12000);
});
resetDismiss.addEventListener('click', dismissQuotaResetNotice);
document.addEventListener('visibilitychange', refresh);
renderLayout();
refresh();
setInterval(refresh, 5000);
