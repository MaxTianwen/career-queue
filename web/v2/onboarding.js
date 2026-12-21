// First-run checklist on 发现机会. It hides itself once every step is done or when dismissed.
const KEY = 'cq-onboarding-dismissed';

export function onboardingSteps({ baseline, catalogue, prepared }) {
  return [
    {
      id: 'baseline',
      label: '设置基准简历',
      hint: '上传简历后设为 CS 或 Data 基准，岗位才有匹配分。',
      done: baseline,
      action: '去设置'
    },
    {
      id: 'catalogue',
      label: '刷新岗位',
      hint: '读取公开实习索引和雇主招聘板，约需几分钟。',
      done: catalogue,
      action: '刷新岗位'
    },
    {
      id: 'prepared',
      label: '选岗并登记投递',
      hint: '点「复制给 Claude」定制材料，在外部投递后，到岗位详情里记录所用简历。',
      done: prepared
    }
  ];
}

export function renderOnboarding(host, state, { storage, actions }) {
  let dismissed = false;
  try {
    dismissed = storage?.getItem(KEY) === '1';
  } catch {}
  const steps = onboardingSteps(state);
  host.replaceChildren();
  host.hidden = dismissed || steps.every(step => step.done);
  if (host.hidden) return;
  const heading = document.createElement('div');
  heading.className = 'onboarding-heading';
  const title = document.createElement('h2');
  title.textContent = `开始使用 · ${steps.filter(step => step.done).length}/${steps.length}`;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'quiet';
  close.textContent = '不再显示';
  close.addEventListener('click', () => {
    try {
      storage?.setItem(KEY, '1');
    } catch {}
    host.hidden = true;
  });
  heading.append(title, close);
  const list = document.createElement('ol');
  for (const step of steps) {
    const item = document.createElement('li');
    item.dataset.done = String(step.done);
    const text = document.createElement('div'),
      label = document.createElement('strong'),
      hint = document.createElement('span');
    label.textContent = (step.done ? '✓ ' : '') + step.label;
    hint.textContent = step.hint;
    text.append(label, hint);
    item.append(text);
    if (!step.done && step.action && actions[step.id]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = step.action;
      button.addEventListener('click', actions[step.id]);
      item.append(button);
    }
    list.append(item);
  }
  host.append(heading, list);
}
