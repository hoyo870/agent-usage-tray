const periods = { '5시간': 'session', '7일': 'weekly' };
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const clocks = new Map();

function quotaLabel(label, english) {
  if (!english) return label;
  if (label === '기간 미제공') return 'Unknown period';
  const match = /^(\d+)(분|시간|일)$/.exec(label);
  return match ? `${match[1]}${{ '분': 'm', '시간': 'h', '일': 'd' }[match[2]]}` : label;
}

function quotaSlots(windows = []) {
  const slots = ['5시간', '7일'].map(label => windows.find(row => row.label === label));
  const remaining = windows.filter(row => !slots.includes(row));
  return slots.map(row => row ?? remaining.shift());
}

function validResetTime(seconds) {
  return Number.isFinite(seconds) && seconds > 0 && seconds < 8.64e12;
}

function clockFor(zone) {
  if (!clocks.has(zone)) {
    clocks.set(zone, new Intl.DateTimeFormat('en-US-u-nu-latn', {
      timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }));
  }
  return clocks.get(zone);
}

function clockParts(clock, timestamp) {
  return Object.fromEntries(clock.formatToParts(timestamp)
    .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
}

function wallTime({ year, month, day, hour, minute }) {
  return Date.UTC(year, month - 1, day, hour, minute);
}

function timestampInZone(clock, expected) {
  let candidate = expected;
  for (let attempt = 0; attempt < 3; attempt++) {
    const difference = expected - wallTime(clockParts(clock, candidate));
    if (!difference) return candidate;
    candidate += difference;
  }
  return null;
}

function resetDeadline(row, observedAt) {
  if (validResetTime(row.resetsAt)) return row.resetsAt;
  // Claude's usage report includes a date and time zone instead of a Unix timestamp.
  const match = /^([a-z]{3}) (\d{1,2}), (\d{1,2})(?::(\d{2}))?\s*(am|pm) \(([^)]+)\)$/i.exec(row.resetText ?? '');
  if (!match) return null;
  const [, name, day, hours, minutes = '0', half, zone] = match;
  const month = months.indexOf(name.toLowerCase()) + 1;
  const hour = Number(hours) % 12 + (half.toLowerCase() === 'pm' ? 12 : 0);
  if (!month || Number(day) < 1 || Number(day) > 31 || Number(hours) < 1 || Number(hours) > 12 || Number(minutes) > 59) return null;
  try {
    const clock = clockFor(zone);
    const year = clockParts(clock, observedAt * 1000).year;
    const choices = [year - 1, year, year + 1].map(candidateYear => {
      const expected = wallTime({ year: candidateYear, month, day: Number(day), hour, minute: Number(minutes) });
      return new Date(expected).getUTCDate() === Number(day) ? timestampInZone(clock, expected) : null;
    }).filter(value => value !== null);
    choices.sort((a, b) => Math.abs(a - observedAt * 1000) - Math.abs(b - observedAt * 1000));
    return choices.length ? choices[0] / 1000 : null;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

function nextQuotaReset(providers, checkedAt, now) {
  let next = null;
  for (const [provider, card] of Object.entries(providers)) {
    if (card.status !== 'live') continue;
    const observedAt = card.capturedAt ?? checkedAt;
    if (!Number.isFinite(observedAt)) continue;
    for (const row of card.windows) {
      const period = periods[row.label];
      if (row.label === '기간 미제공' || !(row.usedPercent > 0)) continue;
      const due = resetDeadline(row, observedAt);
      if (due > now && (!next || due < next.due)) next = { provider, period, label: row.label, due };
    }
  }
  return next;
}

function createQuotaResetTracker() {
  const lastLive = new Map();
  return function observe(snapshot) {
    const resets = [];
    for (const [provider, card] of Object.entries(snapshot.providers)) {
      if (card.status !== 'live') continue;
      const observedAt = card.capturedAt ?? snapshot.checkedAt;
      if (!Number.isFinite(observedAt)) continue;
      for (const row of card.windows) {
        const period = periods[row.label];
        if (!period || !Number.isFinite(row.usedPercent)) continue;
        const key = `${provider}:${period}:${row.slot ?? ''}`;
        const previous = lastLive.get(key);
        if (previous && observedAt <= previous.observedAt) continue;
        const due = resetDeadline(row, observedAt);
        const scope = card.scope ?? null;
        let notifiedDue = previous?.scope === scope ? previous.notifiedDue : null;
        if (previous && previous.scope === scope && (!previous.due || observedAt >= previous.due)) {
          const advanced = previous.due && due && due > previous.due + 60 && due > observedAt;
          const cleared = previous.usedPercent > 0 && row.usedPercent === 0;
          if ((advanced || cleared) && (!previous.due || notifiedDue !== previous.due)) {
            resets.push({ provider, period });
            notifiedDue = previous.due;
          }
        }
        lastLive.set(key, { due, scope, observedAt, notifiedDue, usedPercent: row.usedPercent });
      }
    }
    return resets;
  };
}

if (typeof module !== 'undefined') module.exports = { createQuotaResetTracker, nextQuotaReset, quotaLabel, quotaSlots };
