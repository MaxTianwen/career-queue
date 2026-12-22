import { $, node } from './dom.js';
import { action, api } from './session.js';

// Sign-in, registration, email verification, password and account management.
// signedIn(result) opens the workspace; signOut(message) clears it and tells the other tabs.
export function accountPages({ signedIn, signOut, announce }) {
  let emailEnabled = false,
    emailReady = false,
    registering = false;
  function registrationState(settings) {
    emailEnabled = !!settings?.emailVerification;
    emailReady = !!settings?.emailReady;
    $('#email-tools').hidden = !emailEnabled;
    $('#auth-toggle').hidden = !settings?.registrationOpen || (emailEnabled && !emailReady);
    $('#registration-status').textContent = !settings
      ? '注册状态读取失败，请刷新页面重试；已有账号仍可尝试登录。'
      : emailEnabled && !emailReady
        ? '暂不开放注册。邮件尚未接入，忘记密码请联系维护人员。'
        : settings.registrationOpen
          ? emailEnabled
            ? '注册后验证邮箱，再登录。'
            : '开放自行注册：最多30个普通账号。'
          : '当前尚未开放自行注册；已有账号仍可登录。';
  }
  function authMode(value, invite = false) {
    registering = value;
    $('#email-status').textContent = '';
    $('#auth-email-field').hidden = !(registering && emailEnabled);
    $('#auth-form').elements.email.required = registering && emailEnabled;
    $('#auth-password-field').hidden = registering && emailEnabled;
    $('#auth-form').elements.password.required = !(registering && emailEnabled);
    $('#auth-invite').textContent = value ? '返回登录' : '已有邀请码？使用邀请注册';
    $('#invitation-field').hidden = !invite;
    $('#auth-form').elements.invitation.required = invite;
    $('#auth-form').elements.invitation.value = '';
    $('#auth-title').textContent = registering ? '注册普通账号' : '登录工作区';
    $('#auth-submit').textContent = registering ? (emailEnabled ? '申请验证邮件' : '注册并登录') : '登录';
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
          ...(registering && emailEnabled ? { email: form.elements.email.value } : {}),
          ...(!$('#invitation-field').hidden ? { invitation: form.elements.invitation.value.trim() } : {})
        }
      });
      form.elements.password.value = '';
      if (registering && emailEnabled) {
        $('#email-tools').open = true;
        $('#email-form').elements.username.value = form.elements.username.value;
        $('#email-form').elements.email.value = form.elements.email.value;
        $('#email-form').elements.action.value = 'verify';
        emailMode();
        $('#auth-status').textContent = result.message;
        $('#auth-status').dataset.focus = '#email-code-field input';
        return;
      }
      announce();
      try {
        await signedIn(result);
      } catch (error) {
        signOut(`账号已登录，但工作区读取失败。请重新登录重试：${error.message}`);
      }
    });
  });
  function emailMode() {
    const form = $('#email-form'),
      kind = form.elements.action.value,
      finish = ['verify', 'reset'].includes(kind);
    for (const [id, name, show] of [
      ['email-name-field', 'username', kind === 'resend'],
      ['email-address-field', 'email', !finish],
      ['email-code-field', 'code', finish],
      ['email-password-field', 'password', finish],
      ['email-confirm-field', 'confirmPassword', finish]
    ]) {
      $('#' + id).hidden = !show;
      form.elements[name].required = show;
    }
    $('#email-submit').textContent = {
      verify: '验证邮箱并创建账号',
      resend: '重发验证邮件',
      request: '申请找回邮件',
      reset: '重置密码并退出旧会话'
    }[kind];
    $('#email-status').textContent = '';
  }
  $('#email-form').elements.action.addEventListener('change', () => {
    for (const name of ['code', 'password', 'confirmPassword']) $('#email-form').elements[name].value = '';
    emailMode();
  });
  $('#email-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#email-status', async () => {
      const form = event.target,
        kind = form.elements.action.value,
        finish = ['verify', 'reset'].includes(kind);
      const path = {
        verify: '/api/email/verify',
        resend: '/api/email/resend',
        request: '/api/password/request',
        reset: '/api/password/reset'
      }[kind];
      const value = Object.fromEntries(
        (finish ? ['code', 'password', 'confirmPassword'] : kind === 'resend' ? ['username', 'email'] : ['email']).map(
          name => [name, form.elements[name].value]
        )
      );
      const result = await api(path, { method: 'POST', value });
      if (finish) {
        for (const name of ['code', 'password', 'confirmPassword']) form.elements[name].value = '';
        authMode(false);
        announce();
        $('#email-status').dataset.focus = '#auth-form input[name=username]';
      }
      $('#email-status').textContent = result.message;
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
    showRegistration(settings) {
      registrationState(settings);
      $('#auth-invite').hidden = !settings?.securityVersion || (emailEnabled && !emailReady);
    },
    showAdmin(registration, backup) {
      if (registration) {
        $('#admin-form').elements.registrationOpen.value = String(registration.registrationOpen);
        $('#account-management').hidden = !registration.securityVersion;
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
      emailMode();
    }
  };
}
