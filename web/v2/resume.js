import { $, node } from './dom.js';
import { filePreview } from './file-preview.js';
import { renderFiles } from './files.js';
import { action, api, session } from './session.js';

// 我的文件: uploaded files, the recycle bin and the baseline resumes used for scoring.
// changed() runs after a different resume is in use; baselineKnown(set) after the bindings are read.
export function resumeWorkspace({ changed, baselineKnown, endSession }) {
  let reviewed = null,
    trashMode = false;
  const viewer = filePreview({
    load: (file, signal) => api(`/api/files/${file.id}/view`, { method: 'POST', value: {}, signal }),
    download
  });
  async function refreshFiles() {
    drawFiles(await api(trashMode ? '/api/files/trash' : '/api/files'));
  }
  function drawFiles(files) {
    if (trashMode) files = files.filter(file => file.deletedAt);
    $('#toggle-file-trash').textContent = trashMode ? '返回我的文件' : '查看回收站';
    $('#toggle-file-trash').setAttribute('aria-pressed', String(trashMode));
    renderFiles($('#files-list'), files, {
      trash: trashMode,
      view: (file, button) => viewer.open(file, button),
      classify: (file, kind) =>
        action('#file-status', async () => {
          await api(`/api/files/${file.id}/kind`, { method: 'PUT', value: { kind } });
          await refreshFiles();
          $('#file-status').textContent = '文件用途已保存';
        }),
      download: file =>
        action('#file-status', async () => {
          await download(file);
          $('#file-status').textContent = '已交给浏览器下载';
        }),
      parse: file =>
        action('#file-status', async () => {
          reviewed = await api(`/api/files/${file.id}/parse`, { method: 'POST', value: {} });
          $('#resume-name').textContent = file.name;
          $('#resume-text').textContent = reviewed.text;
          $('#activate-form').reset();
          // Suggest the track from the file name; the person still confirms it.
          if (/data/i.test(file.name)) $('#activate-form').elements.track.value = 'data';
          else if (/\bcs\b|_cs_|software|firmware|embedded/i.test(file.name))
            $('#activate-form').elements.track.value = 'cs';
          $('#resume-status').textContent = '';
          $('#resume-review').hidden = false;
          $('#file-status').textContent =
            '解析完成：在下方核对文字，选择 CS 或 Data 基准，勾选确认后点“启用这份简历”。';
          $('#resume-review').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }),
      remove: file =>
        action('#file-status', async () => {
          await api(`/api/files/${file.id}/trash`, {
            method: 'POST',
            value: { confirmed: true, name: file.name, sha256: file.sha256 }
          });
          if (reviewed?.fileId === file.id) {
            reviewed = null;
            $('#resume-review').hidden = true;
            $('#resume-text').textContent = '';
          }
          $('#file-status').textContent = '已移入回收站，可还原；仍计入存储容量。';
          await refreshFiles();
        }),
      restore: file =>
        action('#file-status', async () => {
          await api(`/api/files/${file.id}/restore`, { method: 'POST', value: {} });
          $('#file-status').textContent = '文件已还原。';
          await refreshFiles();
        }),
      purge: file =>
        action('#file-status', async () => {
          await api(`/api/files/${file.id}/purge`, {
            method: 'POST',
            value: { confirmed: true, name: file.name, sha256: file.sha256 }
          });
          $('#file-status').textContent = `已彻底删除「${file.name}」，存储空间已释放。`;
          await refreshFiles();
        }),
      deactivate: () => $('#clear-resume').click(),
      unbind: file =>
        action('#file-status', async () => {
          const result = await api(`/api/files/${file.id}/unbind`, { method: 'POST', value: {} });
          const cleared = [
            ...result.tracks.map(track => track.toUpperCase() + ' 基准'),
            ...(result.jobs ? [result.jobs + ' 个岗位的单岗原件'] : [])
          ];
          await changed();
          $('#file-status').textContent =
            `已解除「${file.name}」的${cleared.join('、') || '绑定'}，现在可以删除；需要时可重新设为基准。`;
        })
    });
  }
  $('#toggle-file-trash').addEventListener('click', () =>
    action('#file-status', async () => {
      const next = !trashMode,
        files = await api(next ? '/api/files/trash' : '/api/files');
      trashMode = next;
      drawFiles(files);
      $('#file-status').textContent = trashMode ? '已显示回收站' : '已显示我的文件';
    })
  );
  async function download(file) {
    const captured = session.epoch;
    const response = await fetch(file.path || `/api/files/${file.id}${file.viewDownload ? '/view-download' : ''}`, {
      headers: { 'X-CQ-CSRF': session.csrf },
      cache: 'no-store'
    });
    if (!response.ok) {
      if ([401, 403].includes(response.status)) endSession('会话已结束，请重新登录。');
      throw new Error('无法下载，请重新登录或重试');
    }
    const blob = await response.blob();
    if (captured !== session.epoch) return;
    const link = document.createElement('a'),
      url = URL.createObjectURL(blob);
    link.href = url;
    link.download = file.downloadName || file.name;
    try {
      const encoded = response.headers.get('Content-Disposition')?.split("filename*=UTF-8''")[1];
      if (encoded && !file.downloadName) link.download = decodeURIComponent(encoded);
    } catch {}
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  $('#file-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#file-status', async () => {
      const file = event.target.elements.file.files[0];
      if (!file || file.size > 5 * 1024 * 1024) throw new Error('请选择不超过 5MB 的 PDF 或 DOCX');
      await api('/api/files', { method: 'POST', file, kind: 'resume' });
      event.target.reset();
      $('#file-status').textContent = '原件已保存';
      try {
        trashMode = false;
        drawFiles(await api('/api/files'));
      } catch {
        $('#file-status').textContent = '原件已保存，但列表刷新失败。请重新登录查看，不必重复上传。';
      }
    });
  });
  async function showBindings() {
    const ticket = session.epoch;
    try {
      const data = await api('/api/resume-routing');
      if (ticket !== session.epoch) return;
      const panel = $('#resume-routing');
      panel.replaceChildren();
      // The summary stays visible while collapsed, so it carries the current state and the way in.
      const trackName = { cs: 'CS', data: 'Data' },
        state = ['cs', 'data'].map(t => trackName[t] + (data.bindings[t] ? ' 已设置' : ' 未设置')).join(' · ');
      $('#resume-binding-controls summary').textContent = '基准简历：' + state;
      baselineKnown(Boolean(data.bindings.cs || data.bindings.data));
      $('#resume-binding-controls summary').className = 'resume-baseline-summary';
      if (!data.bindings.cs || !data.bindings.data) {
        $('#resume-binding-controls').open = true;
        panel.append(
          node('p', '设置方法：在下方简历行点“设为基准简历”，核对文字后选择 CS 或 Data 基准，勾选确认再启用。', 'muted')
        );
      }
      for (const track of ['cs', 'data']) {
        panel.append(
          node('p', trackName[track] + ' 基准：' + (data.bindings[track]?.name || '未设置'), 'resume-baseline-line')
        );
        if (data.bindings[track]) {
          const clear = node('button', '解除' + track.toUpperCase() + '绑定');
          clear.type = 'button';
          clear.title = data.bindings[track].name;
          clear.setAttribute('aria-label', clear.textContent + ' ' + data.bindings[track].name);
          clear.addEventListener('click', () =>
            action('#file-status', async () => {
              await api('/api/resume-routing/' + track, { method: 'PUT', value: { fileId: null } });
              await changed();
            })
          );
          panel.append(clear);
        }
      }
    } catch (e) {
      if (ticket === session.epoch) $('#resume-routing').textContent = e.message;
    }
  }
  $('#activate-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#resume-status', async () => {
      if (!reviewed) throw new Error('请先解析并核对文件');
      const track = event.target.elements.track.value;
      await api(track === 'legacy' ? '/api/resume/activate' : '/api/resume-routing/' + track, {
        method: track === 'legacy' ? 'POST' : 'PUT',
        value: {
          fileId: reviewed.fileId,
          fileSha: reviewed.fileSha,
          textHash: reviewed.textHash,
          confirmed: event.target.elements.confirmed.checked
        }
      });
      $('#resume-status').textContent = '已启用';
      try {
        await changed();
      } catch {
        $('#resume-status').textContent = '简历已启用，但评分刷新失败。请重新登录查看，不必重新启用。';
      }
    });
  });
  $('#clear-resume').addEventListener('click', () =>
    action('#file-status', async () => {
      await api('/api/resume/clear', { method: 'POST', value: {} });
      $('#file-status').textContent = '已停用评分基准，原件仍保留';
      try {
        await changed();
      } catch {
        $('#file-status').textContent = '已停用，页面刷新失败，请重新登录查看';
      }
    })
  );
  async function refresh() {
    await showBindings();
    $('#clear-resume').hidden = !(await api('/api/resume'));
    await refreshFiles();
  }
  return {
    refresh,
    showBindings,
    download,
    reviewing: () => Boolean(reviewed),
    show(files, resume) {
      trashMode = false;
      drawFiles(files);
      $('#clear-resume').hidden = !resume;
    },
    openBaseline() {
      const controls = $('#resume-binding-controls');
      controls.open = true;
      controls.scrollIntoView({ block: 'start' });
      controls.querySelector('summary').focus();
    },
    clearPreview: () => viewer.clear(false),
    clear() {
      viewer.clear(false);
      reviewed = null;
      trashMode = false;
      $('#resume-review').hidden = true;
      for (const id of ['resume-routing', 'resume-text', 'resume-name', 'files-list']) $('#' + id).replaceChildren();
    }
  };
}
