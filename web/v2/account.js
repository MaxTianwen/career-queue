import { $, node } from './dom.js';
import { action, api } from './session.js';

// Sign-in, registration, password and account management.
// signedIn(result) opens the workspace; signOut(message) clears it and tells the other tabs.
export function accountPages({ signedIn, signOut, announce }) {
  let registering = false;
  function registrationState(settings) {
    $('#auth-toggle').hidden = !settings?.registrationOpen;
    $('#auth-invite').hidden = !settings;
    $('#registration-status').textContent = !settings
      ? '注册状态读取失败，请刷新页面重试；已有账号仍可尝试登录。'
      : settings.registrationOpen
        ? '开放自行注册：最多30个普通账号。'
        : '未开放自行注册。忘记密码需要在本机恢复。';
  }
  function authMode(value, invite = false) {
    registering = value;
    $('#auth-invite').textContent = value ? '返回登录' : '已有邀请码？使用邀请注册';
    $('#invitation-field').hidden = !invite;
    $('#auth-form').elements.invitation.required = invite;
    $('#auth-form').elements.invitation.value = '';
    $('#auth-title').textContent = registering ? '注册普通账号' : '登录工作区';
    $('#auth-submit').textContent = registering ? '注册并登录' : '登录';
    $('#auth-toggle').textContent = registering ? '已有账号？返回登录' : '没有账号？自行注册';
    $('#auth-form').elements.password.autocomplete = registering ? 'new-password' : 'current-password';
    $('#auth-status').textContent = '';
  }
  $('#auth-toggle').addEventListener('click', () => authMode(!registering));
  $('#auth-invite').addEventListener('click', () => {
    authMode(!registering, !registering);
    $('#auth-form').elements.username.focus();
  });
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
    return `数据备份：每天自动一次，保留最近 7 份自动备份。上次备份 ${last}，共 ${count} 份，位于 private/v2-backups。`;
  }
  $('#admin-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#admin-status', async () => {
      const registrationOpen = event.target.elements.registrationOpen.value === 'true';
      await api('/api/admin/registration', { method: 'PUT', value: { registrationOpen } });
      registrationState(await api('/api/registration'));
      if (!registrationOpen) authMode(false);
      $('#admin-status').textContent = registrationOpen ? '已开放注册' : '已关闭注册；已有账号仍可登录';
    });
  });
  $('#auth-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#auth-status', async () => {
      const form = event.target;
      const result = await api(registering ? '/api/register' : '/api/login', {
        method: 'POST',
        value: {
          username: form.elements.username.value,
          password: form.elements.password.value,
          ...(!$('#invitation-field').hidden ? { invitation: form.elements.invitation.value.trim() } : {})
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
  async function securityLists() {
    const [invitations, users] = await Promise.all([api('/api/admin/invitations'), api('/api/admin/accounts')]);
    const list = $('#invitation-list');
    list.replaceChildren(node('h4', '邀请'));
    if (!invitations.length) list.append(node('p', '尚无邀请', 'muted'));
    for (const invite of invitations) {
      const row = node('p'),
        active = !invite.usedBy && !invite.revoked && invite.expires > Date.now();
      row.append(
        node(
          'span',
          invite.username +
            ' · ' +
            (invite.usedBy ? '已使用' : invite.revoked ? '已撤销' : active ? '待使用' : '已过期') +
            ' · ' +
            new Date(invite.expires).toLocaleString()
        )
      );
      if (active) {
        const button = node('button', '撤销邀请');
        button.type = 'button';
        button.addEventListener('click', () => {
          if (!window.confirm('撤销 ' + invite.username + ' 的邀请？')) return;
          action('#security-status', async () => {
            await api('/api/admin/invitations/' + invite.id + '/revoke', {
              method: 'POST',
              value: { confirmed: true }
            });
            $('#invite-result').hidden = true;
            $('#invite-result input').value = '';
            delete $('#invite-form').dataset.requestId;
            await securityLists();
            $('#security-status').textContent = '邀请已撤销';
          });
        });
        row.append(button);
      }
      list.append(row);
    }
    const accounts = $('#account-list');
    accounts.replaceChildren(node('h4', '账号'));
    for (const user of users) {
      const row = node('p');
      row.append(
        node(
          'span',
          user.username + ' · ' + (user.role === 'admin' ? '管理员' : user.disabledAt !== null ? '已停用' : '普通账号')
        )
      );
      if (user.role === 'member') {
        const disabled = user.disabledAt === null,
          button = node('button', disabled ? '停用账号' : '恢复账号');
        button.type = 'button';
        button.addEventListener('click', () => {
          if (!window.confirm((disabled ? '停用 ' : '恢复 ') + user.username + '？原数据保留，旧会话将失效。')) return;
          action('#security-status', async () => {
            await api('/api/admin/accounts/' + user.id + '/status', {
              method: 'PUT',
              value: { disabled, revision: user.revision, confirmed: true }
            });
            await securityLists();
            $('#security-status').textContent = disabled ? '账号已停用，原数据保留' : '账号已恢复，请本人重新登录';
          });
        });
        row.append(button);
      }
      accounts.append(row);
    }
  }
  $('#security-reload').addEventListener('click', () =>
    action('#security-status', async () => {
      await securityLists();
      $('#security-status').textContent = '邀请与账号已刷新';
    })
  );
  $('#invite-form').elements.username.addEventListener('input', () => {
    delete $('#invite-form').dataset.requestId;
  });
  $('#invite-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#security-status', async () => {
      const form = event.target;
      if (!form.elements.confirmed.checked) throw Error('请确认创建邀请');
      $('#invite-result').hidden = true;
      $('#invite-result input').value = '';
      const requestId = form.dataset.requestId || (form.dataset.requestId = crypto.randomUUID());
      const result = await api('/api/admin/invitations', {
        method: 'POST',
        value: { username: form.elements.username.value.trim(), confirmed: true, requestId }
      });
      delete form.dataset.requestId;
      $('#invite-result input').value = result.code;
      $('#invite-result').hidden = false;
      form.reset();
      $('#security-status').textContent = '邀请已创建；仅显示一次，有效期24小时。';
      try {
        await securityLists();
      } catch {
        $('#security-status').textContent = '邀请已创建，但列表刷新失败；请保存上方邀请码，不要重复创建。';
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
    showRegistration: registrationState,
    showAdmin(registration, backup) {
      if (registration) {
        $('#admin-form').elements.registrationOpen.value = String(registration.registrationOpen);
        $('#account-management').hidden = false;
      }
      if (backup) $('#backup-status').textContent = backupText(backup);
    },
    // Runs after every form was reset.
    clear() {
      $('#admin-panel').hidden = true;
      $('#admin-panel').open = false;
      $('#account-management').hidden = true;
      $('#invitation-list').replaceChildren();
      $('#account-list').replaceChildren();
      $('#invite-result').hidden = true;
      $('#invite-result input').value = '';
      delete $('#invite-form').dataset.requestId;
      authMode(false);
    }
  };
}
