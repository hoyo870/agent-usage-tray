const names = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };
const copy = {
  ko: {
    title: '에이전트 사용량', usage: '5시간 사용률', agents: '에이전트 상태', dashboard: '대시보드 열기',
    compact: '간소화 보기', expanded: '전체 보기', checking: '작업 확인 중', reconnecting: '앱 연결 확인 중',
    active: count => count ? `활성 작업 ${count}개` : '활성 작업 없음',
    states: { working: '작업 중', waiting: '입력 대기', done: '최근 완료', idle: '대기 중', missing: '미설치' },
    missing: 'CLI를 찾지 못했습니다', untitled: '제목 없는 작업', empty: '최근 작업 없음',
    more: count => ` 외 ${count}개`,
    open: name => `${name} 열기`, pending: '확인할 완료 작업 있음',
    appMissing: '데스크톱 앱 없음', appBlocked: '앱 전환 실패',
  },
  en: {
    title: 'Agent Usage', usage: '5h usage', agents: 'Agent status', dashboard: 'Open dashboard',
    compact: 'Compact view', expanded: 'Full view', checking: 'Checking tasks', reconnecting: 'Checking connection',
    active: count => count === 1 ? '1 active task' : count ? `${count} active tasks` : 'No active tasks',
    states: { working: 'Working', waiting: 'Awaiting input', done: 'Done', idle: 'Idle', missing: 'Not installed' },
    missing: 'CLI not found', untitled: 'Untitled task', empty: 'No recent tasks',
    more: count => ` +${count} more`,
    open: name => `Open ${name}`, pending: 'Completed task to review',
    appMissing: 'Desktop app missing', appBlocked: 'Could not switch',
  },
};
const settings = new URLSearchParams(location.hash.slice(1));
const savedLanguage = settings.get('lang');
let language = savedLanguage === 'ko' || savedLanguage === 'en'
  ? savedLanguage : (navigator.language.toLowerCase().startsWith('ko') ? 'ko' : 'en');
let compact = settings.get('compact') === '1';
let snapshot;
let connectionLost = false;
let pending = new Set();
let launchMessage;
let launchMessageTimer;
const main = document.querySelector('main');
const heading = document.querySelector('h1');
const list = document.querySelector('#agents');
const template = document.querySelector('#agent');
const summary = document.querySelector('#summary span');
const caption = document.querySelector('.usage-caption');
const dashboardButton = document.querySelector('#dashboard');
const densityButton = document.querySelector('#density');
const rows = {};
const nativeDots = CSS.supports('text-overflow', '"..."');
const graphemes = nativeDots ? null : new Intl.Segmenter();

for (const [key, name] of Object.entries(names)) {
  const row = template.content.firstElementChild.cloneNode(true);
  row.querySelector('.provider-icon').src = `/icons/${key}.png`;
  row.querySelector('.provider-name').textContent = name;
  row.querySelector('.provider-name').title = name;
  row.querySelector('.state').id = `${key}-state`;
  row.querySelector('.work').id = `${key}-work`;
  row.querySelector('.usage-value').id = `${key}-usage`;
  const card = row.querySelector('.agent-card');
  card.setAttribute('aria-describedby', `${key}-state ${key}-work ${key}-usage`);
  card.addEventListener('click', () => openAgent(key, card));
  rows[key] = row;
  list.append(row);
}

function labelControl(control, label) {
  control.title = label;
  control.setAttribute('aria-label', label);
}

