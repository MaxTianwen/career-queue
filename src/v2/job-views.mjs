import { inOpportunityScope } from '../start-terms.mjs';
import { recommend } from './catalogue.mjs';
import { scoreFor, resumeProfile } from './resume.mjs';
import { cachedClassification } from './resume-routing.mjs';

// Job lists as the browser sees them: stored postings plus match score and eligibility, with caching.
export class JobViews {
  constructor(store) {
    this.store = store;
    this.lists = new Map();
    this.scores = new Map();
  }
  // Same data version within the same minute gives the same list. The minute bounds time-based facts
  // (deadlines, today/yesterday); refresh status is added live by the caller.
  cached(owner, key, build) {
    const version = this.store.dataVersion(),
      minute = Math.floor(this.store.now() / 60000),
      id = owner + '|' + key,
      hit = this.lists.get(id);
    if (version !== null && hit?.version === version && hit.minute === minute) return hit.value;
    const value = build();
    if (version !== null) this.lists.set(id, { version, minute, value });
    return value;
  }
  // A score depends only on the owner's resume version and the JD text, so it is kept per owner and
  // resume version; a new upload or re-parse changes textHash and starts fresh. Bounded.
  score(owner, job, resume, profile) {
    const key = resume ? [owner, resume.fileId, resume.textHash, job.jd || ''].join('\u0000') : null;
    let score = key && this.scores.get(key);
    if (!score) {
      score = scoreFor(job, resume, profile);
      if (key) {
        if (this.scores.size >= 5000) this.scores.clear();
        this.scores.set(key, score);
      }
    }
    return score;
  }
  // Pass one cache object for all jobs of a request, so each resume is prepared only once.
  scored(owner, job, cache = {}) {
    cache.profiles ??= new Map();
    cache.score ??= (job, resume) => {
      if (resume && !cache.profiles.has(resume.fileId)) cache.profiles.set(resume.fileId, resumeProfile(resume));
      return this.score(owner, job, resume, resume ? cache.profiles.get(resume.fileId) : undefined);
    };
    const { resume, selection } = this.store.resolveResume(owner, job, cache),
      score = cache.score(job, resume);
    return {
      ...job,
      resumeSelection: selection,
      eligibilityExclusion: this.store.citizenExclusion(owner, job),
      match: {
        ...score,
        selection,
        ...(!resume && !score.missingJd ? { reason: selection.reason } : {})
      }
    };
  }
  saved(owner) {
    const cache = {},
      { jobIds } = this.store.submittedIdentities(owner);
    return this.store.jobs(owner).map(job => ({ ...this.scored(owner, job, cache), submitted: jobIds.has(job.id) }));
  }
  recommendations(owner) {
    return this.cached(owner, 'recommendations', () => {
      const { discoveryHistory, boardPauses, boardVisits, ...catalogue } = this.store.catalogue();
      const open = this.store.pendingOpportunities(owner).filter(job => inOpportunityScope(job)),
        preferences = this.store.preferences(owner),
        cache = {};
      return {
        ...catalogue,
        total: open.length,
        jobs: recommend(
          open.map(job => ({ ...job, classification: cachedClassification(job, cache) })),
          preferences,
          null,
          new Date(this.store.now())
        ).map(job => this.scored(owner, job, cache)),
        unsupportedType: Boolean(
          preferences.jobTypes && !['intern', 'co-op', 'intern,co-op'].includes(preferences.jobTypes)
        )
      };
    });
  }
  exclusions(owner) {
    return this.cached(owner, 'exclusions', () => this.store.eligibilityExclusions(owner));
  }
}
