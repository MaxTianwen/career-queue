import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { WorkspaceSecurity } from './workspace-security.mjs';
import { installAccounts, installTables } from './store/schema.mjs';
import { AccountStore } from './store/accounts.mjs';
import { JobStore } from './store/jobs.mjs';
import { CatalogueStore } from './store/catalogue.mjs';
import { SchoolListStore } from './store/school-list.mjs';
import { SchoolLinkStore } from './store/school-links.mjs';
import { FileStore } from './store/files.mjs';
import { SubmissionStore } from './store/submissions.mjs';

// One SQLite connection for the whole workspace. The methods live in store/, one class per area;
// they share this.db and call each other through this.
// Owner IDs always come from a validated session, never request body fields.
export class WorkspaceStore {
  constructor(filename, { now = Date.now, readOnly = false } = {}) {
    if (!readOnly) mkdirSync(dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename, { readOnly });
    this.now = now;
    this.authBusy = 0;
    if (readOnly) return;
    installAccounts(this.db);
    this.security = new WorkspaceSecurity(this);
    installTables(this.db, this.now);
  }
  close() {
    this.db.close();
  }
}

for (const part of [
  AccountStore,
  JobStore,
  CatalogueStore,
  SchoolListStore,
  SchoolLinkStore,
  FileStore,
  SubmissionStore
])
  for (const [name, method] of Object.entries(Object.getOwnPropertyDescriptors(part.prototype))) {
    if (name === 'constructor') continue;
    if (name in WorkspaceStore.prototype) throw new Error(`Store method defined twice: ${name}`);
    Object.defineProperty(WorkspaceStore.prototype, name, method);
  }
