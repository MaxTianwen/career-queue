// Wording shared by the posting page, the records page and the opportunity cards.
export const channels = {
  unknown: '待确认',
  employer: '官网',
  school: '学校',
  linkedin: 'LinkedIn',
  both: '官网 + 学校',
  'school-only': '仅学校'
};

export function submissionSummary(records = []) {
  if (!records.length) return '尚未记录实际提交';
  return records
    .map(row => {
      const source =
        row.source === 'school-portal'
          ? '学校 Portal 状态'
          : row.source === 'manual-confirmation'
            ? '本人确认已提交'
            : '已记录提交（来源待核实）';
      return `${channels[row.channel] || '渠道待确认'}：${row.date || '提交日期未知'}，${source}`;
    })
    .join('；');
}

export function localDate(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
}
// One line per submission: channel, date, the files sent and any receipt.
export function submissionLine(record) {
  return [
    channels[record.channel] || '渠道待确认',
    record.date || '提交日期未知',
    record.source === 'school-portal' ? '学校 Portal 状态' : null,
    record.resumeName ? '简历：' + record.resumeName : null,
    record.coverName ? '求职信：' + record.coverName : null,
    record.receipt || null
  ]
    .filter(Boolean)
    .join(' · ');
}
// Text handed to Claude (outside Career Queue) to tailor a resume and cover letter.
export function claudeBrief(job) {
  const lines = [`Company: ${job.company}`, `Position: ${job.title}`];
  if (job.location) lines.push(`Location: ${job.location}`);
  if (job.url) lines.push(`Posting: ${job.url}`);
  lines.push('', 'Job description:', job.jd?.trim() || '(not saved yet)');
  return lines.join('\n');
}
// The Clipboard API can be denied (permissions, embedded views); fall back to a selection copy.
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {}
  const box = document.createElement('textarea');
  box.value = text;
  box.readOnly = true;
  box.style.cssText = 'position:fixed;opacity:0';
  document.body.append(box);
  box.select();
  const copied = document.execCommand('copy');
  box.remove();
  if (!copied) throw new Error('浏览器不允许写入剪贴板，请手动复制岗位信息');
}