function renderTaskTitle(element, content) {
  const width = graphemes ? element.clientWidth : 0;
  if (element.title === content && element.dataset.fitWidth === String(width)) return;
  element.title = content;
  element.dataset.fitWidth = width;
  element.textContent = content;
  if (!graphemes || !width || element.scrollWidth <= width) return;

  const parts = Array.from(graphemes.segment(content), part => part.segment);
  const truncated = length => `${parts.slice(0, length).join('').trimEnd()}...`;
  let low = 0;
  let high = parts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    element.textContent = truncated(middle);
    if (element.scrollWidth <= width) low = middle;
    else high = middle - 1;
  }
  element.textContent = truncated(low);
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
  launchMessage = result === 'requested' || result === 'foreground' ? null :
    result === 'missing' ? 'appMissing' : 'appBlocked';
  render();
  if (launchMessage) {
    launchMessageTimer = setTimeout(() => {
      launchMessage = null;
      render();
    }, 3500);
  }
}

function render() {
  const text = copy[language];
  let active = 0;
  for (const [key, row] of Object.entries(rows)) {
    const unread = pending.has(key);
    row.dataset.pending = unread;
    const action = text.open(names[key]);
    labelControl(row.querySelector('.agent-card'), unread ? `${action} · ${text.pending}` : action);
    const title = row.querySelector('.work');
    const meter = row.querySelector('meter');
    const usage = row.querySelector('.usage');
    const percentage = row.querySelector('.usage-value');
    meter.setAttribute('aria-label', `${names[key]} · ${text.usage}`);
    usage.title = text.usage;
    if (!snapshot) {
      renderTaskTitle(title, text.checking);
      meter.hidden = true;
      percentage.textContent = '—';
      continue;
    }
    const task = snapshot.activity[key];
    const quota = snapshot.usage[key];
    const working = task.state === 'working' || task.state === 'waiting';
    if (working) active += task.others + 1;
    const state = task.state === 'idle' && quota.status === 'missing' ? 'missing' : task.state;
    const pill = row.querySelector('.state');
    row.dataset.activity = state;
    pill.dataset.activity = state;
    pill.textContent = text.states[state];
    pill.title = pill.textContent;
    const more = task.others ? text.more(task.others) : '';
    const taskTitle = task.title ? `${task.title}${more}` :
      state === 'missing' ? text.missing : working ? text.untitled : text.empty;
    renderTaskTitle(title, taskTitle);

    const value = quota.windows.find(item => item.label === '5시간')?.usedPercent;
    usage.dataset.saved = quota.status === 'saved';
    meter.value = value ?? 0;
    meter.hidden = value == null;
    meter.dataset.level = value >= 90 ? 'high' : value >= 70 ? 'caution' : 'ok';
    percentage.textContent = value == null ? '—' : `${quota.status === 'saved' ? '~' : ''}${Math.round(value)}%`;
  }
  main.dataset.active = Boolean(active);
  const description = launchMessage ? text[launchMessage] : connectionLost ? text.reconnecting :
    snapshot ? text.active(active) : text.checking;
  if (summary.textContent !== description) summary.textContent = description;
  summary.title = description;
}

function renderLayout() {
  const text = copy[language];
  document.documentElement.lang = language;
  document.title = text.title;
  heading.textContent = text.title;
  caption.textContent = text.usage;
  list.setAttribute('aria-label', text.agents);
  labelControl(dashboardButton, text.dashboard);
  labelControl(densityButton, compact ? text.expanded : text.compact);
  densityButton.setAttribute('aria-expanded', String(!compact));
  main.dataset.compact = compact;
  render();
}

let loading = false;
async function refresh() {
  if (loading || document.hidden) return;
  loading = true;
  try {
    const response = await fetch('/api/activity', { headers: { 'X-Dashboard-Client': 'mini' } });
    if (!response.ok) throw new Error('Activity request failed');
    snapshot = await response.json();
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
densityButton.addEventListener('click', () => {
  compact = !compact;
  renderLayout();
  window.usageMini?.saveView(compact);
});
dashboardButton.addEventListener('click', () => window.usageMini?.dashboard());
window.usageMini?.onPending(providers => {
  pending = new Set(providers);
  render();
});
document.addEventListener('visibilitychange', refresh);
renderLayout();
refresh();
setInterval(refresh, 5000);
