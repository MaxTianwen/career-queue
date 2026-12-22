// Links between a school posting and a saved posting, with their change history.
import { randomUUID } from 'node:crypto';
import { sha256 as hash } from '../../hash.mjs';
import { schoolDeadline } from '../../portal-paste.mjs';
import { previewSchool, schoolHash } from '../school.mjs';
import { fail, textField, requestIdentifier } from './shared.mjs';

export class SchoolLinkStore {
  schoolLinks(owner) {
    const latest = new Map(
      this.db
        .prepare(
          'SELECT school_id schoolId,id FROM school_changes WHERE rowid IN (SELECT max(rowid) FROM school_changes WHERE user_id=? GROUP BY school_id)'
        )
        .all(owner)
        .map(row => [row.schoolId, row.id])
    );
    return this.db
      .prepare(
        'SELECT school_id schoolId,job_id jobId,snapshot,created FROM school_links WHERE user_id=? ORDER BY rowid'
      )
      .all(owner)
      .map(({ snapshot, ...link }) => ({
        ...link,
        row: JSON.parse(snapshot),
        revision: schoolHash({ link, snapshot, event: latest.get(link.schoolId) })
      }));
  }
  schoolHistory(owner) {
    return this.db
      .prepare(
        'SELECT id,school_id schoolId,action,before_snapshot,after_snapshot,reason,actor,created FROM school_changes WHERE user_id=? ORDER BY rowid'
      )
      .all(owner)
      .map(({ before_snapshot, after_snapshot, ...row }) => ({
        ...row,
        before: JSON.parse(before_snapshot),
        after: JSON.parse(after_snapshot)
      }));
  }
  schoolSubmissionSources(owner, schoolId = null) {
    const legacy = this.db
      .prepare(
        `SELECT x.submission_id submissionId,x.school_id schoolId,x.snapshot,x.basis,x.captured,s.job_id jobId,s.channel,s.submitted_date date
      FROM school_submission_sources x JOIN submissions s ON s.id=x.submission_id WHERE x.user_id=? ORDER BY x.rowid`
      )
      .all(owner)
      .map(({ snapshot, ...row }) => ({ ...row, row: JSON.parse(snapshot) }));
    const confirmed = this.db
      .prepare(
        "SELECT id submissionId,job_id jobId,channel,submitted_date date,source,school_snapshot,created captured FROM submission_confirmations WHERE user_id=? AND channel='school' AND withdrawn=0"
      )
      .all(owner)
      .map(({ school_snapshot, ...row }) => {
        const school = JSON.parse(school_snapshot);
        return {
          ...row,
          schoolId: school.schoolId,
          row:
            school.row ||
            JSON.parse(
              this.db
                .prepare('SELECT snapshot FROM portal_submission_observations WHERE user_id=? AND submission_id=?')
                .get(owner, row.submissionId)?.snapshot || 'null'
            ),
          basis: row.source
        };
      });
    return [...legacy, ...confirmed].filter(row => schoolId === null || row.schoolId === schoolId);
  }
  captureSchoolSubmission(owner, jobId, basis) {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO school_submission_sources
      SELECT s.id,s.user_id,l.school_id,l.snapshot,?,? FROM submissions s
      JOIN school_links l ON l.user_id=s.user_id AND l.job_id=s.job_id WHERE s.user_id=? AND s.job_id=? AND s.channel='school'`
      )
      .run(basis, this.now(), owner, jobId);
  }
  schoolAudit(owner, schoolId, action, before, after, reason, requestId, requestHash) {
    const actor = this.db.prepare('SELECT username FROM users WHERE id=?').get(owner).username;
    this.db
      .prepare('INSERT INTO school_changes VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        randomUUID(),
        owner,
        schoolId,
        action,
        JSON.stringify(before),
        JSON.stringify(after),
        reason,
        actor,
        this.now(),
        requestId,
        requestHash
      );
  }
  schoolRecords(owner) {
    return this.schoolLinks(owner).map(link => {
      const job = this.job(owner, link.jobId),
        app = this.application(owner, link.jobId);
      const sources = this.schoolSubmissionSources(owner, link.schoolId),
        locked = sources.some(source => source.channel === 'school');
      return {
        ...link,
        job: { id: job.id, company: job.company, title: job.title },
        channel: app.channel,
        locked,
        sources,
        submissions: app.submissions
          .filter(record => record.channel !== 'school' || sources.some(source => source.submissionId === record.id))
          .map(({ channel, date }) => ({ channel, date })),
        status:
          !locked && app.submissions.some(record => record.channel === 'school')
            ? '当前 School ID 尚无学校提交记录'
            : app.status,
        required: app.required
      };
    });
  }
  schoolContext(owner, jobId, links = this.schoolLinks(owner)) {
    this.job(owner, jobId);
    const link = links.find(link => link.jobId === jobId);
    return link
      ? { schoolId: link.schoolId, revision: link.revision, company: link.row.company, title: link.row.title }
      : null;
  }
  checkSchoolRevision(owner, jobId, revision) {
    if ((revision ?? null) !== (this.schoolContext(owner, jobId)?.revision ?? null))
      fail(409, '学校关联已变化，请刷新材料区，核对 School ID 后重新确认；输入已保留');
  }
  schoolChangePreview(owner, schoolId, input) {
    const before = this.schoolLinks(owner).find(link => link.schoolId === schoolId);
    if (!before) fail(404, '未找到这个学校关联');
    if (input.revision !== before.revision) fail(409, '学校关联已变化，请取消草稿并重新打开');
    if (!['update', 'unlink', 'relink'].includes(input.action)) fail(400, '请选择维护操作');
    if (
      input.action !== 'update' &&
      this.schoolSubmissionSources(owner, schoolId).some(source => source.channel === 'school')
    )
      fail(409, '此 School ID 已有学校实际提交记录，只允许更新来源资料；不能解除或改绑');
    let after = { ...before };
    if (input.action === 'unlink') after = null;
    if (input.action === 'relink') {
      const target = this.job(owner, textField(input.targetJobId, 36, true));
      if (this.schoolLinks(owner).some(link => link.jobId === target.id)) fail(409, '目标职位已有学校关联，不能覆盖');
      after.jobId = target.id;
    }
    if (input.action === 'update') {
      if (input.row?.id !== undefined && input.row.id !== schoolId) fail(400, 'School ID 不能在来源更新中改变');
      const row = {};
      for (const name of [
        'company',
        'title',
        'location',
        'term',
        'requisitionId',
        'url',
        'externalUrl',
        'deadlineText',
        'sourceStatus'
      ]) {
        row[name] = textField(
          input.row?.[name],
          ['url', 'externalUrl'].includes(name) ? 2000 : name === 'deadlineText' ? 100 : 200,
          ['company', 'title'].includes(name)
        );
      }
      for (const name of ['url', 'externalUrl'])
        if (row[name]) {
          try {
            const url = new URL(row[name]);
            if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
          } catch {
            fail(400, '学校链接须为无账号信息的 HTTPS 地址');
          }
        }
      if (row.deadlineText === before.row.deadlineText) row.deadline = before.row.deadline;
      else {
        try {
          Object.assign(row, schoolDeadline(row.deadlineText));
        } catch (error) {
          fail(400, error.message);
        }
      }
      after.row = { ...before.row, ...row, id: schoolId };
    }
    if (
      schoolHash(before) === schoolHash(after) ||
      (input.action === 'update' && schoolHash(before.row) === schoolHash(after.row))
    )
      fail(400, '内容没有变化');
    const describe = link => (link ? { ...link, job: this.job(owner, link.jobId) } : null);
    const plan = { schoolId, action: input.action, before: describe(before), after: describe(after) };
    return { ...plan, fingerprint: schoolHash(plan) };
  }
  changeSchool(owner, schoolId, input) {
    const reason = textField(input.reason, 500, true),
      requestId = requestIdentifier(input.requestId);
    if (input.confirmed !== true) fail(400, '请核对前后差异后确认');
    const requestHash = schoolHash({ schoolId, input: { ...input, requestId: undefined } });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const retry = this.db
        .prepare('SELECT id,request_hash FROM school_changes WHERE user_id=? AND request_id=?')
        .get(owner, requestId);
      if (retry) {
        if (retry.request_hash !== requestHash) fail(409, '此操作标识已用于其他内容');
        this.db.exec('COMMIT');
        return { saved: true, eventId: retry.id };
      }
      const plan = this.schoolChangePreview(owner, schoolId, input);
      if (input.fingerprint !== plan.fingerprint) fail(409, '前后资料已变化，请重新预览');
      this.schoolAudit(owner, schoolId, input.action, plan.before, plan.after, reason, requestId, requestHash);
      if (!plan.after) this.db.prepare('DELETE FROM school_links WHERE user_id=? AND school_id=?').run(owner, schoolId);
      else
        this.db
          .prepare('UPDATE school_links SET job_id=?,snapshot=? WHERE user_id=? AND school_id=?')
          .run(plan.after.jobId, JSON.stringify(plan.after.row), owner, schoolId);
      if (plan.after) {
        this.db
          .prepare(
            'INSERT INTO school_opportunities VALUES (?,?,?,?) ON CONFLICT(user_id,school_id) DO UPDATE SET snapshot=excluded.snapshot,updated=excluded.updated'
          )
          .run(owner, schoolId, JSON.stringify(plan.after.row), this.now());
        this.captureSchoolSubmission(owner, plan.after.jobId, 'confirmed-association');
      }
      this.db.exec('COMMIT');
      return { saved: true };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  schoolPreview(owner, text) {
    const jobs = this.jobs(owner).map(job => ({
      ...job,
      submissions: this.application(owner, job.id).submissions.map(({ channel, date }) => ({ channel, date }))
    }));
    const preview = previewSchool(text, {
      jobs,
      links: this.schoolLinks(owner),
      catalogue: this.catalogue(),
      preferences: this.preferences(owner),
      now: new Date(this.now())
    });
    const opportunities = this.schoolOpportunities(owner);
    return {
      ...preview,
      listImport: this.schoolListPlan(owner, text.trim(), preview),
      rows: preview.rows.map(item => ({
        ...item,
        eligibilityExclusion: item.row
          ? this.citizenExclusion(owner, {
              ...opportunities.find(s => s.schoolId === item.row.id)?.facts,
              ...item.row,
              schoolId: item.row.id
            })
          : null
      })),
      savedJobs: jobs.map(({ id, company, title }) => ({ id, company, title }))
    };
  }
  importSchool(owner, input) {
    if (input.confirmed !== true) fail(400, '请核对所选学校职位及关联目标后确认');
    textField(input.text, 150000, true);
    const text = input.text,
      fingerprint = textField(input.fingerprint, 64, true),
      requestId = requestIdentifier(input.requestId);
    if (!Array.isArray(input.selections) || !input.selections.length || input.selections.length > 100)
      fail(400, '请选择 1–100 条学校职位');
    const selections = input.selections.map(item => {
      if (!item || !Number.isInteger(item.index) || item.index < 0 || item.index >= 100) fail(400, '学校行号不正确');
      return { index: item.index, target: textField(item.target, 100, true) };
    });
    if (new Set(selections.map(item => item.index)).size !== selections.length) fail(400, '不能重复选择同一行');
    const requestHash = schoolHash({ text, fingerprint, selections });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.db
        .prepare('SELECT fingerprint,result FROM school_imports WHERE user_id=? AND request_id=?')
        .get(owner, requestId);
      if (prior) {
        if (prior.fingerprint !== requestHash) fail(409, '同一保存请求的内容已改变，请重新预览');
        this.db.exec('COMMIT');
        return JSON.parse(prior.result);
      }
      const preview = this.schoolPreview(owner, text);
      if (preview.fingerprint !== fingerprint)
        fail(409, '学校来源、已保存职位或公开结果已变化，请重新预览；已有保存不会重复创建');
      const saved = [];
      for (const selection of selections) {
        const entry = preview.rows[selection.index];
        if (!entry?.row) fail(400, '所选行无法识别，请核对原文');
        if (entry.linked) fail(409, '此学校 ID 已保存；本次不覆盖已有学校资料或改绑');
        if (this.schoolSubmissionSources(owner, entry.row.id).some(source => source.channel === 'school'))
          fail(409, '此学校 ID 已有实际学校提交，不能重新关联；请保留历史并核查');
        let job;
        if (selection.target === 'new') {
          job = this.saveJob(owner, {
            company: entry.row.company,
            title: entry.row.title,
            location: entry.row.location,
            url: '',
            jd: '',
            notes: ''
          });
        } else if (selection.target.startsWith('saved:')) {
          job = this.job(owner, selection.target.slice(6));
        } else if (selection.target.startsWith('catalogue:')) {
          const source = this.catalogue().jobs.find(job => job.id === selection.target.slice(10));
          if (!source) fail(409, '公开候选已变化，请重新预览');
          if (!entry.candidates.some(candidate => candidate.target === selection.target))
            fail(400, '请选择本行预览中的公开候选');
          const matches = this.jobs(owner).filter(job => job.url === source.url);
          if (matches.length > 1) fail(409, '已有多个相同链接的职位，请明确选择已保存职位');
          job = matches[0] || this.saveJob(owner, source);
        } else fail(400, '关联目标不正确');
        if (this.db.prepare('SELECT school_id FROM school_links WHERE user_id=? AND job_id=?').get(owner, job.id))
          fail(409, '目标职位已关联其他学校 ID，不覆盖或合并；请核对选择');
        this.db
          .prepare('INSERT INTO school_links VALUES (?,?,?,?,?)')
          .run(owner, entry.row.id, job.id, JSON.stringify(entry.row), this.now());
        this.schoolAudit(
          owner,
          entry.row.id,
          'link',
          null,
          { schoolId: entry.row.id, jobId: job.id, row: entry.row, job },
          '本人确认列表关联',
          randomUUID(),
          requestHash
        );
        this.captureSchoolSubmission(owner, job.id, 'confirmed-association');
        saved.push({ schoolId: entry.row.id, jobId: job.id });
      }
      const submitted = saved.filter(item =>
        preview.rows.some(
          entry =>
            entry.row?.id === item.schoolId && /^application submitted$/i.test(entry.row.sourceStatus?.trim() || '')
        )
      );
      for (const item of submitted) {
        const row = this.schoolLinks(owner).find(link => link.schoolId === item.schoolId).row;
        this.db
          .prepare(
            'INSERT INTO school_opportunities VALUES (?,?,?,?) ON CONFLICT(user_id,school_id) DO UPDATE SET snapshot=excluded.snapshot,updated=excluded.updated'
          )
          .run(owner, item.schoolId, JSON.stringify(row), this.now());
      }
      const submissions = this.importPortalSubmissions(
        owner,
        submitted.map(item => item.schoolId),
        { kind: 'school-portal-confirmed-import', sha256: hash(text) }
      );
      const result = { saved, submissions };
      this.db
        .prepare('INSERT INTO school_imports VALUES (?,?,?,?,?)')
        .run(owner, requestId, requestHash, JSON.stringify(result), this.now());
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
