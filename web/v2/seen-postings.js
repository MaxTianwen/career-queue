const DAY = 86400000,
  LIMIT = 5000;

// Which postings this account has already looked at, kept in this browser.
// A posting is unseen when it was first found after `since` and was not marked. The first use starts one
// day back, so the postings that are already in the list do not all count as unseen.
export function seenPostings({ storage, account, now = Date.now }) {
  const memory = new Map(),
    key = () => 'cq-seen-' + account();
  function read() {
    try {
      const value = JSON.parse(storage?.getItem(key()) ?? memory.get(key()));
      if (Number.isFinite(value?.since) && Array.isArray(value.ids)) return value;
    } catch {}
    return write({ since: now() - DAY, ids: [] });
  }
  function write(value) {
    memory.set(key(), JSON.stringify(value));
    try {
      storage?.setItem(key(), JSON.stringify(value));
    } catch {}
    return value;
  }
  return {
    // Reads the record once and returns the test for a whole list.
    unseen() {
      if (!account()) return () => false;
      const { since, ids } = read(),
        seen = new Set(ids);
      return job => Date.parse(job.firstSeenAt) > since && !seen.has(job.id);
    },
    mark(marked) {
      const value = read();
      write({ ...value, ids: [...new Set([...value.ids, ...marked])].slice(-LIMIT) });
    },
    unmark(marked) {
      const value = read(),
        undone = new Set(marked);
      write({ ...value, ids: value.ids.filter(id => !undone.has(id)) });
    }
  };
}
