import { node } from './dom.js';
export function renderFiles(
  container,
  files,
  { trash = false, parse, download, remove, restore, purge, classify, view, deactivate, unbind } = {}
) {
  container.replaceChildren();
  if (!files.length) container.append(node('p', trash ? '回收站为空。' : '暂未保存文件。', 'empty'));
  const groups = new Map();
  for (const [kind, label] of [
    ['resume', 'Resume · 简历'],
    ['cover', 'Cover Letter · 求职信'],
    ['unknown', '待分类 · 旧文件']
  ]) {
    // Cover letters are no longer uploaded; show the group only for ones kept from before.
    if (kind !== 'resume' && !files.some(f => (f.kind || 'unknown') === kind)) continue;
    const section = node('section', '', 'file-group');
    section.dataset.kind = kind;
    section.append(node('h3', label));
    container.append(section);
    groups.set(kind, section);
    if (!files.some(f => (f.kind || 'unknown') === kind))
      section.append(node('p', trash ? '没有此类归档文件。' : '暂无此类文件。', 'empty'));
  }
  for (const file of files) {
    const row = node('div', '', 'file-row'),
      text = node('div', ''),
      name = node('strong', file.name),
      meta = node(
        'small',
        `${file.format.toUpperCase()} · ${Math.ceil(file.size / 1024)} KB · ${new Date(file.created).toLocaleString()} · 版本 ${file.id.slice(0, 8)} · ${file.origin?.label || '文件'}`
      );
    text.append(name, meta);
    row.append(text);
    const actions = node('div', '', 'actions');
    row.append(actions);
    const button = (label, fn) => {
      const b = node('button', label);
      b.type = 'button';
      b.setAttribute('aria-label', `${label} ${file.name}`);
      b.onclick = async () => {
        b.disabled = true;
        try {
          await fn(b);
        } finally {
          b.disabled = false;
        }
      };
      actions.append(b);
      return b;
    };
    if (view) button('预览', b => view(file, b));
    // Two-step confirmation shared by "move to trash" and "delete permanently".
    const confirmStep = (opener, label, message, yesLabel, run) => {
      const confirm = node('div', '', 'file-delete-confirm');
      confirm.hidden = true;
      confirm.setAttribute('role', 'group');
      confirm.setAttribute('aria-label', label);
      confirm.append(node('p', message));
      const cancel = node('button', '取消');
      cancel.type = 'button';
      cancel.onclick = () => {
        confirm.hidden = true;
        opener.focus();
      };
      const yes = node('button', yesLabel);
      yes.type = 'button';
      yes.onclick = async () => {
        yes.disabled = true;
        cancel.disabled = true;
        try {
          await run();
        } finally {
          yes.disabled = false;
          cancel.disabled = false;
        }
      };
      confirm.append(cancel, yes);
      row.append(confirm);
      return confirm;
    };
    if (trash) {
      button('还原', () => restore(file));
      text.append(node('small', `移入回收站：${new Date(file.deletedAt).toLocaleString()} · 文件内容仍保留`));
      if (purge) {
        const purgeButton = button('彻底删除', () => {
          confirm.hidden = false;
          confirm.querySelector('button').focus();
        });
        purgeButton.classList.add('danger');
        const confirm = confirmStep(
          purgeButton,
          '确认彻底删除文件',
          `彻底删除「${file.name}」（${file.format.toUpperCase()}）？文件内容和解析文字会从工作区删除，无法还原；之前导出的本机备份不受影响。`,
          '确认彻底删除',
          () => purge(file)
        );
        confirm.classList.add('danger');
        if (file.purgeBlocked) {
          purgeButton.dataset.fileDeleteBlocked = 'true';
          purgeButton.disabled = true;
          text.append(node('small', file.purgeBlocked));
        }
      }
    } else {
      // Parsing is the first step of choosing a scoring baseline; say so on the button.
      if (file.kind === 'resume') button('设为基准简历', () => parse(file));
      const roles = [
        ...(file.baselineTracks || []).map(track => (track === 'cs' ? 'CS' : 'Data') + ' 基准'),
        ...(file.scoring ? ['旧版评分简历'] : [])
      ];
      if (roles.length) {
        const tags = node('span', '', 'file-roles');
        tags.append(...roles.map(role => node('span', role, 'file-role')));
        name.after(tags);
      }
      button('下载', () => download(file));
      if ((file.kind || 'unknown') === 'unknown' && classify) {
        if (file.kindConflict) text.append(node('small', '历史中同时用于简历和求职信；保留历史，不自动归类。'));
        else {
          button('归为简历', () => classify(file, 'resume'));
          button('归为求职信', () => classify(file, 'cover'));
        }
      }
      // The block reason comes with the action that clears it, so the file can be deleted next.
      if (file.useKind === 'active' && deactivate) button('停用评分', () => deactivate(file));
      if (file.useKind === 'binding' && unbind) button('解除绑定', () => unbind(file));
      const removeButton = button('删除', () => {
        confirm.hidden = false;
        confirm.querySelector('button').focus();
      });
      const confirm = confirmStep(
        removeButton,
        '确认删除文件',
        `将「${file.name}」（${file.format.toUpperCase()}）移入回收站？可以还原，历史引用和原文件内容不变；不再用于新的材料选择。`,
        '确认移入回收站',
        () => remove(file)
      );
      if (file.deleteBlocked) {
        removeButton.dataset.fileDeleteBlocked = 'true';
        removeButton.disabled = true;
        text.append(node('small', file.deleteBlocked));
      }
    }
    groups.get(file.kind || 'unknown').append(row);
  }
}
