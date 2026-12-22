import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { isLinkedInUrl } from '../src/v2/store/shared.mjs';
import { channelProgress, requiredChannels, channelLabel } from '../web/v2/requirements.js';
import { applicationCells, statusChannel, statusText } from '../web/v2/application-table.js';

const password = 'Synthetic linkedin password!';
async function fixture() {
  const database = join(mkdtempSync(join(tmpdir(), 'cq-linkedin-')), 'db.sqlite'),
    s = new WorkspaceStore(database, { now: () => Date.parse('2026-10-20T15:00:00Z') });
  const owner = (await s.createAdmin({ username: 'linkedinqa', password })).id;
  const manual = url =>
    s.saveJob(owner, {
      company: 'Synthetic Labs',
      title: 'Software Intern',
      location: 'Toronto, Canada',
      url,
      notes: '',
      jd: 'Build services. Summer 2027, 4 months.'
    });
  const confirm = (id, channel, date = '2026-10-18') =>
    s.confirmSubmission(owner, id, {
      source: 'manual-confirmation',
      confirmed: true,
      channel,
      date,
      receipt: '',
      requestId: randomUUID()
    });
  return { s, owner, manual, confirm };
}

test('LinkedIn URLs are recognised by host only', () => {
  for (const url of [
    'https://www.linkedin.com/jobs/view/1234567890/',
    'https://linkedin.com/jobs/view/1',
    'https://ca.linkedin.com/jobs/view/software-intern-at-synthetic-1'
  ])
    assert.equal(isLinkedInUrl(url), true, url);
  for (const url of ['https://example.invalid/linkedin.com', 'https://notlinkedin.com/jobs', 'linkedin.com/jobs', ''])
    assert.equal(isLinkedInUrl(url), false, url);
});

test('a manual job with a LinkedIn link is planned as LinkedIn Easy Apply', async () => {
  const { s, owner, manual } = await fixture();
  const linked = manual('https://www.linkedin.com/jobs/view/1234567890/'),
    plain = manual('https://example.invalid/careers/1');
  const app = s.application(owner, linked.id);
  assert.equal(app.channel, 'linkedin');
  assert.deepEqual(app.required, ['linkedin']);
  assert.equal(app.channelProgress.requirement, 'LinkedIn Easy Apply');
  assert.deepEqual(app.channelProgress.missing, ['linkedin']);
  assert.equal(s.application(owner, plain.id).channel, 'unknown');
  // Editing an existing job never rewrites its plan.
  s.saveJob(owner, { ...linked, url: 'https://example.invalid/careers/2', notes: '' }, linked.id);
  assert.equal(s.application(owner, linked.id).channel, 'linkedin');
});

test('LinkedIn submissions are recorded, complete the plan and show in records', async () => {
  const { s, owner, manual, confirm } = await fixture();
  const job = manual('https://www.linkedin.com/jobs/view/42/');
  confirm(job.id, 'linkedin');
  const app = s.application(owner, job.id);
  assert.equal(app.complete, true);
  assert.equal(app.status, '已记录提交');
  assert.equal(app.channelProgress.linkedin, '已提交');
  const record = s.applications(owner).find(row => row.jobId === job.id);
  assert.equal(record.tracking.appliedDate, '2026-10-18');
  const cells = applicationCells(record);
  assert.equal(cells.source, 'LinkedIn');
  assert.deepEqual(cells.status, ['LinkedIn已提交']);
  assert.deepEqual(
    cells.dates.map(d => d.label),
    ['LinkedIn']
  );
  assert.equal(statusChannel('LinkedIn已提交'), 'LinkedIn');
  assert.equal(statusText('LinkedIn已提交'), 'LinkedIn · 已提交');
  assert.equal(statusText('官网待确认'), '官网 · 待确认');
});

test('the LinkedIn plan can be chosen for any job and unknown channels are still rejected', async () => {
  const { s, owner, manual, confirm } = await fixture();
  const job = manual('https://example.invalid/careers/3');
  s.setApplicationChannel(owner, job.id, { channel: 'linkedin' });
  assert.deepEqual(s.application(owner, job.id).required, ['linkedin']);
  assert.throws(() => s.setApplicationChannel(owner, job.id, { channel: 'indeed' }), /请选择申请渠道/);
  assert.throws(() => confirm(job.id, 'indeed'), /提交渠道不正确/);
});

test('channel progress keeps school and employer behaviour unchanged', () => {
  assert.deepEqual(requiredChannels('both'), ['employer', 'school']);
  assert.deepEqual(requiredChannels('unknown'), []);
  assert.equal(channelLabel('linkedin'), 'LinkedIn');
  const both = channelProgress('both', [{ channel: 'school' }]);
  assert.deepEqual(both.missing, ['employer']);
  assert.equal(both.linkedin, '');
  assert.equal(channelProgress('unknown', []).employer, '待确认');
  const linked = channelProgress('linkedin', []);
  assert.equal(linked.employer, '无需提交');
  assert.equal(linked.portal, '无需提交');
  assert.equal(linked.linkedin, '待提交');
});
