import { internshipOptions } from './internship-options.mjs';
const STANDARD = [4, 8, 12, 16];
const clean = s =>
  String(s || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/(\d)\s+consecutive\s+(?=weeks?\b|months?\b)/gi, '$1 ')
    .trim();
// Validated, current school fields describe this position; generic JD policy does not.
export function verifiedSchoolDisplay(job = {}) {
  const evidence = job.schoolCurrentPageEvidence;
  const term = value =>
    clean(value)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .match(/(?:winter|summer|fall)|20\d{2}/g)
      ?.sort()
      .join(':');
  if (
    !['visible-id-and-exact-fields', 'saved-list-and-exact-title-employer-term'].includes(evidence?.identityBasis) ||
    !clean(evidence.duration) ||
    clean(evidence.duration) !== clean(job.duration) ||
    !term(evidence.term) ||
    term(evidence.term) !== term(job.term)
  )
    return null;
  return { term: evidence.term, duration: evidence.duration };
}
// A number near these words is about something else: reply times, leave, required experience.
const aboutApplication = (before, after) =>
  /hear(?:d)? (?:back|from)|application.{0,35}(?:review|process)/i.test(before.slice(-80)) ||
  /^\s*(?:about|regarding) your application/i.test(after);
const aboutSomethingElse = before =>
  /(?:security|background|reference) (?:check|clearance|screening).{0,40}$/i.test(before) ||
  /(?:first|initial|past|last)\s*$/i.test(before) ||
  /parental|maternity|paternity|vacation|experience\s*(?:of|for|:)?\s*$/i.test(before.slice(-35));
const around = (text, m) => ({
  before: text.slice(Math.max(0, m.index - 100), m.index),
  after: text.slice(m.index + m[0].length, m.index + m[0].length + 90)
});
const labelledOtherwise = (jd, m) => /application|deadline|graduat/i.test(jd.slice(Math.max(0, m.index - 45), m.index));

// Collects what each reader finds, with the quote it came from.
class Findings {
  constructor(job) {
    this.job = job;
    this.options = new Set();
    for (const list of ['ranges', 'other', 'evidence', 'review', 'intervals', 'windows']) this[list] = [];
  }
  get empty() {
    return !this.options.size && !this.ranges.length && !this.other.length;
  }
  length(value, unit, raw) {
    if (unit === 'months' && STANDARD.includes(value)) this.options.add(value);
    else if (!this.other.some(v => v.value === value && v.unit === unit)) this.other.push({ value, unit, raw });
  }
  add(field, quote, value) {
    const { job } = this,
      own = field === 'durationEvidence' ? job.durationEvidence : null;
    this.evidence.push({
      field,
      quote: quote.trim(),
      sourceUrl: own?.url || job.durationSource?.url || job.sourceEvidence?.url || job.externalUrl || job.url || '',
      retrievedAt:
        own?.capturedAt ||
        job.durationSource?.retrievedAt ||
        job.sourceEvidence?.retrievedAt ||
        job.sourceUpdatedAt ||
        null,
      ...value
    });
  }
}

const NUMERIC =
  /\b(\d{1,2}(?:\s*(?:months?\s*)?(?:[,/、]\s*(?:(?:or|and)\s*)?|or|and|或|和|[-–—]|to)\s*\d{1,2})*)\s*[- ]?(months?|weeks?|个月|月|周)(?![A-Za-z])/gi;
