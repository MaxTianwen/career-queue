import { WorkspaceStore } from '../../src/v2/store.mjs';

// The app only creates its owner's account, from the command line. Checks that one account cannot
// reach another's data still need a second, ordinary one, and older databases can hold them.
export async function addMember(store, username, password) {
  const { id } = await store.createAdmin({ username, password });
  store.db.prepare("UPDATE users SET role='member' WHERE id=?").run(id);
  return store.authenticate({ username, password });
}
// The same for a database a running server has open.
export async function addMemberTo(database, username, password) {
  const store = new WorkspaceStore(database);
  try {
    return await addMember(store, username, password);
  } finally {
    store.close();
  }
}
