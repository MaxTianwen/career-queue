// Every stored row an account owns, as text: compare before and after to prove nothing changed.
export function accountSnapshot(store, owner) {
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const rows = {};
  for (const { name } of tables) {
    const columns = store.db.prepare(`PRAGMA table_info(${name})`).all();
    if (name === 'sessions' || !columns.some(column => column.name === 'user_id')) continue;
    rows[name] = store.db.prepare(`SELECT * FROM ${name} WHERE user_id=? ORDER BY rowid`).all(owner);
  }
  return JSON.stringify(rows);
}
