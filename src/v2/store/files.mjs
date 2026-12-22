// Uploaded files, the recycle bin and parsed resume text.
import { randomUUID } from 'node:crypto';
import { sha256 as hash } from '../../hash.mjs';
import { resolveResume, routingBindings, setBaseline, setOverride, unbindFile } from '../resume-routing.mjs';
import { FILE_BYTES, fail, textField } from './shared.mjs';

export class FileStore {
  files(owner, { includeDeleted = false } = {}) {
    const trash = this.db.prepare('SELECT file_id,deleted_at FROM file_trash WHERE user_id=?').all(owner);
    return this.db
      .prepare('SELECT id,name,format,size,sha256,created FROM files WHERE user_id=? ORDER BY created DESC,id')
      .all(owner)
      .map(file => ({
        ...file,
        deletedAt: trash.find(t => t.file_id === file.id)?.deleted_at ?? null,
        origin: this.fileOrigin(owner, file.id),
        ...this.fileKind(owner, file.id),
        deleteBlocked: this.fileUseReason(owner, file.id),
        useKind: this.fileUseKind(owner, file.id),
        baselineTracks: this.db
          .prepare('SELECT track FROM resume_track_baselines WHERE user_id=? AND file_id=? ORDER BY track')
          .all(owner, file.id)
          .map(row => row.track),
        scoring: !!this.db.prepare('SELECT 1 FROM active_resume WHERE user_id=? AND file_id=?').get(owner, file.id)
      }))
      .filter(file => includeDeleted || file.deletedAt === null)
      .map(file => (file.deletedAt === null ? file : { ...file, purgeBlocked: this.filePurgeReason(owner, file.id) }));
  }
  fileKind(owner, id) {
    const roles = new Set();
    if (
      this.db.prepare('SELECT 1 FROM active_resume WHERE user_id=? AND file_id=?').get(owner, id) ||
      this.db.prepare('SELECT 1 FROM generated_resumes WHERE user_id=? AND (pdf_id=? OR docx_id=?)').get(owner, id, id)
    )
      roles.add('resume');
    for (const row of this.db.prepare('SELECT snapshot FROM materials WHERE user_id=?').all(owner)) {
      const value = JSON.parse(row.snapshot);
      if (value.resume?.id === id) roles.add('resume');
      if (value.cover?.id === id) roles.add('cover');
    }
    const explicit = this.db.prepare('SELECT kind FROM file_kinds WHERE user_id=? AND file_id=?').get(owner, id)?.kind;
    if (explicit) roles.add(explicit);
    return { kind: roles.size === 1 ? [...roles][0] : 'unknown', kindConflict: roles.size > 1 };
  }
  setFileKind(owner, id, kind) {
    this.file(owner, id);
    if (!['resume', 'cover'].includes(kind)) fail(400, '请选择简历或求职信');
    const current = this.fileKind(owner, id);
    if (current.kindConflict || (current.kind !== 'unknown' && current.kind !== kind))
      fail(409, '文件已有用途或历史引用，不能改为另一类；请上传独立原件');
    this.db
      .prepare('INSERT INTO file_kinds VALUES(?,?,?) ON CONFLICT(file_id) DO UPDATE SET kind=excluded.kind')
      .run(id, owner, kind);
    return this.files(owner).find(f => f.id === id);
  }
  fileOrigin(owner, id) {
    if (
      this.db
        .prepare('SELECT snapshot FROM offline_results WHERE user_id=?')
        .all(owner)
        .some(r => Object.values(JSON.parse(r.snapshot).files).some(f => f.id === id && !f.reused))
    )
      return { kind: 'generated', label: '离线导入成品 · 待人工核对' };
    for (const row of this.db.prepare('SELECT snapshot,created FROM migration_receipts WHERE user_id=?').all(owner)) {
      const s = JSON.parse(row.snapshot),
        d = s.documents?.find(d => d.fileId === id);
      if (d)
        return {
          kind: 'historical-generated',
          label: `历史生成稿 · ${s.original?.company || s.targetAtMigration?.company || ''} · ${d.version || d.name}`,
          importedAt: row.created
        };
    }
    if (
      this.db.prepare('SELECT id FROM generated_resumes WHERE user_id=? AND (pdf_id=? OR docx_id=?)').get(owner, id, id)
    )
      return { kind: 'generated', label: '本机生成稿' };
    return { kind: 'uploaded', label: '上传原件' };
  }
  fileUseKind(owner, id) {
    if (
      this.db.prepare('SELECT 1 FROM resume_track_baselines WHERE user_id=? AND file_id=?').get(owner, id) ||
      this.db.prepare('SELECT 1 FROM job_resume_overrides WHERE user_id=? AND file_id=?').get(owner, id)
    )
      return 'binding';
    if (this.db.prepare('SELECT 1 FROM active_resume WHERE user_id=? AND file_id=?').get(owner, id)) return 'active';
    return null;
  }
  fileUseReason(owner, id) {
    return (
      {
        binding: 'CS/Data基准或单岗原件仍在使用，请先解除绑定',
        active: '当前评分简历：请先停用，再移入回收站'
      }[this.fileUseKind(owner, id)] ?? null
    );
  }
  // History that still reads the bytes keeps the file; it can stay in the trash instead.
  // Migration receipts keep their own name/hash/version copy and never read the bytes, so they don't block.
  filePurgeReason(owner, id) {
    const reason = this.fileUseReason(owner, id);
    if (reason) return reason;
    const history = this.fileHistoryReason(owner, id, { skip: ['migration_receipts'] });
    return history
      ? `${history.replace(/，归档后仍保留历史读取$/, '')}，为保留历史不能彻底删除，可继续留在回收站`
      : null;
  }
  fileHistoryReason(owner, id, { skip = [] } = {}) {
    if (
      this.db
        .prepare('SELECT snapshot FROM offline_results WHERE user_id=?')
        .all(owner)
        .some(r => Object.values(JSON.parse(r.snapshot).files).some(f => f.id === id))
    )
      return '离线成品历史';
    for (const [table, label] of [
      ['materials', '申请材料历史'],
      ['submissions', '提交历史'],
      ['generated_resumes', '生成版本历史'],
      ['migration_receipts', '历史迁入记录'],
      ['question_drafts', '申请问答'],
      ['question_history', '申请问答历史'],
      ['application_preparation', '申请准备记录'],
      ['offline_packets', '离线任务包']
    ]) {
      if (skip.includes(table)) continue;
      if (this.mentionsFile(table, owner, id)) return `已关联${label}，归档后仍保留历史读取`;
    }
    return null;
  }
  // Does any text column of this owner's rows in a history table contain the file id? Runs in SQLite
  // instead of loading every row into JavaScript; the query is built once per table.
  mentionsFile(table, owner, id) {
    this.fileMentionQueries ??= new Map();
    if (!this.fileMentionQueries.has(table)) {
      const columns = this.db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .filter(c => /TEXT/i.test(c.type) && c.name !== 'user_id')
        .map(c => `instr(${c.name}, :id) > 0`);
      this.fileMentionQueries.set(
        table,
        this.db.prepare(`SELECT 1 FROM ${table} WHERE user_id=:owner AND (${columns.join(' OR ')}) LIMIT 1`)
      );
    }
    return !!this.fileMentionQueries.get(table).get({ owner, id });
  }
  historyFile(owner, id) {
    const file = this.file(owner, id, { includeDeleted: true });
    if (!this.fileHistoryReason(owner, id)) fail(404, '未找到此账号的历史文件引用');
    return file;
  }
  downloadFile(owner, id) {
    try {
      return this.file(owner, id);
    } catch (error) {
      if (error.status !== 409 || !this.fileHistoryReason(owner, id)) throw error;
      return this.historyFile(owner, id);
    }
  }
  trashFile(owner, id, input) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const file = this.file(owner, id, { includeDeleted: true });
      if (input.confirmed !== true || input.name !== file.name || input.sha256 !== file.sha256)
        fail(409, '请核对文件名和类型后确认删除');
      const prior = this.db.prepare('SELECT deleted_at FROM file_trash WHERE user_id=? AND file_id=?').get(owner, id);
      if (!prior) {
        const reason = this.fileUseReason(owner, id);
        if (reason) fail(409, reason);
        this.db.prepare('INSERT INTO file_trash VALUES (?,?,?)').run(id, owner, this.now());
        this.db.prepare('DELETE FROM pdf_reviews WHERE user_id=? AND file_id=?').run(owner, id);
      }
      this.db.exec('COMMIT');
      return { id, deleted: true };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  // Permanent delete: only from the trash, after the name and hash are confirmed again.
  purgeFile(owner, id, input) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const file = this.file(owner, id, { includeDeleted: true });
      if (input.confirmed !== true || input.name !== file.name || input.sha256 !== file.sha256)
        fail(409, '请核对文件名后确认彻底删除');
      if (!this.db.prepare('SELECT 1 FROM file_trash WHERE user_id=? AND file_id=?').get(owner, id))
        fail(409, '请先移入回收站，再彻底删除');
      const reason = this.filePurgeReason(owner, id);
      if (reason) fail(409, reason);
      for (const table of ['resume_text', 'pdf_reviews', 'file_kinds', 'file_trash'])
        this.db.prepare(`DELETE FROM ${table} WHERE user_id=? AND file_id=?`).run(owner, id);
      this.db.prepare('DELETE FROM files WHERE user_id=? AND id=?').run(owner, id);
      this.db.exec('COMMIT');
      return { id, purged: true };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  restoreFile(owner, id) {
    this.file(owner, id, { includeDeleted: true });
    this.db.prepare('DELETE FROM file_trash WHERE user_id=? AND file_id=?').run(owner, id);
    return { id, deleted: false };
  }
  saveFile(owner, name, bytes, kind = 'unknown') {
    if (!['unknown', 'resume', 'cover'].includes(kind)) fail(400, '文件用途不正确');
    textField(name, 160, true);
    if (/[\u0000-\u001f\u007f]/.test(name)) fail(400, '文件名不能包含控制字符');
    const format = name.split('.').pop().toLowerCase();
    if (/[\\/]/.test(name) || !['pdf', 'docx'].includes(format)) fail(400, '请选择 PDF 或 DOCX 文件');
    if (!bytes.length || bytes.length > FILE_BYTES) fail(413, '单个文件需大于 0 且不超过 5MB');
    const signature =
      format === 'pdf'
        ? bytes.subarray(0, 5).toString() === '%PDF-'
        : bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]));
    if (!signature) fail(400, '文件类型与内容不一致');
    const total = this.db.prepare('SELECT coalesce(sum(size),0) size,count(*) n FROM files WHERE user_id=?').get(owner);
    if (total.size + bytes.length > 20 * 1024 * 1024 || total.n >= 20)
      fail(409, '本机预览每人最多 20 个文件、合计 20MB');
    const id = randomUUID();
    this.db.exec('SAVEPOINT file_upload');
    try {
      this.db
        .prepare('INSERT INTO files VALUES (?,?,?,?,?,?,?,?)')
        .run(id, owner, name, format, bytes.length, hash(bytes), this.now(), bytes);
      if (kind !== 'unknown') this.db.prepare('INSERT INTO file_kinds VALUES(?,?,?)').run(id, owner, kind);
      this.db.exec('RELEASE file_upload');
    } catch (error) {
      this.db.exec('ROLLBACK TO file_upload; RELEASE file_upload');
      throw error;
    }
    return this.files(owner).find(file => file.id === id);
  }
  file(owner, id, { includeDeleted = false } = {}) {
    const row = this.db.prepare('SELECT * FROM files WHERE user_id=? AND id=?').get(owner, id);
    if (!row) fail(404, '未找到这个文件');
    if (!includeDeleted && this.db.prepare('SELECT 1 FROM file_trash WHERE user_id=? AND file_id=?').get(owner, id))
      fail(409, '文件在回收站，请先还原');
    return row;
  }
  parsedResume(owner, id) {
    this.file(owner, id);
    if (this.fileKind(owner, id).kind === 'cover') fail(409, '求职信不能作为评分简历');
    return (
      this.db
        .prepare(
          `SELECT r.text,r.text_hash textHash,r.pages,r.parser,f.id fileId,f.name,f.sha256 fileSha
      FROM resume_text r JOIN files f ON f.id=r.file_id WHERE r.user_id=? AND r.file_id=? AND f.user_id=?`
        )
        .get(owner, id, owner) ?? null
    );
  }
  saveParsed(owner, id, parsed) {
    this.file(owner, id);
    if (this.fileKind(owner, id).kind === 'cover') fail(409, '求职信不能作为评分简历');
    const text = textField(parsed.text, 100000, true);
    if (text.replace(/\s/g, '').length < 40) fail(422, '未提取到足够文字');
    this.db
      .prepare('INSERT OR IGNORE INTO resume_text VALUES (?,?,?,?,?,?)')
      .run(id, owner, text, hash(text), parsed.pages ?? null, parsed.parser);
    return this.parsedResume(owner, id);
  }
  resumeBindings(owner) {
    return routingBindings(this, owner);
  }
  setResumeBaseline(owner, track, input) {
    return setBaseline(this, owner, track, input);
  }
  unbindResumeFile(owner, id) {
    return unbindFile(this, owner, id);
  }
  setResumeOverride(owner, id, input) {
    return setOverride(this, owner, id, input);
  }
  resolveResume(owner, job, cache) {
    return resolveResume(this, owner, job, cache);
  }
  activeResume(owner) {
    const row = this.db.prepare('SELECT file_id FROM active_resume WHERE user_id=?').get(owner);
    return row ? this.parsedResume(owner, row.file_id) : null;
  }
  activateResume(owner, input) {
    const parsed = this.parsedResume(owner, textField(input.fileId, 36, true));
    if (!parsed || input.confirmed !== true || input.textHash !== parsed.textHash || input.fileSha !== parsed.fileSha)
      fail(409, '请先核对当前文件的提取文字并确认启用');
    this.db
      .prepare('INSERT INTO active_resume VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET file_id=excluded.file_id')
      .run(owner, parsed.fileId);
    return parsed;
  }
  clearResume(owner) {
    this.db.prepare('DELETE FROM active_resume WHERE user_id=?').run(owner);
  }
}
