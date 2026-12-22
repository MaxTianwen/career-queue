// What was submitted, where and when, plus follow-up and Notion sync state.
import { randomUUID } from 'node:crypto';
import {
  schoolRequirement,
  channelProgress,
  requiredChannels,
  SUBMISSION_CHANNELS
} from '../../../web/v2/requirements.js';
import { sha256 as hash } from '../../hash.mjs';
import { ApplicationTracking } from '../application-tracking.mjs';
import { fail, textField, submissionDate, requestIdentifier } from './shared.mjs';

export class SubmissionStore {
  submittedJobIds(owner) {
    // Same set as applications() rows with submissions, without building every application.
    return new Set(
      this.db
        .prepare(
          'SELECT id FROM jobs WHERE user_id=? AND (EXISTS (SELECT 1 FROM submissions s WHERE s.user_id=jobs.user_id AND s.job_id=jobs.id) OR EXISTS (SELECT 1 FROM submission_confirmations c WHERE c.user_id=jobs.user_id AND c.job_id=jobs.id AND NOT c.withdrawn))'
        )
        .all(owner)
        .map(row => row.id)
    );
  }
  submittedIdentities(owner) {
    const jobIds = this.submittedJobIds(owner);
    const schoolIds = new Set(
      this.schoolSubmissionSources(owner)
        .filter(row => row.channel === 'school')
        .map(row => row.schoolId)
    );
    return { jobIds, schoolIds };
  }
  application(owner, id, links = this.schoolLinks(owner)) {
    const stored = this.job(owner, id),
      job = {
        id: stored.id,
        company: stored.company,
        title: stored.title,
        location: stored.location,
        url: stored.url,
        jd: stored.jd
      };
    const requirement = schoolRequirement(
      links.filter(link => link.jobId === id).map(link => link.row),
      job
    );
    const channel =
      this.db.prepare('SELECT channel FROM application_plans WHERE user_id=? AND job_id=?').get(owner, id)?.channel ??
      ({ both: 'both', portal_only: 'school-only' }[requirement.kind] || 'unknown');
    // Resume names of material versions reviewed in-app before 4.0; read only.
    const materialNames = new Map(
      this.db
        .prepare('SELECT id,snapshot FROM materials WHERE user_id=? AND job_id=?')
        .all(owner, id)
        .map(row => {
          const snapshot = JSON.parse(row.snapshot);
          return [row.id, { resume: snapshot.resume?.name || '', cover: snapshot.cover?.name || '' }];
        })
    );
    const corrections = this.db
      .prepare(
        'SELECT id,submission_id submissionId,revision,request_id requestId,before_snapshot,after_snapshot,reason,actor,created FROM submission_corrections WHERE user_id=? AND job_id=? ORDER BY revision'
      )
      .all(owner, id)
      .map(({ before_snapshot, after_snapshot, ...row }) => ({
        ...row,
        before: JSON.parse(before_snapshot),
        after: JSON.parse(after_snapshot)
      }));
    const submissions = this.db
      .prepare(
        'SELECT id,channel,material_id materialId,submitted_date date,receipt,created FROM submissions WHERE user_id=? AND job_id=? ORDER BY created'
      )
      .all(owner, id)
      .map(row => {
        const history = corrections.filter(correction => correction.submissionId === row.id);
        const names = materialNames.get(row.materialId);
        return {
          ...row,
          source: 'manual-confirmation',
          resumeName: names?.resume || '',
          coverName: names?.cover || '',
          revision: history.at(-1)?.revision ?? 0,
          corrections: history
        };
      });
    for (const row of this.confirmations(owner, id)) {
      const names = materialNames.get(row.linkedMaterialId);
      submissions.push({
        ...row,
        materialId: null,
        resumeName: row.resumeName || names?.resume || '',
        coverName: row.coverName || names?.cover || ''
      });
    }
    const observations = this.db
      .prepare(
        'SELECT school_id schoolId,submission_id submissionId,first_observed firstObserved,last_observed lastObserved,snapshot,evidence,last_evidence lastEvidence FROM portal_submission_observations WHERE user_id=? AND job_id=?'
      )
      .all(owner, id);
    for (const submission of submissions) {
      const evidence = observations
        .filter(row => row.submissionId === submission.id)
        .map(({ snapshot, evidence, lastEvidence, ...row }) => ({
          ...row,
          snapshot: JSON.parse(snapshot),
          evidence: JSON.parse(evidence),
          lastEvidence: JSON.parse(lastEvidence)
        }));
      if (evidence.length) submission.portalEvidence = evidence;
    }
    const required = requiredChannels(channel);
    const complete =
      required.length > 0 && required.every(value => submissions.some(record => record.channel === value));
    return {
      job,
      channel,
      requirement,
      channelProgress: channelProgress(channel, submissions),
      submissions,
      withdrawn: this.confirmations(owner, id, true).filter(row => row.withdrawn),
      required,
      complete,
      status:
        channel === 'unknown'
          ? submissions.length
            ? '已记录提交'
            : '待确认申请渠道'
          : complete
            ? '已记录提交'
            : submissions.length
              ? '还有渠道待处理'
              : '尚未投递'
    };
  }
  setApplicationChannel(owner, id, input) {
    this.job(owner, id);
    if (!['unknown', 'employer', 'both', 'school-only', 'linkedin'].includes(input.channel))
      fail(400, '请选择申请渠道');
    this.db
      .prepare(
        'INSERT INTO application_plans VALUES (?,?,?) ON CONFLICT(job_id) DO UPDATE SET channel=excluded.channel'
      )
      .run(id, owner, input.channel);
    return this.application(owner, id);
  }
  confirmations(owner, id, includeWithdrawn = false) {
    const changes = this.db
      .prepare(
        'SELECT revision,action,before_snapshot,after_snapshot,reason,actor,created FROM confirmation_changes WHERE user_id=? AND job_id=? ORDER BY revision'
      )
      .all(owner, id);
    return this.db
      .prepare(
        'SELECT id,channel,submitted_date date,receipt,resume_name resumeName,cover_name coverName,source,created,withdrawn,revision,timezone_offset timezoneOffset,material_id linkedMaterialId FROM submission_confirmations WHERE user_id=? AND job_id=? ORDER BY created'
      )
      .all(owner, id)
      .filter(row => includeWithdrawn || !row.withdrawn)
      .map(row => ({
        ...row,
        corrections: changes
          .filter(change => JSON.parse(change.before_snapshot).id === row.id)
          .map(({ before_snapshot, after_snapshot, ...change }) => ({
            ...change,
            before: JSON.parse(before_snapshot),
            after: JSON.parse(after_snapshot)
          }))
      }));
  }
  withdrawnApplications(owner) {
    return this.jobs(owner).flatMap(job => {
      const withdrawn = this.confirmations(owner, job.id, true).filter(row => row.withdrawn);
      return withdrawn.length
        ? [
            {
              jobId: job.id,
              company: job.company,
              title: job.title,
              schoolContext: this.schoolContext(owner, job.id),
              withdrawn
            }
          ]
        : [];
    });
  }
  changeConfirmation(owner, jobId, id, input) {
    this.job(owner, jobId);
    let record = this.db
      .prepare(
        'SELECT id,channel,submitted_date date,receipt,resume_name resumeName,cover_name coverName,source,withdrawn,revision,timezone_offset timezoneOffset,school_snapshot FROM submission_confirmations WHERE user_id=? AND job_id=? AND id=?'
      )
      .get(owner, jobId, id);
    if (!record) fail(404, '未找到本人提交确认');
    if (!['correct', 'withdraw', 'restore'].includes(input.action) || input.confirmed !== true)
      fail(400, '请核对并明确确认本次更正、撤回或重新提交确认');
    if (!Number.isSafeInteger(input.revision) || input.revision < 0) fail(400, '记录版本不正确');
    const requestId = requestIdentifier(input.requestId),
      reason = textField(
        input.reason ||
          { correct: '本人更正提交日期或回执', withdraw: '本人撤回误标已提交', restore: '本人重新确认真实提交' }[
            input.action
          ],
        500,
        true
      );
    const fingerprint = hash(JSON.stringify({ jobId, id, ...input, requestId: undefined, reason }));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      record = this.db
        .prepare(
          'SELECT id,channel,submitted_date date,receipt,resume_name resumeName,cover_name coverName,source,withdrawn,revision,timezone_offset timezoneOffset,school_snapshot FROM submission_confirmations WHERE user_id=? AND job_id=? AND id=?'
        )
        .get(owner, jobId, id);
      if (!record) fail(404, '未找到本人提交确认');
      const retry = this.db
        .prepare('SELECT request_hash FROM confirmation_changes WHERE user_id=? AND request_id=?')
        .get(owner, requestId);
      if (retry) {
        if (retry.request_hash !== fingerprint) fail(409, '操作标识已用于其他更改');
        this.db.exec('COMMIT');
        return this.application(owner, jobId);
      }
      if (record.revision !== input.revision) fail(409, '记录已变化，请刷新后核对；原输入保留');
      if (input.action === 'restore' ? !record.withdrawn : record.withdrawn)
        fail(409, '记录状态已变化，请刷新后使用对应操作');
      const after = { ...record, revision: record.revision + 1 };
      if (input.action === 'withdraw') after.withdrawn = 1;
      else {
        after.date =
          input.date === '' && record.source === 'school-portal'
            ? ''
            : submissionDate(input.date, this.now(), input.timezoneOffset);
        after.receipt = textField(input.receipt ?? '', 500);
        if (input.resumeName !== undefined) after.resumeName = textField(input.resumeName, 200);
        if (input.coverName !== undefined) after.coverName = textField(input.coverName, 200);
        after.timezoneOffset = input.timezoneOffset ?? null;
        if (input.action === 'restore') {
          if (this.application(owner, jobId).submissions.some(row => row.channel === record.channel))
            fail(409, '此渠道已有实际提交记录，不能重复恢复');
          if (record.channel === 'school') {
            this.checkSchoolRevision(owner, jobId, input.schoolRevision);
            if (this.schoolContext(owner, jobId)?.schoolId !== JSON.parse(record.school_snapshot)?.schoolId)
              fail(409, '当前 School ID 与原确认不同，不能把旧提交恢复到其他学校职位');
          }
          after.withdrawn = 0;
        } else if (
          after.date === record.date &&
          after.receipt === record.receipt &&
          after.resumeName === record.resumeName &&
          after.coverName === record.coverName
        )
          fail(400, '内容没有变化');
      }
      const actor = this.db.prepare('SELECT username FROM users WHERE id=?').get(owner).username;
      this.db
        .prepare('INSERT INTO confirmation_changes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          randomUUID(),
          owner,
          jobId,
          id,
          after.revision,
          input.action,
          JSON.stringify(record),
          JSON.stringify(after),
          reason,
          actor,
          this.now(),
          requestId,
          fingerprint
        );
      this.db
        .prepare(
          'UPDATE submission_confirmations SET submitted_date=?,receipt=?,resume_name=?,cover_name=?,withdrawn=?,revision=?,timezone_offset=? WHERE user_id=? AND id=?'
        )
        .run(
          after.date,
          after.receipt,
          after.resumeName,
          after.coverName,
          after.withdrawn,
          after.revision,
          after.timezoneOffset,
          owner,
          id
        );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.application(owner, jobId);
  }
  confirmSubmission(owner, id, input) {
    this.job(owner, id);
    if (input.source !== 'manual-confirmation' || input.confirmed !== true)
      fail(400, '请明确确认本人已在对应网站提交成功；不接受自动成功声明');
    if (!SUBMISSION_CHANNELS.includes(input.channel)) fail(400, '提交渠道不正确');
    const date = submissionDate(input.date, this.now(), input.timezoneOffset),
      receipt = textField(input.receipt ?? '', 500),
      resumeName = textField(input.resumeName ?? '', 200),
      coverName = textField(input.coverName ?? '', 200),
      requestId = requestIdentifier(input.requestId);
    const fingerprint = hash(
      JSON.stringify({
        id,
        channel: input.channel,
        date,
        receipt,
        resumeName,
        coverName,
        source: input.source,
        schoolRevision: input.schoolRevision ?? null,
        timezoneOffset: input.timezoneOffset ?? null
      })
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const retry = this.db
        .prepare('SELECT request_hash FROM submission_confirmations WHERE user_id=? AND request_id=?')
        .get(owner, requestId);
      if (retry) {
        if (retry.request_hash !== fingerprint) fail(409, '此确认标识已用于其他内容，原记录未改');
        this.db.exec('COMMIT');
        return this.application(owner, id);
      }
      const existing = this.application(owner, id).submissions.find(row => row.channel === input.channel);
      if (existing) {
        if (existing.date !== date || existing.receipt !== receipt)
          fail(409, '此渠道已有不同提交记录，不能覆盖或重复新增');
        this.db.exec('COMMIT');
        return this.application(owner, id);
      }
      if (this.confirmations(owner, id, true).some(row => row.withdrawn && row.channel === input.channel))
        fail(409, '该渠道有已撤回的确认，请在已撤回历史中重新确认，避免丢失更正记录');
      let school = null;
      if (input.channel === 'school') {
        this.checkSchoolRevision(owner, id, input.schoolRevision);
        school = this.schoolLinks(owner).find(row => row.jobId === id) ?? null;
        if (!school) fail(409, '请先从学校职位打开，核对 School ID 后确认学校提交');
      }
      this.db
        .prepare(
          'INSERT INTO submission_confirmations (id,user_id,job_id,channel,submitted_date,receipt,resume_name,cover_name,source,school_snapshot,created,request_id,request_hash,timezone_offset) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
        )
        .run(
          randomUUID(),
          owner,
          id,
          input.channel,
          date,
          receipt,
          resumeName,
          coverName,
          'manual-confirmation',
          school ? JSON.stringify(school) : null,
          this.now(),
          requestId,
          fingerprint,
          input.timezoneOffset ?? null
        );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.tracking.captureFacts(owner, id);
    return this.application(owner, id);
  }
  get tracking() {
    return (this.trackingStore ??= new ApplicationTracking(this));
  }
  applications(owner) {
    const submitted = this.submittedJobIds(owner),
      links = this.schoolLinks(owner),
      byJob = submitted.size ? this.tracking.opportunityByJob(owner) : new Map();
    const rows = this.jobs(owner)
      .filter(job => submitted.has(job.id))
      .flatMap(job => {
        const app = this.application(owner, job.id, links);
        return app.submissions.length
          ? [
              {
                jobId: job.id,
                company: job.company,
                title: job.title,
                status: app.status,
                channel: app.channel,
                requirement: app.requirement,
                channelProgress: app.channelProgress,
                schoolContext: this.schoolContext(owner, job.id, links),
                submissions: app.submissions,
                // File names of the resumes / cover letters actually sent.
                resumes: [...new Set(app.submissions.map(s => s.resumeName).filter(Boolean))],
                covers: [...new Set(app.submissions.map(s => s.coverName).filter(Boolean))]
              }
            ]
          : [];
      });
    return rows.map(row => ({ ...row, tracking: this.tracking.summary(owner, row, byJob) }));
  }
  saveApplicationTracking(owner, id, input) {
    this.tracking.saveDetails(owner, id, input, { textField, requestIdentifier });
    return this.applications(owner).find(row => row.jobId === id);
  }
  addApplicationStage(owner, id, input) {
    this.tracking.addEvent(owner, id, input, { textField, requestIdentifier });
    return this.applications(owner).find(row => row.jobId === id);
  }
  voidApplicationStage(owner, id, eventId, input) {
    this.tracking.voidEvent(owner, id, eventId, input, { textField });
    return this.applications(owner).find(row => row.jobId === id);
  }
  notionSyncState(owner) {
    return new Map(
      this.db
        .prepare('SELECT job_id,page_id,hash FROM notion_sync WHERE user_id=?')
        .all(owner)
        .map(row => [row.job_id, { pageId: row.page_id, hash: row.hash }])
    );
  }
  notionSyncSummary(owner) {
    return this.db.prepare('SELECT count(*) count, max(synced) lastSynced FROM notion_sync WHERE user_id=?').get(owner);
  }
  saveNotionSync(owner, saved) {
    const upsert = this.db.prepare(
      'INSERT INTO notion_sync VALUES (?,?,?,?,?) ON CONFLICT(user_id,job_id) DO UPDATE SET page_id=excluded.page_id,hash=excluded.hash,synced=excluded.synced'
    );
    for (const row of saved) upsert.run(owner, row.jobId, row.pageId, row.hash, this.now());
  }
  removeNotionSync(owner, jobIds) {
    const remove = this.db.prepare('DELETE FROM notion_sync WHERE user_id=? AND job_id=?');
    for (const jobId of jobIds) remove.run(owner, jobId);
  }
}
