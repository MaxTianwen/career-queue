import { $, node } from './dom.js';
import { schoolFacts } from './school-parts.js';
import { action, api } from './session.js';

const needsAttention = row => ['candidates', 'invalid'].includes(row.category) || Boolean(row.sourceChanged);

// The candidates found for one school posting and why each was suggested.
function candidateEvidence(item) {
  const detail = node('details', '');
  detail.append(node('summary', `对照依据 · ${item.candidates.length} 个候选`));
  for (const candidate of item.candidates) {
    detail.append(
      node('strong', candidate.title),
      node(
        'p',
        `${candidate.location || '地点待核对'} · ${candidate.requisitionId || '招聘编号未提供'} · ${candidate.termLabel || '批次待核对'}`
      ),
      node('p', [...candidate.reasons, ...candidate.conflicts].join('；')),
      node('small', candidate.sourceNote)
    );
    if (candidate.kind === 'saved')
      detail.append(
        node(
          'p',
          `${candidate.employerSubmitted ? '官网已有本人提交记录' : '官网尚无本人提交记录'}；${candidate.schoolSubmitted ? '学校已有本人提交记录' : '学校尚无本人提交记录'}`
        )
      );
  }
  return detail;
}

// After an import: rows that may match a saved or public posting, for the person to decide.
// saved() reloads the pages that show links; sourceText() is the text now in the import box.
export function schoolCompare({ openButton, maintenanceButton, sourceText, saved }) {
  let preview = null,
    originalText = '',
    requestId = crypto.randomUUID(),
    limit = 20;
  const choices = new Map(),
    confirmation = $('#school-confirmed');
  function invalidate() {
    preview = null;
    choices.clear();
    confirmation.checked = false;
    $('#school-preview').hidden = true;
    $('#school-results').replaceChildren();
    $('#school-warnings').replaceChildren();
    requestId = crypto.randomUUID();
  }
  function count() {
    $('#school-selection-count').textContent = `已选择 ${choices.size} 条（包含筛选后隐藏的选择）`;
  }
  // What to do with a posting that has no saved link yet.
  function choiceField(item, row) {
    const label = node('label', `学校 ${row.id} 的处理方式`),
      select = document.createElement('select');
    select.append(new Option('暂不处理', ''), new Option('保存为独立学校候选（无官网 JD）', 'new'));
    for (const candidate of item.candidates)
      select.append(
        new Option(
          `${candidate.kind === 'saved' ? '关联已保存' : '保存公开候选并关联'}：${candidate.company} · ${candidate.title}${candidate.linkedId ? ' · 已有关联' : ''}`,
          candidate.target
        )
      );
    const other = document.createElement('optgroup');
    other.label = '其他本人已保存职位（请仔细核对）';
    for (const job of preview.savedJobs.filter(
      job => !item.candidates.some(candidate => candidate.target === `saved:${job.id}`)
    ))
      other.append(new Option(`${job.company} · ${job.title}`, `saved:${job.id}`));
    if (other.children.length) select.append(other);
    select.value = choices.get(item.index) || '';
    select.addEventListener('change', () => {
      if (select.value) choices.set(item.index, select.value);
      else choices.delete(item.index);
      confirmation.checked = false;
      requestId = crypto.randomUUID();
      count();
    });
    label.append(select);
    return label;
  }
  function resultCard(item) {
    const card = node('article', '');
    card.className = 'recommendation-card';
    if (!item.row) {
      card.append(node('p', item.error));
      return card;
    }
    const row = item.row;
    if (item.eligibilityExclusion) {
      card.append(
        node('h3', row.title),
        schoolFacts(row),
        node('p', '已按公民限制排除 · ' + (item.eligibilityExclusion.evidence || []).join(' '))
      );
      return card;
    }
    card.append(
      node(
        'small',
        { linked: '本账号已保存关联', candidates: '找到候选 · 需要本人核对', unmatched: '当前结果未找到对应候选' }[
          item.category
        ]
      ),
      node('h3', row.title),
      schoolFacts(row)
    );
    if (item.expired) card.append(node('p', '学校截止已过；保留对照与历史，不代表仍可申请。'));
    if (item.warning) card.append(node('p', item.warning));
    if (item.relatedSchoolIds.length)
      card.append(node('p', `同一雇主编号还出现在学校 ID ${item.relatedSchoolIds.join('、')}，不自动合并。`));
    if (item.linked) {
      card.append(openButton(item.linked.jobId));
      if (item.sourceChanged) {
        card.append(node('p', '本次来源与已保存资料不同；已保留旧资料，不自动覆盖。'));
        const detail = node('details', '');
        detail.append(node('summary', '查看已保存的学校资料'), schoolFacts(item.linked.row));
        card.append(detail);
        card.append(maintenanceButton(item.linked, row));
      }
    } else {
      card.append(choiceField(item, row));
    }
    if (item.candidates.length) card.append(candidateEvidence(item));
    if (!item.candidates.length)
      card.append(
        node(
          'p',
          preview.searchedAt
            ? '本次已接入来源未找到；不能据此判断岗位关闭。'
            : '尚无公开发现结果，可先保存学校候选，之后补充 JD。'
        )
      );
    return card;
  }
  function draw() {
    if (!preview) return;
    const filter = $('#school-preview-filter').value;
    const rows = preview.rows.filter(
      row => filter === 'all' || (filter === 'attention' ? needsAttention(row) : row.category === filter)
    );
    $('#school-results').replaceChildren();
    count();
    for (const item of rows.slice(0, limit)) $('#school-results').append(resultCard(item));
    $('#school-more').hidden = rows.length <= limit;
    if (!rows.length) $('#school-results').append(node('p', '当前筛选下没有记录。'));
  }
  $('#school-save-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#school-status', async () => {
      if (!preview || sourceText() !== originalText) throw new Error('请先预览当前原文');
      if (!choices.size) throw new Error('请为至少一条学校职位选择处理方式');
      const result = await api('/api/school/import', {
        method: 'POST',
        value: {
          text: originalText,
          fingerprint: preview.fingerprint,
          selections: [...choices].map(([index, target]) => ({ index, target })),
          confirmed: confirmation.checked,
          requestId
        }
      });
      invalidate();
      try {
        await saved();
        $('#school-status').textContent = `已保存 ${result.saved.length} 条学校关联；尚未改变任何提交状态。`;
      } catch {
        $('#school-status').textContent =
          `已保存 ${result.saved.length} 条，列表刷新失败；点击刷新已保存关联，无需重复保存。`;
      }
    });
  });
  $('#school-preview-filter').addEventListener('change', () => {
    limit = 20;
    draw();
  });
  $('#school-more').addEventListener('click', () => {
    limit += 20;
    draw();
  });
  $('#school-clear-choices').addEventListener('click', () => {
    choices.clear();
    confirmation.checked = false;
    requestId = crypto.randomUUID();
    draw();
  });
  return {
    active: () => Boolean(preview),
    invalidate,
    // Only shown when some row still needs a decision; the list import itself is already saved.
    show(result, text) {
      invalidate();
      preview = result;
      originalText = text;
      limit = 20;
      const conflicts = preview.rows.some(needsAttention);
      $('#school-preview').hidden = !conflicts;
      if (conflicts) {
        $('#school-tab').hidden = false;
        $('#school-tab').open = true;
      }
      $('#school-preview-filter').value = 'attention';
      $('#school-warnings').replaceChildren(...preview.errors.map(v => node('p', v)));
      draw();
    },
    clear() {
      invalidate();
      originalText = '';
      $('#school-preview-filter').value = 'all';
    }
  };
}
