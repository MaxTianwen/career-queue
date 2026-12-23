// The shared catalogue of public postings written by a refresh.
import { citizenshipFacts } from '../../citizenship.mjs';
import { durationFacts } from '../../duration-facts.mjs';
import { mergePublication } from '../../publication-facts.mjs';
import { readAliases } from '../opportunity-aliases.mjs';
import { refreshNovelty } from '../refresh-novelty.mjs';
import { collapseSamePostings } from '../unified-opportunities.mjs';

export class CatalogueStore {
  catalogue() {
    const row = this.db.prepare('SELECT payload FROM catalogue WHERE id=1').get();
    return row ? JSON.parse(row.payload) : { jobs: [], sources: [], finishedAt: null };
  }
  saveCatalogue(result, { refreshId = null } = {}) {
    // A partial/failed source cannot erase its last successful records.
    const old = this.catalogue(),
      sources = new Map(result.sources.map(source => [source.id, source]));
    const notItsTurn = job =>
      (job.sources || [job.source]).some(source => sources.get(source.id)?.postponedBoards?.includes(job.boardId));
    const boardClosed = job => Boolean(sources.get('boards')?.closedBoards?.includes(job.boardId));
    const jobs = new Map(
      old.jobs
        .filter(
          job =>
            notItsTurn(job) ||
            boardClosed(job) ||
            (job.sources || [job.source]).some(source => {
              const status = sources.get(source.id);
              if (!status || status.status === 'complete') return !status;
              // The boards source is many boards: keep only records from the boards that failed this time.
              return source.id === 'boards' && status.status !== 'failed' && Array.isArray(status.failedBoards)
                ? status.failedBoards.includes(job.boardId)
                : true;
            })
        )
        .map(job => [
          job.id,
          {
            ...job,
            sourceUpdatedAt: job.sourceUpdatedAt || old.finishedAt || null,
            stale: notItsTurn(job) ? job.stale : true,
            boardClosed: notItsTurn(job) ? job.boardClosed : boardClosed(job)
          }
        ])
    );
    const previous = new Map(old.jobs.map(job => [job.id, job]));
    const firstSeenById = { ...old.discoveryHistory?.firstSeenById };
    const seen = new Set([...(old.discoveryHistory?.seenIds || []), ...old.jobs.map(j => j.id)]);
    for (const j of old.jobs) if (j.firstSeenAt && !firstSeenById[j.id]) firstSeenById[j.id] = j.firstSeenAt;
    for (const incoming of result.jobs) {
      const facts = citizenshipFacts(incoming),
        prior = previous.get(incoming.id)?.citizenshipInfo;
      const job = {
        ...incoming,
        citizenshipInfo: facts.restricted
          ? { ...facts, capturedAt: new Date(this.now()).toISOString(), sourceUrl: incoming.url }
          : prior?.restricted
            ? prior
            : facts
      };
      const cached = previous.get(job.id);
      Object.assign(
        job,
        mergePublication(
          incoming,
          cached ||
            (seen.has(job.id) || old.discoveryHistory?.complete === false
              ? { firstSeenAt: firstSeenById[job.id] || null }
              : undefined),
          this.now()
        )
      );
      if (firstSeenById[job.id]) job.firstSeenAt = firstSeenById[job.id];
      if (job.firstSeenAt) firstSeenById[job.id] = job.firstSeenAt;
      job.durationEvidence = incoming.durationEvidence || cached?.durationEvidence || null;
      jobs.set(
        job.id,
        cached?.jd && (!job.jd || (cached.fullJd && !job.fullJd))
          ? {
              ...job,
              ...Object.fromEntries(
                [
                  'title',
                  'location',
                  'workMode',
                  'deadline',
                  'deadlineEvidence',
                  'requisitionId',
                  'sourceEvidence',
                  'fieldEvidence',
                  'duration',
                  'durationText',
                  'durationMonths',
                  'durationRange',
                  'fullJd',
                  'jdCompleteness',
                  'officialTitle',
                  'durationSource'
                ]
                  .filter(k => cached[k] && (!['deadline', 'deadlineEvidence'].includes(k) || !job.deadline))
                  .map(k => [k, cached[k]])
              ),
              sourceUpdatedAt: cached.sourceUpdatedAt || old.finishedAt || null,
              jd: cached.jd,
              stale: true,
              detailError: job.detailError || '正文暂不可读，保留上次正文，请核实'
            }
          : { ...job, sourceUpdatedAt: result.finishedAt || new Date(this.now()).toISOString(), stale: false }
      );
    }
    const value = {
      ...result,
      discoveryHistory: old.discoveryHistory,
      refreshBatch: old.refreshBatch,
      jobs: collapseSamePostings([...jobs.values()]).map(job => ({ ...job, durationInfo: durationFacts(job) }))
    };
    if (refreshId) Object.assign(value, refreshNovelty(old, value, refreshId, this.now(), readAliases(this.db)));
    const kept = refreshId ? new Set(value.discoveryHistory.seenIds) : null;
    value.discoveryHistory = {
      ...value.discoveryHistory,
      firstSeenById: kept
        ? Object.fromEntries(Object.entries(firstSeenById).filter(([id]) => kept.has(id)))
        : firstSeenById
    };
    this.db
      .prepare('INSERT INTO catalogue VALUES (1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
      .run(JSON.stringify(value));
    return value;
  }
  // Every write through this connection advances total_changes(), so an unchanged version means
  // unchanged data. A rollback does not move it back, so nothing is cached inside a transaction.
  dataVersion() {
    if (this.db.isTransaction !== false) return null;
    // data_version moves when another connection to the same file commits.
    return (
      this.db.prepare('PRAGMA data_version').get().data_version +
      ':' +
      this.db.prepare('SELECT total_changes() n').get().n
    );
  }
}