// "4 months", "4/8 months", "12-16 weeks" in any text field.
function readNumeric(job, found) {
  for (const field of ['duration', 'durationText', 'term', 'title', 'officialTitle', 'jd', 'durationEvidence']) {
    // Suspended hyphens denote alternatives, whereas a hyphen between numbers is a range.
    const text = clean(field === 'durationEvidence' ? job.durationEvidence?.text : job[field])
      .replace(/\((\d{1,2})\)/g, '$1')
      .replace(/(\d+)\s*-\s*(?=(?:,|or\b|and\b))/gi, '$1 ');
    for (const m of text.matchAll(NUMERIC)) {
      if (['jd', 'durationEvidence'].includes(field) && !describesPlacement(text, m)) continue;
      const numbers = m[1].match(/\d+/g).map(Number),
        unit = /week|周/i.test(m[2]) ? 'weeks' : 'months',
        range = /[-–—]|\bto\b/i.test(m[1]);
      if (
        numbers.length > 12 ||
        numbers.some(n => n < 1 || n > 52) ||
        (range && (numbers.length !== 2 || numbers[0] > numbers[1]))
      ) {
        found.review.push(m[0]);
        continue;
      }
      if (range) {
        const value = { min: numbers[0], max: numbers[1], unit, raw: m[0] };
        if (!found.ranges.some(r => r.min === value.min && r.max === value.max && r.unit === unit))
          found.ranges.push(value);
        found.add(field, m[0], { kind: 'range', ...value });
      } else {
        for (const n of numbers) found.length(n, unit, m[0]);
        found.add(field, m[0], { kind: 'explicit', values: numbers, unit });
      }
    }
  }
}
function describesPlacement(text, m) {
  const { before, after } = around(text, m);
  // "16 months (required) starting May 2027", "our 12-week program", "40 hours a week for approx. 16 weeks",
  // "over (the course of) 12 weeks"
  const saysSo =
    /^\s*(?:\(\w+\)\s*)?starting\s+(?:in\s+)?[A-Z][a-z]+\s+20\d{2}/.test(after) ||
    (/\bour\s*$/i.test(before) && /^[-\s]*program\b/i.test(after)) ||
    /\bwork full[- ]time\b.{0,30}\bminimum of $/i.test(before) ||
    /\bhours (?:a|per) week for (?:about |approx(?:\.|imately)? )?$/i.test(before) ||
    (/\bover (?:the course of )?$/i.test(before) && /^(?:[.,]|\s+(?:you|we)\b)/i.test(after));
  return !(
    aboutApplication(before, after) ||
    /graduat.{0,50}(?:within|next|in)\s*$/i.test(before) ||
    /after.{0,25}(?:graduation|placement end)/i.test(after) ||
    /(?:of\s+)?(?:previous\s+|relevant\s+|prior\s+)?experience\b|paid\s+(?:leave|vacation)|parental|maternity|paternity/i.test(
      after.slice(0, 42)
    ) ||
    aboutSomethingElse(before) ||
    !(
      saysSo ||
      /intern|co[ -]?op|work term|term\b|duration|placement|program.{0,20}(?:run|last)|contract|available|实习|时长/i.test(
        before + m[0] + after
      )
    )
  );
}

// Structured values are explicit source observations; retain ranges without rounding.
function readStructured(job, found) {
  const valid = n => Number.isInteger(n) && n >= 1 && n <= 52,
    range = job.durationRange,
    single = job.durationMonths;
  if (
    range &&
    valid(range.min) &&
    valid(range.max) &&
    range.min <= range.max &&
    (!range.unit || range.unit === 'months')
  ) {
    const { min, max } = range,
      raw = `${min}-${max} months`;
    if (min === max) found.length(min, 'months', String(min));
    else found.ranges.push({ min, max, unit: 'months', raw });
    found.add('durationRange', raw, { kind: 'range', min, max, unit: 'months' });
  } else if (valid(single)) {
    found.length(single, 'months', String(single));
    found.add('durationMonths', `${single} months`, { kind: 'explicit', values: [single], unit: 'months' });
  }
}

const DAY = 86400000;
// The date when the text names a real calendar day, otherwise null.
function realDay(text) {
  const day = new Date(text + 'T00:00:00Z');
  return Number.isFinite(+day) && day.toISOString().slice(0, 10) === text ? day : null;
}
// Whole months between two dates, or null when they do not line up on a month.
function wholeMonths(start, end) {
  const next = new Date(+end + DAY),
    fullMonths = start.getUTCDate() === 1 && next.getUTCDate() === 1;
  if (!fullMonths && start.getUTCDate() !== end.getUTCDate()) return null;
  return (
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    end.getUTCMonth() -
    start.getUTCMonth() +
    (fullMonths ? 1 : 0)
  );
}
// Only explicitly labelled full dates; never deadlines, graduation dates or rounded weeks.
function readLabelledDates(jd, found) {
  const pattern =
    /\b(?:internship\s+)?start date\s*:\s*(20\d{2}-\d{2}-\d{2})[\s\S]{0,100}?\b(?:internship\s+)?end date\s*:\s*(20\d{2}-\d{2}-\d{2})/gi;
  for (const m of jd.matchAll(pattern)) {
    const start = realDay(m[1]),
      end = realDay(m[2]);
    if (labelledOtherwise(jd, m) || !start || !end || end <= start) continue;
    const months = wholeMonths(start, end);
    if (STANDARD.includes(months)) {
      found.options.add(months);
      found.add('jd', m[0], { kind: 'dates', values: [months], unit: 'months' });
    } else {
      found.review.push(m[0]);
      found.add('jd', m[0], { kind: 'date-interval', start: m[1], end: m[2] });
    }
  }
}

