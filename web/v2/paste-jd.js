import { node } from './dom.js';
import { jdText } from './jd-text.js';
import { action } from './session.js';

// "粘贴 JD" for a card without a description: returns the button, and opens a small form in the card.
// drafts keeps unsaved text by posting id, so redrawing the list does not lose it.
export function pasteJdForm({ drafts, id, status, save }) {
  const open = node('button', '粘贴 JD');
  open.type = 'button';
  open.className = 'paste-jd-button';
  function show(focus) {
    open.hidden = true;
    const form = node('form', '', 'paste-jd'),
      label = node('label', '从官网复制整段职位描述'),
      input = document.createElement('textarea'),
      buttons = node('div', '', 'actions'),
      submit = node('button', '保存并评分', 'primary'),
      cancel = node('button', '取消');
    input.rows = 8;
    input.maxLength = 60000;
    input.value = drafts.get(id) || '';
    input.addEventListener('input', () => drafts.set(id, input.value));
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      drafts.delete(id);
      form.remove();
      open.hidden = false;
      open.focus();
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      action(status, async () => {
        const jd = jdText(input.value).trim();
        if (!jd) throw new Error('请先粘贴 JD');
        await save(jd);
        status.textContent = '';
      });
    });
    label.append(input);
    buttons.append(submit, cancel);
    form.append(label, buttons);
    status.before(form);
    if (focus) input.focus();
  }
  open.addEventListener('click', () => {
    drafts.set(id, '');
    show(true);
  });
  // The caller adds the status line last, so an unfinished form is put back after that.
  if (drafts.has(id)) queueMicrotask(() => show(false));
  return open;
}
