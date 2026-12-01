const button = document.querySelector('#refresh');
const buttonLabel = document.querySelector('#refresh-label');
const feedback = document.querySelector('#feedback');
const notice = document.querySelector('#notice');
const cards = document.querySelector('#cards');
const template = document.querySelector('#window-template');
const settingsTemplate = document.querySelector('#settings-template');
const language = new URLSearchParams(location.hash.slice(1)).get('lang') === 'en' ? 'en' : 'ko';
const english = language === 'en';
const text = {
  title: english ? 'AI Usage' : 'AI 사용량',
  subtitle: english ? 'Subscription limits and reset times' : '구독 한도와 초기화 시각',
  refresh: english ? 'Refresh' : '새로고침',
  loading: english ? 'Loading usage' : '사용량 불러오는 중',
  pending: english ? 'Pending' : '대기 중',
  checking: english ? 'Checking' : '조회 중',
  checkingAll: english ? 'Checking usage for all three agents' : '세 도구의 사용량을 확인하는 중',
  refreshFailed: english ? 'Refresh failed' : '새로고침 실패',
  connection: english ? 'Could not connect to the dashboard. Reopen it from the tray or Start Dashboard.cmd.' :
    '대시보드 서버에 연결하지 못했습니다. 트레이 메뉴 또는 Start Dashboard.cmd로 다시 열어 주세요.',
  local: english ? 'Local server required' : '로컬 서버 연결 필요',
  localHelp: english ? 'Run Start Dashboard.cmd in this folder to open the dashboard. ' :
    '같은 폴더의 Start Dashboard.cmd를 실행해 사용량 페이지를 여세요. ',
  localLink: english ? 'Open the running dashboard' : '실행 중인 대시보드 열기',
  loadFailed: english ? 'Could not load usage' : '사용량을 불러오지 못했습니다',
  prompt: english ? 'Refresh to check usage' : '새로고침으로 사용량 조회',
  model: english ? 'Default model' : '기본 모델',
  effort: english ? 'Reasoning effort' : '추론 레벨',
  unknown: english ? 'Unknown' : '확인 불가',
  missingHelp: english ? 'Install this agent’s CLI, then refresh to check usage.' :
    '이 도구의 CLI가 설치되면 새로고침으로 다시 확인할 수 있습니다.',
  unavailableHelp: english ? 'Could not read usage. Check the CLI connection and try again.' :
    '사용량을 가져오지 못했습니다. CLI 연결 상태를 확인하고 다시 시도해 주세요.',
  authHelp: {
    claude: english ? 'Claude Code is signed out. Run `claude auth login` in a terminal, then refresh.' :
      'Claude Code 로그인이 풀려 있습니다. 터미널에서 `claude auth login` 실행 후 새로고침해 주세요.',
    codex: english ? 'Codex is signed out. Run `codex login` in a terminal, then refresh.' :
      'Codex 로그인이 풀려 있습니다. 터미널에서 `codex login` 실행 후 새로고침해 주세요.',
    agy: english ? 'Antigravity is signed out. Sign in to Antigravity, then refresh.' :
      'Antigravity 로그인이 풀려 있습니다. Antigravity에서 다시 로그인한 뒤 새로고침해 주세요.',
  },
  byGroup: english ? 'Limits by model group' : '모델 묶음별 한도',
  byModel: english ? 'Limits by model' : '모델별 한도',
  pastReset: english ? 'Reset time passed' : '초기화 시각 지남',
  noReset: english ? 'Reset time unavailable' : '초기화 시각 미제공',
};
const englishData = {
  '5시간': '5 hours', '7일': '7 days',
  'Gemini 모델': 'Gemini models', 'Claude · GPT 모델': 'Claude and GPT models',
  'Codex 저장 기록': 'Saved Codex reading', 'Agy 저장 기록': 'Saved Agy reading',
  'Claude Code 상태 줄': 'Claude Code status line',
};
const display = value => english && Object.hasOwn(englishData, value) ? englishData[value] : value;
const dateFormat = new Intl.DateTimeFormat(language, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const numberFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
const statusNames = english ? { live: 'Live', saved: 'Saved', unavailable: 'Unavailable', missing: 'CLI not installed', auth: 'Login required' } :
  { live: '최신', saved: '저장값', unavailable: '조회 불가', missing: 'CLI 미설치', auth: '로그인 필요' };

function textElement(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function makeQuota({ label, usedPercent, resetsAt, resetText, slot }, duplicateLabel) {
  const row = template.content.firstElementChild.cloneNode(true);
  const meter = row.querySelector('meter');
  const title = english ? (englishData[label] ?? quotaLabel(label, true)) : label;
  const suffix = slot === 'secondary' ? (english ? 'Secondary' : '보조') : (english ? 'Primary' : '기본');
  row.querySelector('.quota-label').textContent = duplicateLabel && slot ? `${title} · ${suffix}` : title;
  row.querySelector('.quota-value').textContent = `${numberFormat.format(usedPercent)}%`;
  meter.value = usedPercent;
  meter.setAttribute('aria-label', english ? `${display(label)} usage` : `${label} 한도 사용률`);
  const remaining = numberFormat.format(100 - usedPercent);
  row.querySelector('.quota-remaining').textContent = english ? `${remaining}% remaining` : `남음 ${remaining}%`;
  const dated = validResetTime(resetsAt);
  const reset = resetText || (dated ? dateFormat.format(resetsAt * 1000) : '');
  const expired = dated && resetsAt * 1000 <= Date.now();
  row.querySelector('.quota-reset').textContent = expired ? text.pastReset :
    reset ? (english ? `Resets ${reset}` : `${reset} 초기화`) : text.noReset;
  row.classList.toggle('near-limit', usedPercent >= 90);
  return row;
}

function makeSettings({ model, effort } = {}) {
  const settings = settingsTemplate.content.firstElementChild.cloneNode(true);
  const [modelLabel, effortLabel] = settings.querySelectorAll('dt');
  modelLabel.textContent = text.model;
  effortLabel.textContent = text.effort;
  settings.querySelector('.setting-model').textContent = model || text.unknown;
  settings.querySelector('.setting-effort').textContent = effort || text.unknown;
  return settings;
}

function render(snapshot) {
  for (const card of cards.querySelectorAll('[data-provider]')) {
    const provider = card.dataset.provider;
    const data = snapshot.providers[provider];
    const badge = card.querySelector('.status');
    const body = card.querySelector('.card-body');
    const wasOpen = Boolean(body.querySelector('details[open]'));
    badge.dataset.status = data.status;
    badge.textContent = statusNames[data.status];
    if (data.status === 'missing') {
      body.replaceChildren(textElement('p', 'card-empty', text.missingHelp));
      continue;
    }
    body.replaceChildren(makeSettings(snapshot.settings?.[provider]));

    if (data.status === 'unavailable') {
      body.append(textElement('p', 'card-empty', text.unavailableHelp));
      continue;
    }

    if (data.status === 'auth') {
      body.append(textElement('p', 'card-auth', text.authHelp[provider] || text.unavailableHelp));
    }

    const quotas = document.createElement('div');
    quotas.className = 'quota-list';
    for (const row of data.windows) {
      quotas.append(makeQuota(row, data.windows.some(other => other !== row && other.label === row.label)));
    }
    if (quotas.childElementCount) body.append(quotas);

    if (provider === 'agy' && data.scope) {
      body.append(textElement('p', 'quota-scope', english ? `${display(data.scope)} limits` : `${data.scope} 한도`));
    }

    if (data.groups?.length) {
      const details = document.createElement('details');
      details.open = wasOpen || !data.windows.length;
      details.append(textElement('summary', '', provider === 'agy' ? text.byGroup : text.byModel));
      const groupList = document.createElement('div');
      groupList.className = 'groups';
      for (const group of data.groups) {
        const groupBlock = document.createElement('div');
        groupBlock.className = 'group';
        groupBlock.append(textElement('h3', '', display(group.name)));
        for (const row of group.windows) groupBlock.append(makeQuota(row));
        groupList.append(groupBlock);
      }
      details.append(groupList);
      body.append(details);
    }

    const captured = data.capturedAt ? dateFormat.format(data.capturedAt * 1000) : '';
    const source = captured
      ? `${display(data.source)} · ${english ? `Checked ${captured}` : `${captured} 조회`}` : display(data.source);
    body.append(textElement('p', 'source', source));
  }

  const values = Object.values(snapshot.providers);
  const older = values.filter(({ status }) => status === 'saved').length;
  const unavailable = values.filter(({ status }) => status === 'unavailable').length;
  const missing = values.filter(({ status }) => status === 'missing').length;
  const issues = [];
  if (older) issues.push(english ? `${older} saved` : `저장값 ${older}개`);
  if (unavailable) issues.push(english ? `${unavailable} unavailable` : `조회 불가 ${unavailable}개`);
  if (missing) issues.push(english ? `${missing} not installed` : `미설치 ${missing}개`);
  if (snapshot.checkedAt) {
    const checked = dateFormat.format(snapshot.checkedAt * 1000);
    feedback.textContent = [english ? `Last checked ${checked}` : `마지막 확인 ${checked}`, ...issues].join(' · ');
  } else {
    feedback.textContent = text.prompt;
  }
}

async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function refresh() {
  button.disabled = true;
  buttonLabel.textContent = text.checking;
  feedback.textContent = text.checkingAll;
  notice.hidden = true;
  try {
    render(await request('/api/refresh', {
      method: 'POST', headers: { 'X-Dashboard-Refresh': '1' },
    }));
  } catch {
    feedback.textContent = text.refreshFailed;
    notice.textContent = text.connection;
    notice.hidden = false;
  } finally {
    button.disabled = false;
    buttonLabel.textContent = text.refresh;
  }
}

async function start() {
  document.documentElement.lang = language;
  document.title = text.title;
  document.querySelector('.masthead h1').textContent = text.title;
  document.querySelector('.masthead-copy p').textContent = text.subtitle;
  buttonLabel.textContent = text.refresh;
  feedback.textContent = text.loading;
  for (const badge of cards.querySelectorAll('.status')) badge.textContent = text.pending;
  if (location.protocol === 'file:') {
    feedback.textContent = text.local;
    notice.textContent = text.localHelp;
    const link = textElement('a', '', text.localLink);
    link.href = `http://127.0.0.1:8765/#lang=${language}`;
    notice.append(link);
    notice.hidden = false;
    return;
  }

  button.addEventListener('click', refresh);
  try {
    render(await request('/api/usage', { headers: { 'X-Dashboard-Client': '1' } }));
  } catch {
    feedback.textContent = text.loadFailed;
  } finally {
    button.disabled = false;
  }
}

start();