const WORDS = { three: 3, four: 4, eight: 8, twelve: 12, sixteen: 16 };
// "four months" in employer prose.
function readSpelledOut(jd, found) {
  for (const m of jd.matchAll(/\b(three|four|eight|twelve|sixteen)[ -]+(months?|weeks?)\b/gi)) {
    const { before, after } = around(jd, m);
    if (
      aboutApplication(before, after) ||
      /experience|parental|maternity|paternity|vacation|leave/i.test(after.slice(0, 42)) ||
      aboutSomethingElse(before) ||
      !/intern|co[ -]?op|work term|duration|placement|available|program/i.test(before + m[0] + after)
    )
      continue;
    const n = WORDS[m[1].toLowerCase()],
      unit = /week/i.test(m[2]) ? 'weeks' : 'months';
    found.length(n, unit, m[0]);
    found.add('jd', m[0], { kind: 'explicit', values: [n], unit });
  }
}

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December',
  MONTH_LIST = MONTHS.toLowerCase().split('|');
const two = n => String(n).padStart(2, '0');
const month = (year, name) => `${year}-${two(MONTH_LIST.indexOf(name.toLowerCase()) + 1)}`;
const day = (year, name, date) => `${month(year, name)}-${two(date)}`;
const prose = source => new RegExp(source.replaceAll('MONTH', `(${MONTHS})`), 'gi');
// Employer wordings that give a start and an end: [pattern, match => [start, end]].
const CALENDAR = [
  [
    prose(
      String.raw`\bInternship dates\s*:\s*MONTH\s+(\d{1,2})(?:st|nd|rd|th)?\s+to\s+MONTH\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(20\d{2})`
    ),
    m => [day(m[5], m[1], m[2]), day(m[5], m[3], m[4])]
  ],
  [
    prose(
      String.raw`\b(?:Your )?internship will begin\s+(\d{1,2})\s+MONTH\s+(20\d{2})\s+and run until\s+(\d{1,2})\s+MONTH\s+(20\d{2})`
    ),
    m => [day(m[3], m[2], m[1]), day(m[6], m[5], m[4])]
  ],
  [prose(String.raw`\bTerm\s*:\s*MONTH\s*[-–]\s*MONTH\s+(20\d{2})`), m => [month(m[3], m[1]), month(m[3], m[2])]],
  [
    prose(
      String.raw`\bCo-op Duration\s+This opportunity runs from\s+MONTH\s+(20\d{2})\s+through\s+MONTH\s+(20\d{2})(?:, with some flexibility on start and end to accommodate academic schedules\.)?`
    ),
    m => [month(m[2], m[1]), month(m[4], m[3])]
  ],
  [
    prose(String.raw`\b(?:Winter|Summer|Fall)\s+(20\d{2})\s+Term\s*\(MONTH\s*(?:to|through|[-–])\s*MONTH\)`),
    m => [month(m[1], m[2]), month(m[1], m[3])]
  ],
  [
    prose(
      String.raw`\b(?:Anticipated )?duration (?:will be )?from\s+MONTH\s+(?:through|to)\s+MONTH\s+(20\d{2})(?:\s*\(flexible\))?`
    ),
    m => [month(m[3], m[1]), month(m[3], m[2])]
  ],
  [
    prose(String.raw`\bWork Term\s*:\s*MONTH\s+(20\d{2})\s*[-–]\s*MONTH\s+(20\d{2})`),
    m => [month(m[2], m[1]), month(m[4], m[3])]
  ],
  [
    prose(String.raw`\binternship term dates are from\s+MONTH\s*[-–]\s*MONTH\s+(20\d{2})`),
    m => [month(m[3], m[1]), month(m[3], m[2])]
  ],
  [
    prose(
      String.raw`\binternship will begin\s+(?:(?:early|mid|late)\s+(?:to\s+(?:mid|late)\s+)?)?MONTH\s+(20\d{2})\s+and (?:go|run) (?:through|until)\s+MONTH\s+(20\d{2})`
    ),
    m => [month(m[2], m[1]), month(m[4], m[3])]
  ],
  [
    prose(
      String.raw`\bProgram dates\s*:\s*(?:Anticipated start\s+)?MONTH\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\s+through\s+MONTH\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})`
    ),
    m => [day(m[3], m[1], m[2]), day(m[6], m[4], m[5])]
  ]
];
// "Software Intern (May - December 2027)"
const TITLE_DATES = [
  [prose(String.raw`\(MONTH\s*[-–]\s*MONTH\s+(20\d{2})\)`), m => [month(m[3], m[1]), month(m[3], m[2])]]
];
function readCalendar(jd, found, field = 'jd', wordings = CALENDAR) {
  for (const [pattern, dates] of wordings)
    for (const m of jd.matchAll(pattern)) {
      const [start, end] = dates(m),
        precision = start.length === 10 ? 'day' : 'month';
      if (labelledOtherwise(jd, m) || start > end) continue;
      if (precision === 'day' && !(realDay(start) && realDay(end))) continue;
      const value = { start, end, precision, raw: m[0] };
      found.intervals.push(value);
      found.add(field, m[0], { kind: 'calendar-interval', ...value });
    }
}
// About how many months an interval covers: "May - August" is 4; exact days are rounded.
export function intervalMonths({ start, end, precision }) {
  if (precision === 'day') return Math.round((Date.parse(end) - Date.parse(start)) / DAY / 30.44);
  const index = value => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
  return index(end) - index(start) + 1;
}
// Weeks as months, for the length filter and labels only: 12 weeks is about 3, 16 about 4.
export const weeksInMonths = weeks => Math.max(1, Math.round((weeks * 7) / 30.44));
// Explicit month alternatives are availability windows, never an inferred school term.
const WINDOW = prose(
  String.raw`\bFor (\d{1,2})[- ]month internships?\s*:\s*must be available MONTH/MONTH (20\d{2})\s*[-–]\s*MONTH/MONTH (20\d{2})`
);
function readWindows(jd, found) {
  for (const m of jd.matchAll(WINDOW)) {
    const months = +m[1],
      startOptions = [month(m[4], m[2]), month(m[4], m[3])],
      endOptions = [month(m[7], m[5]), month(m[7], m[6])];
    if (months < 1 || months > 52 || startOptions.some(start => endOptions.some(end => start >= end))) continue;
    const value = { months, startOptions, endOptions, precision: 'month-options', raw: m[0] };
    found.windows.push(value);
    found.add('jd', m[0], { kind: 'availability-window', ...value });
  }
}

