// Postings imported from the pasted school table.
import { randomUUID } from 'node:crypto';
import { schoolRequirement } from '../../../web/v2/requirements.js';
import { citizenshipFacts } from '../../citizenship.mjs';
import { durationFacts } from '../../duration-facts.mjs';
import { sha256 as hash } from '../../hash.mjs';
import { opportunityScope } from '../../opportunity-scope.mjs';
import { schoolHash } from '../school.mjs';
import {
  fail,
  textField,
  requestIdentifier,
  START_LINK_REASON,
  PORTAL_LINK_REASON,
  AUTO_LINK_REASONS
} from './shared.mjs';

export class SchoolListStore {
  schoolOpportunities(owner) {
    const links = this.schoolLinks(owner);
    const items = this.db
      .prepare(
        'SELECT school_id,snapshot,updated FROM school_opportunities WHERE user_id=? ORDER BY updated DESC,school_id'
      )
      .all(owner)
      .map(item => ({
        schoolId: item.school_id,
        row: JSON.parse(item.snapshot),
        fingerprint: schoolHash(JSON.parse(item.snapshot)),
        updated: item.updated,
        jobId: links.find(link => link.schoolId === item.school_id)?.jobId || null
      }));
    for (const link of links)
      if (!items.some(item => item.schoolId === link.schoolId))
        items.push({
          schoolId: link.schoolId,
          row: link.row,
          fingerprint: schoolHash(link.row),
          updated: link.created,
          jobId: link.jobId
        });
    const history = this.schoolHistory(owner);
    const official = new Map(
      this.db
        .prepare('SELECT school_id,source_hash,payload FROM school_official_cache WHERE user_id=?')
        .all(owner)
        .map(x => [x.school_id, x])
    );
    return items.map(item => {
      const association = history
        .filter(event => event.schoolId === item.schoolId && ['link', 'relink'].includes(event.action))
        .at(-1);
      const job = item.jobId ? this.job(owner, item.jobId) : {},
        plan = item.jobId
          ? this.db.prepare('SELECT channel FROM application_plans WHERE user_id=? AND job_id=?').get(owner, item.jobId)
          : null;
      const requirement = plan
        ? {
            kind: { both: 'both', 'school-only': 'portal_only' }[plan.channel] || 'unknown',
            source: 'user',
            evidence: [],
            conflict: false
          }
        : schoolRequirement([item.row], job);
      const cached = official.get(item.schoolId),
        detail = cached?.source_hash === item.fingerprint ? JSON.parse(cached.payload) : null;
      const officialFacts = detail
        ? {
            ...item.row,
            jd: detail.jd,
            externalUrl: detail.url,
            officialTitle: detail.title,
            postedAt: detail.postedAt || item.row.postedAt || null,
            postedAtKind: detail.postedAtKind || null,
            sourceEvidence: detail.sourceEvidence,
            durationEvidence: detail.durationEvidence || item.row.durationEvidence || null,
            fullJd: detail.fullJd ?? null
          }
        : null;
      return {
        ...item,
        officialFacts,
        facts: officialFacts || { ...item.row, jd: item.row.jd || job.jd || '' },
        requirement,
        explicitMatch: Boolean(item.jobId && association && !AUTO_LINK_REASONS.has(association.reason))
      };
    });
  }
  // Batch callers pass lists they already read; IDs are unique per batch, so earlier rows' writes never change a later row's lookup.
  schoolListRow(
    owner,
    pasted,
    { links = this.schoolLinks(owner), opportunities = this.schoolOpportunities(owner) } = {}
  ) {
    const row = { ...pasted },
      link = links.find(link => link.schoolId === row.id);
    const current = opportunities.find(item => item.schoolId === row.id)?.row || {};
    const previous = {
      ...link?.row,
      ...Object.fromEntries(Object.entries(current).filter(([, value]) => value !== '' && value != null))
    };
    for (const key of [
      'url',
      'externalUrl',
      'requisitionId',
      'duration',
      'jd',
      'applicationInstructions',
      'durationSource',
      'durationEvidence',
      'sourceEvidence',
      'schoolCurrentPageEvidence',
      'schoolCapture',
      'officialTitle',
      'fieldEvidence',
      'eligibilityText',
      'citizenshipInfo'
    ])
      if (!row[key] && previous[key]) row[key] = previous[key];
    return row;
  }
  schoolListPlan(owner, text, preview) {
    const existing = this.schoolOpportunities(owner),
      observations = this.db
        .prepare(
          'SELECT school_id,submission_id FROM portal_submission_observations WHERE user_id=? ORDER BY school_id'
        )
        .all(owner);
    const confirmations = this.db
      .prepare(
        "SELECT id,school_snapshot,withdrawn,revision FROM submission_confirmations WHERE user_id=? AND channel='school' ORDER BY id"
      )
      .all(owner);
    const active = this.schoolSubmissionSources(owner),
      links = this.schoolLinks(owner);
    const changes = preview.rows
      .filter(item => item.row)
      .map(item => {
        const row = this.schoolListRow(owner, item.row, { links, opportunities: existing }),
          previous = existing.find(v => v.schoolId === row.id)?.row;
        const kind = !previous ? 'new' : schoolHash(previous) === schoolHash(row) ? 'unchanged' : 'updated';
        const statusChanged = Boolean(previous && (previous.sourceStatus || '') !== (row.sourceStatus || ''));
        const submitted = /^application submitted$/i.test(row.sourceStatus?.trim() || '');
        const history = confirmations.filter(v => JSON.parse(v.school_snapshot)?.schoolId === row.id);
        const withdrawn = history.some(v => v.withdrawn),
          known =
            observations.some(v => v.school_id === row.id) ||
            active.some(v => v.schoolId === row.id && v.channel === 'school') ||
            history.length;
        return {
          schoolId: row.id,
          company: row.company,
          title: row.title,
          kind,
          statusChanged,
          beforeStatus: previous?.sourceStatus || '',
          afterStatus: row.sourceStatus || '',
          submissionEffect: submitted
            ? withdrawn
              ? 'preserve_withdrawn'
              : known
                ? 'keep_school'
                : 'add_school'
            : 'none'
        };
      });
    const canConfirm =
      changes.length > 0 &&
      !preview.errors.length &&
      preview.rows.every(v => v.row) &&
      new Set(changes.map(v => v.schoolId)).size === changes.length;
    const counts = { new: 0, unchanged: 0, updated: 0, statusChanged: 0, schoolSubmissions: 0 };
    for (const v of changes) {
      counts[v.kind]++;
      counts.statusChanged += Number(v.statusChanged);
      counts.schoolSubmissions += Number(v.submissionEffect === 'add_school');
    }
    return {
      canConfirm,
      counts,
      changes,
      fingerprint: schoolHash({
        kind: 'school-list',
        text,
        preview: preview.fingerprint,
        existing: existing.map(v => ({ schoolId: v.schoolId, row: v.row })),
        observations,
        confirmations
      })
    };
  }
  confirmSchoolOpportunities(owner, input) {
    if (input.confirmed !== true) fail(400, '请先预览并明确确认导入学校列表');
    const text = textField(input.text, 150000, true),
      fingerprint = textField(input.fingerprint, 64, true),
      requestId = requestIdentifier(input.requestId);
    const requestHash = schoolHash({ kind: 'school-list', text, fingerprint });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.db
        .prepare('SELECT fingerprint,result FROM school_imports WHERE user_id=? AND request_id=?')
        .get(owner, requestId);
      if (prior) {
        if (prior.fingerprint !== requestHash) fail(409, '同一导入请求的内容已改变，请重新预览');
        this.db.exec('COMMIT');
        return JSON.parse(prior.result);
      }
      const preview = this.schoolPreview(owner, text);
      if (!preview.listImport.canConfirm) fail(400, '列表有重复编号或无法识别的行，请修正后重新预览');
      if (preview.listImport.fingerprint !== fingerprint) fail(409, '列表、学校资料或提交状态已变化，请重新预览后确认');
      const result = this.syncSchoolOpportunities(owner, text, preview);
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
  syncSchoolOpportunities(owner, text, preview = null) {
    textField(text, 150000, true);
    preview ||= this.schoolPreview(owner, text);
    if (preview.errors.length || preview.rows.some(item => !item.row))
      fail(400, '列表有无法识别的行，请修正后更新；原学校职位保留');
    const rows = preview.rows.map(item => item.row);
    if (!rows.length || new Set(rows.map(row => row.id)).size !== rows.length)
      fail(400, '没有有效职位或 School ID 重复，请核对');
    this.db.exec('SAVEPOINT school_list_sync');
    try {
      const links = this.schoolLinks(owner),
        opportunities = this.schoolOpportunities(owner);
      for (const pasted of rows) {
        const link = links.find(link => link.schoolId === pasted.id);
        const row = this.schoolListRow(owner, pasted, { links, opportunities });
        if (link && schoolHash(link.row) !== schoolHash(row)) {
          const job = this.job(owner, link.jobId),
            before = { schoolId: row.id, jobId: job.id, row: link.row, job },
            after = { ...before, row };
          this.schoolAudit(
            owner,
            row.id,
            'update',
            before,
            after,
            '本人粘贴更新学校列表',
            randomUUID(),
            schoolHash(row)
          );
          this.db
            .prepare('UPDATE school_links SET snapshot=? WHERE user_id=? AND school_id=?')
            .run(JSON.stringify(row), owner, row.id);
        }
        this.db
          .prepare(
            'INSERT INTO school_opportunities VALUES (?,?,?,?) ON CONFLICT(user_id,school_id) DO UPDATE SET snapshot=excluded.snapshot,updated=excluded.updated'
          )
          .run(owner, row.id, JSON.stringify(row), this.now());
      }
      const submissions = this.importPortalSubmissions(
        owner,
        rows.filter(row => /^application submitted$/i.test(row.sourceStatus?.trim() || '')).map(row => row.id),
        { kind: 'school-portal-paste', sha256: hash(text) }
      );
      const nextPreview = this.schoolPreview(owner, text);
      this.db.exec('RELEASE school_list_sync');
      return { updated: rows.length, preview: nextPreview, submissions };
    } catch (error) {
      this.db.exec('ROLLBACK TO school_list_sync; RELEASE school_list_sync');
      throw error;
    }
  }
  // A portal-reported submission is a fact to record even when local eligibility rules would hide the posting.
  startSchoolOpportunity(owner, schoolId, fingerprint, { portalSubmitted = false } = {}) {
    const item = this.schoolOpportunities(owner).find(item => item.schoolId === schoolId);
    if (!item) fail(404, '学校职位不存在');
    if (schoolHash(item.row) !== fingerprint) fail(409, '学校列表已更新，请刷新后重新选择');
    if (!portalSubmitted && this.citizenExclusion(owner, { ...item.facts, schoolId }))
      fail(409, '该岗位已按本账号的地区或公民资格条件排除；可在资格依据中核对');
    if (item.jobId) return this.job(owner, item.jobId);
    if (this.schoolSubmissionSources(owner, schoolId).some(s => s.channel === 'school'))
      fail(409, '已有学校提交历史，请在学校对照核查原关联');
    this.db.exec('SAVEPOINT school_start');
    try {
      const opportunity = this.opportunities(owner).find(j => j.schoolSources.some(s => s.schoolId === schoolId));
      const candidates = this.jobs(owner).filter(j => opportunity.draftIds.includes(j.id));
      if (candidates.length > 1) fail(409, '存在多个旧草稿，请在学校关联中选择要继续的记录');
      const existing = candidates[0];
      if (existing && this.schoolLinks(owner).some(link => link.jobId === existing.id && link.schoolId !== schoolId))
        fail(409, '该草稿已关联其他学校编号，请核对来源');
      const job = existing || this.saveJob(owner, { ...opportunity, location: opportunity.location || '', notes: '' });
      this.db
        .prepare('INSERT INTO school_links VALUES (?,?,?,?,?)')
        .run(owner, schoolId, job.id, JSON.stringify(item.row), this.now());
      this.schoolAudit(
        owner,
        schoolId,
        'link',
        null,
        { schoolId, jobId: job.id, row: item.row, job },
        portalSubmitted ? PORTAL_LINK_REASON : START_LINK_REASON,
        randomUUID(),
        fingerprint
      );
      this.db.exec('RELEASE school_start');
      return job;
    } catch (error) {
      this.db.exec('ROLLBACK TO school_start');
      this.db.exec('RELEASE school_start');
      throw error;
    }
  }
  importPortalSubmissions(owner, schoolIds, evidence = { kind: 'school-portal-paste' }) {
    if (!Array.isArray(schoolIds) || schoolIds.length > 100 || new Set(schoolIds).size !== schoolIds.length)
      fail(400, '学校编号列表无效');
    const result = { added: 0, existing: 0, skipped: 0, schoolIds: [] };
    let current = null;
    this.db.exec('SAVEPOINT portal_submitted');
    try {
      const opportunities = this.schoolOpportunities(owner);
      for (const schoolId of schoolIds) {
        current = { schoolId };
        const item = opportunities.find(item => item.schoolId === schoolId);
        if (item) current = item;
        if (!item) fail(404, '当前账号没有该学校编号');
        if (!/^application submitted$/i.test(item.row.sourceStatus?.trim() || '')) {
          result.skipped++;
          continue;
        }
        const known = this.db
          .prepare('SELECT * FROM portal_submission_observations WHERE user_id=? AND school_id=?')
          .get(owner, schoolId);
        if (known) {
          this.db
            .prepare(
              'UPDATE portal_submission_observations SET last_observed=?,last_evidence=? WHERE user_id=? AND school_id=?'
            )
            .run(this.now(), JSON.stringify(evidence), owner, schoolId);
          result.existing++;
          result.schoolIds.push(schoolId);
          continue;
        }
        // Keep prior manual/material submissions and local withdrawals authoritative.
        const historic = this.db
          .prepare(
            "SELECT id,job_id jobId,school_snapshot FROM submission_confirmations WHERE user_id=? AND channel='school'"
          )
          .all(owner)
          .filter(row => JSON.parse(row.school_snapshot)?.schoolId === schoolId);
        const legacy = this.schoolSubmissionSources(owner, schoolId)
          .filter(row => row.channel === 'school')
          .map(row => ({ id: row.submissionId, jobId: row.jobId }));
        const found = [...new Map([...historic, ...legacy].map(row => [row.id, row])).values()];
        if (found.length > 1) fail(409, '学校编号对应多个历史提交，请先核对记录');
        let existing = found[0],
          job = existing
            ? this.job(owner, existing.jobId)
            : this.startSchoolOpportunity(owner, schoolId, item.fingerprint, { portalSubmitted: true });
        existing ||= this.application(owner, job.id).submissions.find(row => row.channel === 'school');
        let id = existing?.id;
        if (!id) {
          id = randomUUID();
          const school = this.schoolLinks(owner).find(link => link.jobId === job.id);
          this.db
            .prepare(
              'INSERT INTO submission_confirmations (id,user_id,job_id,channel,submitted_date,receipt,source,school_snapshot,created,request_id,request_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
            )
            .run(
              id,
              owner,
              job.id,
              'school',
              '',
              'Application Submitted',
              'school-portal',
              JSON.stringify(school),
              this.now(),
              randomUUID(),
              schoolHash({ schoolId, evidence })
            );
          result.added++;
        } else result.existing++;
        this.db
          .prepare('INSERT INTO portal_submission_observations VALUES (?,?,?,?,?,?,?,?,?)')
          .run(
            owner,
            schoolId,
            job.id,
            id,
            JSON.stringify(item.row),
            this.now(),
            this.now(),
            JSON.stringify(evidence),
            JSON.stringify(evidence)
          );
        result.schoolIds.push(schoolId);
      }
      this.db.exec('RELEASE portal_submitted');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK TO portal_submitted');
      this.db.exec('RELEASE portal_submitted');
      // The whole batch rolls back, so say which row stopped it.
      if (current && error.status)
        error.message = `学校 ID ${current.schoolId}${current.row ? `（${current.row.company} · ${current.row.title}）` : ''}：${error.message}。本批未写入，请核对该条后重新预览。`;
      throw error;
    }
  }
  pendingSchoolOpportunities(owner) {
    const { jobIds, schoolIds } = this.submittedIdentities(owner),
      preferences = this.preferences(owner);
    return this.schoolOpportunities(owner)
      .map(item => ({
        ...item,
        facts: {
          ...item.facts,
          durationInfo: durationFacts(item.facts),
          eligibilityReview:
            citizenshipFacts(item.facts).uncertain.length > 0 || opportunityScope(item.facts, preferences).review
        }
      }))
      .filter(
        item =>
          !schoolIds.has(item.schoolId) &&
          !jobIds.has(item.jobId) &&
          !this.citizenExclusion(owner, { ...item.facts, ...item.row, schoolId: item.schoolId }, preferences)
      );
  }
}
