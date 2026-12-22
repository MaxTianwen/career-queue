// Postings a person saved, and the merged list of saved, school and public postings.
import { randomUUID } from 'node:crypto';
import { citizenshipFacts } from '../../citizenship.mjs';
import { durationFacts } from '../../duration-facts.mjs';
import { sha256 as hash } from '../../hash.mjs';
import { opportunityScope } from '../../opportunity-scope.mjs';
import { readAliases, projectAliases } from '../opportunity-aliases.mjs';
import { fail, textField, jobFields, isLinkedInUrl } from './shared.mjs';
import { unifiedOpportunities } from '../unified-opportunities.mjs';

export class JobStore {
  setJobHidden(owner, id, hidden) {
    this.job(owner, id);
    if (typeof hidden !== 'boolean') fail(400, '隐藏状态必须为布尔值');
    this.db.prepare('UPDATE jobs SET hidden=?,returned=0 WHERE user_id=? AND id=?').run(Number(hidden), owner, id);
    return this.job(owner, id);
  }
  jobs(owner) {
    return this.db
      .prepare(
        'SELECT id,company,title,location,url,notes,created,jd,hidden,returned,(SELECT school_id FROM school_links WHERE school_links.job_id=jobs.id AND school_links.user_id=jobs.user_id LIMIT 1) schoolId FROM jobs WHERE user_id=? ORDER BY created DESC,id'
      )
      .all(owner);
  }
  job(owner, id) {
    const row = this.db
      .prepare(
        'SELECT id,company,title,location,url,notes,created,jd,hidden,returned,(SELECT school_id FROM school_links WHERE school_links.job_id=jobs.id AND school_links.user_id=jobs.user_id LIMIT 1) schoolId FROM jobs WHERE user_id=? AND id=?'
      )
      .get(owner, id);
    if (!row) fail(404, '未找到这条职位');
    return row;
  }
  saveJob(owner, input, id) {
    if (id) this.job(owner, id);
    const j = jobFields(input);
    if (id)
      this.db
        .prepare('UPDATE jobs SET company=?,title=?,location=?,url=?,notes=?,jd=? WHERE user_id=? AND id=?')
        .run(j.company, j.title, j.location, j.url, j.notes, j.jd, owner, id);
    else {
      if (this.db.prepare('SELECT count(*) n FROM jobs WHERE user_id=?').get(owner).n >= 500)
        fail(409, '本机预览每个账号最多保存 500 条职位');
      id = randomUUID();
      this.db
        .prepare('INSERT INTO jobs(id,user_id,company,title,location,url,notes,created,jd) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, owner, j.company, j.title, j.location, j.url, j.notes, this.now(), j.jd);
      // A job added from a LinkedIn posting is tracked as an Easy Apply; the plan can still be changed.
      if (isLinkedInUrl(j.url))
        this.db.prepare('INSERT INTO application_plans VALUES (?,?,?)').run(id, owner, 'linkedin');
    }
    return this.job(owner, id);
  }
  saveSuggested(owner, id) {
    const job = this.opportunities(owner).find(job => job.id === id);
    if (!job) fail(404, '岗位已变化，请刷新建议列表');
    if (this.citizenExclusion(owner, job)) fail(409, '该岗位已按本账号的地区或公民资格条件排除；可在资格依据中核对');
    if (job.schoolSources.length > 1) fail(409, '同一机会有多个学校编号，请从学校职位选择要准备的来源');
    if (job.schoolSources.length === 1) {
      const item = this.schoolOpportunities(owner).find(s => s.schoolId === job.schoolSources[0].schoolId);
      return this.setJobHidden(owner, this.startSchoolOpportunity(owner, item.schoolId, item.fingerprint).id, false);
    }
    if (job.draftIds.length > 1) fail(409, '存在多个旧草稿，请从继续准备中选择原记录');
    const existing = this.jobs(owner).find(saved => job.draftIds.includes(saved.id));
    return existing
      ? this.setJobHidden(owner, existing.id, false)
      : this.saveJob(owner, { ...job, location: job.location.slice(0, 200), notes: '' });
  }
  opportunities(owner) {
    const version = this.dataVersion(),
      hit = this.opportunityCache?.get(owner);
    if (version !== null && hit?.version === version) return hit.value;
    const catalogue = this.catalogue(),
      fresh = new Set(catalogue.refreshBatch?.newIds || []);
    const value = projectAliases(
      unifiedOpportunities(
        owner,
        { ...catalogue, jobs: catalogue.jobs.map(j => ({ ...j, newInRefresh: fresh.has(j.id) })) },
        this.schoolOpportunities(owner),
        this.jobs(owner)
      ),
      readAliases(this.db)
    );
    if (version !== null) (this.opportunityCache ??= new Map()).set(owner, { version, value });
    return value;
  }
  pendingOpportunities(owner) {
    const { jobIds, schoolIds } = this.submittedIdentities(owner),
      preferences = this.preferences(owner);
    return this.opportunities(owner)
      .map(job => ({
        ...job,
        durationInfo: durationFacts(job),
        eligibilityReview: citizenshipFacts(job).uncertain.length > 0 || opportunityScope(job, preferences).review
      }))
      .filter(
        job =>
          !job.draftIds.some(id => jobIds.has(id)) &&
          !job.schoolSources.some(source => schoolIds.has(source.schoolId)) &&
          !this.citizenExclusion(owner, job, preferences)
      );
  }
  citizenExclusion(owner, job, preferences = this.preferences(owner)) {
    const scope = opportunityScope(job, preferences);
    if (scope.excluded) return scope;
    if (!preferences.excludeCitizenOnly) return null;
    const sources = [job, ...(job.schoolSources || []).map(source => ({ ...source.row, schoolId: source.schoolId }))];
    for (const source of sources) {
      const saved = preferences.citizenExclusions?.[source.schoolId || source.id];
      const found = citizenshipFacts(source);
      const persisted = source.citizenshipInfo;
      if (saved || found.restricted || persisted?.restricted) {
        const base = persisted?.restricted ? persisted : found;
        return (
          saved || {
            ...base,
            sourceUrl: base.sourceUrl || source.externalUrl || source.url || '',
            capturedAt: base.capturedAt || source.sourceUpdatedAt || null
          }
        );
      }
    }
    return null;
  }
  eligibilityExclusions(owner) {
    return this.opportunities(owner).flatMap(job => {
      const reason = this.citizenExclusion(owner, job);
      return reason
        ? [
            {
              id: job.id,
              company: job.company,
              title: job.title,
              schoolIds: job.schoolSources.map(s => s.schoolId),
              reason
            }
          ]
        : [];
    });
  }
  migrationReceipts(owner) {
    return this.db
      .prepare(
        'SELECT id,source_key sourceKey,job_id jobId,snapshot,created FROM migration_receipts WHERE user_id=? ORDER BY created,id'
      )
      .all(owner)
      .map(({ snapshot, ...row }) => ({ ...row, ...JSON.parse(snapshot) }));
  }
  // Operator-only provenance entry; never imports files, reviews or submission state.
  recordMigration(owner, input) {
    const job = this.job(owner, input.jobId),
      sourceKey = textField(input.sourceKey, 24, true);
    if (!/^[a-f0-9]{24}$/.test(sourceKey) || input.source !== 'v1-notion') fail(400, '迁入来源无效');
    const source = {};
    for (const field of ['company', 'title', 'location', 'url', 'notes', 'jd', 'term', 'status'])
      source[field] = textField(
        input.original?.[field] ?? '',
        field === 'jd' ? 60000 : field === 'notes' ? 5000 : field === 'url' ? 2000 : 200,
        ['company', 'title'].includes(field)
      );
    if (!Array.isArray(input.documents) || input.documents.length > 20) fail(400, '历史文件映射无效');
    const ids = new Set();
    const documents = input.documents.map(item => {
      const file = this.file(owner, item.fileId);
      if (ids.has(file.id) || item.sha256 !== file.sha256) fail(409, '历史文件重复或哈希不符');
      ids.add(file.id);
      return {
        fileId: file.id,
        name: file.name,
        sha256: file.sha256,
        format: file.format,
        version: textField(item.version, 100, true),
        baseline: textField(item.baseline ?? '未知旧基准', 200, true),
        classification: 'historical-generated-unreviewed'
      };
    });
    const snapshot = {
      source: 'v1-notion',
      original: source,
      documents,
      targetAtMigration: { company: job.company, title: job.title }
    };
    if (input.migration) {
      if (![input.migration.bundleHash, input.migration.previewFingerprint].every(x => /^[a-f0-9]{64}$/.test(x ?? '')))
        fail(400, '迁入预览标识无效');
      snapshot.migration = {
        bundleHash: input.migration.bundleHash,
        previewFingerprint: input.migration.previewFingerprint
      };
    }
    const fingerprint = hash(
      JSON.stringify({
        jobId: job.id,
        source,
        documents,
        ...(snapshot.migration ? { migration: snapshot.migration } : {})
      })
    );
    const existing = this.db
      .prepare('SELECT fingerprint FROM migration_receipts WHERE user_id=? AND source_key=?')
      .get(owner, sourceKey);
    if (existing && existing.fingerprint !== fingerprint) fail(409, '来源或映射已变化，不能覆盖迁入记录');
    if (!existing)
      this.db
        .prepare('INSERT INTO migration_receipts VALUES (?,?,?,?,?,?,?)')
        .run(randomUUID(), owner, sourceKey, job.id, fingerprint, JSON.stringify(snapshot), this.now());
    return this.migrationReceipts(owner).find(row => row.sourceKey === sourceKey);
  }
}