function statusOf(job, found) {
  if (found.options.size) return 'known';
  if (found.ranges.length) return 'range';
  if (found.other.length) return 'nonstandard';
  if (found.intervals.length) return 'dates';
  if (found.review.length) return 'needs_review';
  return job.jd ? 'not_stated' : 'missing_jd';
}
// Values are observations, not inferred co-op slots. Ranges and weeks remain distinct.
export function durationFacts(job = {}) {
  const school = verifiedSchoolDisplay(job);
  if (school) return durationFacts({ ...school, sourceEvidence: job.sourceEvidence });
  const found = new Findings(job),
    jd = clean(job.jd);
  readNumeric(job, found);
  if (found.empty) readStructured(job, found);
  readLabelledDates(jd, found);
  readSpelledOut(jd, found);
  readCalendar(clean(job.title), found, 'title', TITLE_DATES);
  readCalendar(jd, found);
  readWindows(jd, found);
  const { ranges, other, intervals, windows, evidence, review } = found,
    status = statusOf(job, found);
  return {
    version: 3,
    placements: internshipOptions(job),
    options: [...found.options].sort((a, b) => a - b),
    ranges,
    other,
    intervals,
    windows,
    evidence,
    review,
    status,
    reason: {
      known: '明确月数',
      dates: '原文起止区间，未换算为月数档位',
      range: '原文为区间，非可选档位',
      nonstandard: '原文为非标准月数或周数',
      needs_review: '时长原文需核对',
      not_stated: '已获取JD，未识别明确时长',
      missing_jd: job.detailError ? 'JD获取失败' : 'JD尚未获取'
    }[status]
  };
}
