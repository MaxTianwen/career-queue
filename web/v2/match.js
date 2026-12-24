import { node } from './dom.js';
import { scoreRing } from './opportunity.js';
import { action, api, session } from './session.js';

export const ringContext = match => ({
  reason: match?.reason || '',
  needsResume: Boolean(match?.selection && !match.selection.ready && !match.missingJd),
  missingJd: Boolean(match?.missingJd),
  limited: Boolean(match?.limited)
});
// Match score, its evidence and the per-posting resume choice. changed() runs after a new choice is saved.
export function matchViews({ changed }) {
  function matchView(match, job, { showScore = true } = {}) {
    const box = node('div', '', 'match-view');
    if (showScore) box.append(scoreRing(match?.score, ringContext(match)));
    if (!match) return box;
    if (match.selection) {
      const s = match.selection;
      box.append(
        node(
          'p',
          s.classification.label +
            ' · ' +
            ({ manual: '单岗覆盖', legacy: '旧版单简历', best: '取较高分' }[s.mode] || '按JD职责选择'),
          'resume-routing-summary'
        ),
        node('p', s.reason || s.classification.basis, 'muted')
      );
      for (const line of Object.values(s.classification.evidence).flat()) box.append(node('small', 'JD依据：' + line));
    }
    if (job) {
      const choose = node('button', '选择／覆盖本岗简历');
      choose.type = 'button';
      choose.addEventListener('click', () => openResumeChoice(job, box));
      box.append(choose);
    }

    if (match.limited)
      box.append(node('p', '依据不足：JD 里只识别到很少的要求，这个分数仅供参考，排序时放在后面。', 'muted'));
    if (match.reason && match.reason !== match.selection?.reason) box.append(node('p', match.reason, 'muted'));
    if (match.source)
      box.append(
        node(
          'small',
          `基于 ${match.source.name} · 简历 ${match.source.textHash.slice(0, 8)} · JD ${match.source.jdHash.slice(0, 8)}`
        )
      );
    if (typeof match.score === 'number' && Number.isFinite(match.score)) {
      const detail = document.createElement('details');
      detail.append(node('summary', '匹配依据与未体现要求'));
      detail.append(
        node('p', '这是本地规则的文字覆盖参考，不是雇主 ATS 分数或录取概率；简历未体现不等于不会。', 'muted')
      );
      for (const item of [...(match.matched || []), ...(match.gaps || [])]) {
        detail.append(
          node(
            'strong',
            `${item.name}${item.optional ? '（加分项）' : ''} · ${item.level > 0 ? (item.level < 1 ? '基础接触' : '有证据') : '未体现'}`
          )
        );
        detail.append(node('p', item.evidence || '当前简历没有对应文字', 'quote'));
        for (const requirement of item.jdEvidence || []) detail.append(node('p', `JD：${requirement.quote}`, 'quote'));
      }
      box.append(detail);
    }
    return box;
  }
  async function openResumeChoice(job, box) {
    const ticket = session.epoch;
    if (box.querySelector('.resume-choice')) return;
    const panel = node('div', '', 'resume-choice'),
      status = node('p');
    box.append(panel);
    try {
      const files = await api('/api/files');
      if (ticket !== session.epoch) return;
      const select = node('select');
      select.setAttribute('aria-label', '本岗简历原件');
      select.add(new Option('恢复按JD自动选择', ''));
      for (const f of files.filter(f => f.kind !== 'cover' && f.origin.kind === 'uploaded'))
        select.add(new Option(f.name, f.id));
      const preview = node('pre'),
        confirmed = node('input');
      confirmed.type = 'checkbox';
      const label = node('label', '我已核对文字并确认本岗使用该原件（评分与导出同步）');
      label.append(confirmed);
      let parsed = null;
      select.addEventListener('change', async () => {
        parsed = null;
        confirmed.checked = false;
        preview.textContent = '';
        if (!select.value) return;
        try {
          const id = select.value,
            value = await api('/api/files/' + id + '/parse', { method: 'POST', value: {} });
          if (ticket === session.epoch && select.value === id) {
            parsed = value;
            preview.textContent = value.text;
          }
        } catch (e) {
          status.textContent = e.message;
        }
      });
      const save = node('button', '保存本岗选择');
      save.type = 'button';
      save.addEventListener('click', () =>
        action(status, async () => {
          if (select.value && (!parsed || !confirmed.checked)) throw Error('请核对提取文字并勾选确认');
          const saved =
            job.id.length === 36
              ? job
              : await api('/api/recommendations/' + job.id + '/prepare', { method: 'POST', value: {} });
          await api('/api/jobs/' + saved.id + '/resume-selection', {
            method: 'PUT',
            value: select.value
              ? { fileId: parsed.fileId, fileSha: parsed.fileSha, textHash: parsed.textHash, confirmed: true }
              : { fileId: null }
          });
          await changed();
        })
      );
      panel.append(select, preview, label, save, status);
    } catch (e) {
      status.textContent = e.message;
      panel.append(status);
    }
  }
  return matchView;
}
