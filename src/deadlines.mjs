import { torontoDate } from './toronto-date.mjs';
const validDate = value =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});
const minutesInToronto = value => {
  const [hour, minute] = clock.format(new Date(value)).split(':').map(Number);
  return hour * 60 + minute;
};
export function deadlineExpired(deadline, now = new Date()) {
  if (typeof deadline !== 'string') return false;
  if (validDate(deadline)) {
    // A date without a stated time remains open through that date in Toronto.
    const today = torontoDate(now);
    return deadline < today;
  }
  return (
    validDate(deadline.slice(0, 10)) &&
    /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(deadline) &&
    Number.isFinite(Date.parse(deadline)) &&
    Date.parse(deadline) < now.getTime()
  );
}

const readable = value =>
  typeof value === 'string' &&
  validDate(value.slice(0, 10)) &&
  (value.length === 10 || (/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))));
// Every readable deadline of a posting: the employer's own and those of its school copies.
export const knownDeadlines = job =>
  [
    job.hasPublic || !job.schoolSources?.length ? job.deadline : null,
    ...(job.schoolSources || []).map(source => source.row?.deadline)
  ].filter(readable);
// The earliest deadline that is still open: whole Toronto days left, and a number to sort by.
// A date without a time counts until the end of that day, so it sorts after a stated time on the same day.
export function nextDeadline(job, now = Date.now()) {
  const today = Date.parse(torontoDate(now)),
    open = knownDeadlines(job)
      .filter(value => !deadlineExpired(value, new Date(now)))
      .map(value => {
        const day = Date.parse(value.length === 10 ? value : torontoDate(value)),
          intoDay = value.length === 10 ? 0.9999 : minutesInToronto(value) / 1440;
        return { value, days: Math.round((day - today) / 86400000), ends: day / 86400000 + intoDay };
      });
  return open.sort((a, b) => a.ends - b.ends)[0] || null;
}

export function extractDeadline(job) {
  if (job.jdSource === 'school' && !job.url) return { deadline: null, deadlineEvidence: null };
  if (job.deadline) return { deadline: job.deadline, deadlineEvidence: job.deadlineEvidence || '已记录的截止日期' };
  const lines =
    String(job.jd || '').match(
      /(?:application\s+(?:submission\s+)?deadline|applications?\s+(?:close|due)|closing\s+date|apply\s+by|deadline\s+to\s+apply)\s*(?:is|on|:)?\s*[^\n]{0,160}/gi
    ) || [];
  const found = [];
  for (const line of lines) {
    const value = line.replace(
      /^(?:application\s+(?:submission\s+)?deadline|applications?\s+(?:close|due)|closing\s+date|apply\s+by|deadline\s+to\s+apply)\s*(?:is\b|on\b|:)?\s*/i,
      ''
    );
    let date = value.match(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?\b/)?.[0];
    if (!date) {
      const m = value.match(
        /^(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(20\d{2})\b/i
      );
      if (m) {
        const month =
          ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(
            m[1].slice(0, 3).toLowerCase()
          ) + 1;
        date = `${m[3]}-${String(month).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
      }
    }
    if (date && validDate(date)) {
      const time = value.match(
        /(?:at\s+|\s)(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\s*\(?(UTC|GMT|EST|EDT|PST|PDT)\b/i
      );
      if (time) {
        const meridiem = time[3]?.[0].toLowerCase();
        const hour = meridiem ? (Number(time[1]) % 12) + (meridiem === 'p' ? 12 : 0) : Number(time[1]);
        const minute = Number(time[2] || 0);
        const offsets = { UTC: '+00:00', GMT: '+00:00', EST: '-05:00', EDT: '-04:00', PST: '-08:00', PDT: '-07:00' };
        if (hour < 24 && minute < 60 && (!meridiem || (Number(time[1]) >= 1 && Number(time[1]) <= 12)))
          date += `T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00${offsets[time[4].toUpperCase()]}`;
      }
    }
    if (date && validDate(date.slice(0, 10)) && Number.isFinite(Date.parse(date)))
      found.push({ deadline: date, deadlineEvidence: line.trim() });
  }
  // Conflicting dates need review; do not choose one arbitrarily.
  return new Set(found.map(x => x.deadline)).size === 1
    ? found[0]
    : { deadline: null, deadlineEvidence: lines.length ? `待核实：${lines.join('；')}` : null };
}
