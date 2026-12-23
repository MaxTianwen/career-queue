import { node } from './dom.js';
import { jdText } from './jd-text.js';
import { factBadges } from './opportunity.js';
import { safeHref } from './safe-url.js';
import { action } from './session.js';

// The order to go through: employers with the most gaps first, each employer's postings together.
export function fillOrder(entries) {
  const groups = Map.groupBy(entries, entry => entry.job.company);
  return [...groups.values()].sort((a, b) => b.length - a.length).flat();
}
// The posting to show: stay on the current one while it still lacks a JD, otherwise the next not skipped.
export function nextToFill(entries, { company = '', skipped = new Set(), current = null } = {}) {
  const open = fillOrder(entries).filter(({ job }) => (!company || job.company === company) && !skipped.has(job.id));
  return open.find(({ job }) => job.id === current) || open[0] || null;
}

// What to press next: the link to the employer page, or the button when nothing is left.
const NEXT = '#fill-jd .fill-jd-posting :is(a, button)';
// "逐个补 JD": one posting at a time above the list. Open the employer page, paste, save, and the next appears.
// drafts is shared with the cards, so text typed in one place is there in the other.
export function fillJdPanel({ panel, status, drafts, save, hide, redraw }) {
  const skipped = new Set();
  let on = false,
    company = '',
    current = null,
    shown = '';
  const header = node('div', '', 'fill-jd-header'),
    posting = node('div', '', 'fill-jd-posting');
  function reset(value) {
    on = value;
    company = shown = '';
    current = null;
    skipped.clear();
    panel.hidden = !on;
    header.replaceChildren();
    posting.replaceChildren();
    panel.replaceChildren(header, posting);
  }
  function button(label, run, className = '') {
    const el = node('button', label, className);
    el.type = 'button';
    el.addEventListener('click', run);
    return el;
  }
  // Moves on after the page has been drawn again; the link to the employer page is the next thing to press.
  function advance() {
    current = null;
    redraw();
    document.querySelector(NEXT)?.focus();
  }
  function companyPicker(entries) {
    const label = node('label', '公司'),
      select = document.createElement('select'),
      ordered = fillOrder(entries),
      counts = Map.groupBy(ordered, entry => entry.job.company);
    select.add(new Option(`全部公司（${entries.length}）`, ''));
    for (const [name, rows] of counts) select.add(new Option(`${name}（${rows.length}）`, name));
    select.value = company;
    select.addEventListener('change', () => {
      company = select.value;
      current = null;
      redraw();
    });
    label.append(select);
    return label;
  }
  function form({ job, saved }) {
    const el = node('form', '', 'paste-jd'),
      label = node('label', '从官网复制整段职位描述'),
      input = document.createElement('textarea'),
      buttons = node('div', '', 'actions'),
      href = safeHref(job.url);
    input.rows = 10;
    input.maxLength = 60000;
    input.value = drafts.get(job.id) || '';
    input.addEventListener('input', () => drafts.set(job.id, input.value));
    el.addEventListener('submit', event => {
      event.preventDefault();
      action(status, async () => {
        const jd = jdText(input.value).trim();
        if (!jd) throw new Error('请先粘贴 JD');
        await save({ job, saved }, jd);
        status.dataset.focus = NEXT;
      });
    });
    if (href) {
      const link = node('a', '打开官网 ↗', 'button-link');
      Object.assign(link, { href, target: '_blank', rel: 'noreferrer noopener' });
      // Back from the employer page, the text can be pasted at once.
      link.addEventListener('click', () => input.focus());
      buttons.append(link);
    }
    buttons.append(
      node('button', '保存并看下一个', 'primary'),
      button('跳过', () => {
        skipped.add(job.id);
        advance();
      }),
      button('不感兴趣，隐藏', () =>
        action(status, async () => {
          await hide({ job, saved });
          status.dataset.focus = NEXT;
        })
      )
    );
    label.append(input);
    el.append(label, buttons);
    return el;
  }
  return {
    get on() {
      return on;
    },
    start() {
      reset(true);
      redraw();
      document.querySelector(NEXT)?.focus();
    },
    stop: () => reset(false),
    // Called with every redraw of the list. The form stays as it is while its posting is still the one to fill.
    draw(entries) {
      if (!on) return;
      if (company && !entries.some(({ job }) => job.company === company)) company = '';
      const entry = nextToFill(entries, { company, skipped, current }),
        left = entries.filter(({ job }) => !skipped.has(job.id)).length;
      current = entry?.job.id || null;
      header.replaceChildren(
        node('strong', `逐个补 JD · 还有 ${left} 个` + (skipped.size ? ` · 已跳过 ${entries.length - left} 个` : '')),
        ...(entries.length ? [companyPicker(entries)] : []),
        button('退出', () => {
          reset(false);
          redraw();
        })
      );
      const key = entry ? `${entry.job.id} ${entry.saved?.id || ''}` : 'done ' + entries.length;
      if (key === shown) return;
      shown = key;
      if (entry) {
        const { job } = entry;
        posting.replaceChildren(
          node('p', job.company, 'company-name'),
          node('h3', job.title),
          node('p', job.location || '地点未知', 'card-location'),
          factBadges(job),
          form(entry)
        );
        return;
      }
      posting.replaceChildren(node('p', entries.length ? '这一轮看完了。' : '当前筛选下没有缺 JD 的岗位。'));
      if (entries.length)
        posting.append(
          button('重看跳过的', () => {
            skipped.clear();
            advance();
          })
        );
    }
  };
}
