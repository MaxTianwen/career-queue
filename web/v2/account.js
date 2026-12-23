import { $ } from './dom.js';
import { action, api } from './session.js';

// Sign-in, password change and the backup status.
// signedIn(result) opens the workspace; signOut(message) clears it and tells the other tabs.
export function accountPages({ signedIn, signOut, announce }) {
  $('#password-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#password-status', async () => {
      const form = event.target;
      try {
        if (!form.elements.saved.checked) throw new Error('请先保存其他页面的修改，再确认退出登录');
        await api('/api/account/password', {
          method: 'POST',
          value: Object.fromEntries(
            ['currentPassword', 'newPassword', 'confirmPassword'].map(name => [name, form.elements[name].value])
          )
        });
        signOut('密码已修改，请用新密码重新登录。');
        announce();
        $('#auth-form').elements.username.focus();
      } finally {
        for (const name of ['currentPassword', 'newPassword', 'confirmPassword']) form.elements[name].value = '';
      }
    });
  });
  function backupText({ enabled, count, lastBackup }) {
    if (!enabled) return '本次启动未开启自动备份。';
    const last = lastBackup ? new Date(lastBackup).toLocaleString() : '尚无';
    return `每天自动备份一次，保留最近 7 份自动备份。上次备份 ${last}，共 ${count} 份，位于 private/v2-backups。`;
  }
  $('#auth-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#auth-status', async () => {
      const form = event.target;
      const result = await api('/api/login', {
        method: 'POST',
        value: {
          username: form.elements.username.value,
          password: form.elements.password.value
        }
      });
      form.elements.password.value = '';
      announce();
      try {
        await signedIn(result);
      } catch (error) {
        signOut(`账号已登录，但工作区读取失败。请重新登录重试：${error.message}`);
      }
    });
  });
  $('#logout').addEventListener('click', () =>
    action('#notice', async () => {
      await api('/api/logout', { method: 'POST', value: {} });
      signOut('已退出登录。');
      announce();
      $('#auth-form').elements.username.focus();
    })
  );
  return {
    showBackup(backup) {
      $('#backup-panel').hidden = !backup;
      if (backup) $('#backup-status').textContent = backupText(backup);
    },
    clear() {
      $('#backup-panel').hidden = true;
      $('#backup-status').textContent = '';
    }
  };
}
