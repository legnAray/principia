import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { decodeNote, type PaperNote } from '@principia/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPrincipiaApp, type PrincipiaAppContext } from '../app.js';
import { computeBufferMd5, computeFileMd5 } from '../store/fs-store.js';
import {
  GOOGLE_DRIVE_SCOPE,
  type DriveFileRecord,
  type DriveTransport,
} from './gdrive-sync.js';

interface StoredMockFile {
  record: DriveFileRecord;
  content: Buffer;
  trashed: boolean;
}

class InMemoryMockDriveTransport implements DriveTransport {
  readonly files = new Map<string, StoredMockFile>();
  private nextId = 1;
  failDownloadsForPaperId: string | null = null;
  downloadAttempts = 0;

  async findRootFolder(): Promise<DriveFileRecord | null> {
    for (const item of this.files.values()) {
      if (
        !item.trashed &&
        item.record.mimeType === 'application/vnd.google-apps.folder' &&
        item.record.appProperties.principiaApp === 'principia' &&
        item.record.appProperties.principiaRole === 'root'
      ) {
        return { ...item.record };
      }
    }
    return null;
  }

  async createFolder(
    name: string,
    parentId: string | null,
    appProperties: Record<string, string>,
  ): Promise<DriveFileRecord> {
    const id = `drv_${this.nextId++}`;
    const record: DriveFileRecord = {
      id,
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: parentId ? [parentId] : [],
      md5Checksum: null,
      modifiedTime: new Date().toISOString(),
      appProperties: { ...appProperties },
    };
    this.files.set(id, { record, content: Buffer.alloc(0), trashed: false });
    return { ...record };
  }

  async listPrincipiaFiles(): Promise<DriveFileRecord[]> {
    const out: DriveFileRecord[] = [];
    for (const item of this.files.values()) {
      if (!item.trashed && item.record.appProperties.principiaApp === 'principia') {
        out.push({ ...item.record, appProperties: { ...item.record.appProperties } });
      }
    }
    return out;
  }

  async downloadBuffer(fileId: string): Promise<Buffer> {
    const item = this.files.get(fileId);
    if (!item || item.trashed) throw new Error(`Remote file ${fileId} not found`);
    return Buffer.from(item.content);
  }

  async downloadToFile(fileId: string, destPath: string): Promise<void> {
    this.downloadAttempts += 1;
    const item = this.files.get(fileId);
    if (!item || item.trashed) throw new Error(`Remote file ${fileId} not found`);
    if (
      this.failDownloadsForPaperId &&
      item.record.appProperties.paperId === this.failDownloadsForPaperId
    ) {
      throw new Error('Simulated mid-transfer network reset (ECONNRESET)');
    }
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, item.content);
  }

  async uploadJson(options: {
    existingFileId?: string;
    name: string;
    parentId: string;
    appProperties: Record<string, string>;
    content: Buffer;
  }): Promise<DriveFileRecord> {
    const md5 = computeBufferMd5(options.content);
    if (options.existingFileId && this.files.has(options.existingFileId)) {
      const existing = this.files.get(options.existingFileId)!;
      existing.record.name = options.name;
      existing.record.appProperties = { ...options.appProperties };
      existing.record.md5Checksum = md5;
      existing.record.modifiedTime = new Date().toISOString();
      existing.content = Buffer.from(options.content);
      return { ...existing.record };
    }

    const id = `drv_${this.nextId++}`;
    const record: DriveFileRecord = {
      id,
      name: options.name,
      mimeType: 'application/json',
      parents: [options.parentId],
      md5Checksum: md5,
      modifiedTime: new Date().toISOString(),
      appProperties: { ...options.appProperties },
    };
    this.files.set(id, { record, content: Buffer.from(options.content), trashed: false });
    return { ...record };
  }

  async uploadFileFromPath(options: {
    existingFileId?: string;
    name: string;
    parentId: string;
    mimeType: string;
    appProperties: Record<string, string>;
    filePath: string;
  }): Promise<DriveFileRecord> {
    const buf = await fs.readFile(options.filePath);
    const md5 = computeBufferMd5(buf);
    if (options.existingFileId && this.files.has(options.existingFileId)) {
      const existing = this.files.get(options.existingFileId)!;
      existing.record.name = options.name;
      existing.record.appProperties = { ...options.appProperties };
      existing.record.md5Checksum = md5;
      existing.record.modifiedTime = new Date().toISOString();
      existing.content = buf;
      return { ...existing.record };
    }

    const id = `drv_${this.nextId++}`;
    const record: DriveFileRecord = {
      id,
      name: options.name,
      mimeType: options.mimeType,
      parents: [options.parentId],
      md5Checksum: md5,
      modifiedTime: new Date().toISOString(),
      appProperties: { ...options.appProperties },
    };
    this.files.set(id, { record, content: buf, trashed: false });
    return { ...record };
  }

  async renameFile(fileId: string, newName: string): Promise<DriveFileRecord> {
    const item = this.files.get(fileId);
    if (!item || item.trashed) throw new Error(`Remote file ${fileId} not found`);
    item.record.name = newName;
    item.record.modifiedTime = new Date().toISOString();
    return { ...item.record };
  }

  async trashFile(fileId: string): Promise<void> {
    const item = this.files.get(fileId);
    if (item) {
      item.trashed = true;
    }
  }
}

function makePdfBuffer(seed: string): Buffer {
  return Buffer.from(
    `%PDF-1.4
% ${seed} ${crypto.createHash('sha256').update(seed).digest('hex')}
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj
xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
trailer << /Size 4 /Root 1 0 R >>
startxref
190
%%EOF
`,
    'utf8',
  );
}

describe('M4 Compliant Manual Google Drive Sync (drive.file)', () => {
  let tmpRoot: string;
  let drive: InMemoryMockDriveTransport;
  let compA: PrincipiaAppContext;
  let compB: PrincipiaAppContext;
  let pdfPath1: string;
  let pdfPath2: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'principia-m4-test-'));
    drive = new InMemoryMockDriveTransport();

    pdfPath1 = path.join(tmpRoot, 'p1.pdf');
    pdfPath2 = path.join(tmpRoot, 'p2.pdf');
    await fs.writeFile(pdfPath1, makePdfBuffer('attention-paper'));
    await fs.writeFile(pdfPath2, makePdfBuffer('resnet-paper'));

    compA = await createPrincipiaApp({
      dataDir: path.join(tmpRoot, 'computerA'),
      port: 4191,
      driveTransportFactory: async () => drive,
      syncRetryBaseDelayMs: 5,
    });

    compB = await createPrincipiaApp({
      dataDir: path.join(tmpRoot, 'computerB'),
      port: 4192,
      driveTransportFactory: async () => drive,
      syncRetryBaseDelayMs: 5,
    });
  });

  afterEach(async () => {
    await compA.close();
    await compB.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('uses strictly drive.file scope and supports full Computer A -> empty Computer B restore with MD5 match while ignoring scratch & chat files', async () => {
    const statusRes = await compA.app.inject({ method: 'GET', url: '/api/sync/status' });
    expect(statusRes.json().scope).toBe(GOOGLE_DRIVE_SCOPE);

    // Create nested folders on Computer A
    const rootFolder = (
      await compA.app.inject({
        method: 'POST',
        url: '/api/folders',
        payload: { name: 'AI Research' },
      })
    ).json();
    const subFolder = (
      await compA.app.inject({
        method: 'POST',
        url: '/api/folders',
        payload: { name: 'Transformers', parentId: rootFolder.id },
      })
    ).json();

    // Import two papers on Computer A
    const paper1 = (
      await compA.app.inject({
        method: 'POST',
        url: '/api/papers/import-local',
        payload: {
          sourcePath: pdfPath1,
          title: 'Attention Is All You Need',
          authors: ['Ashish Vaswani'],
          publishedDate: '2017-06-12',
          folderIds: [subFolder.id],
          tags: ['transformer', 'nlp'],
        },
      })
    ).json();

    const paper2 = (
      await compA.app.inject({
        method: 'POST',
        url: '/api/papers/import-local',
        payload: {
          sourcePath: pdfPath2,
          title: 'Deep Residual Learning',
          authors: ['Kaiming He'],
          publishedDate: '2015-12-10',
          tags: ['vision'],
        },
      })
    ).json();

    // Create agent scratch files inside paper1 dir AND local chat records (MUST NEVER BE UPLOADED!)
    const paper1DirA = path.join(tmpRoot, 'computerA', 'papers', paper1.id);
    await fs.writeFile(path.join(paper1DirA, 'experiment.py'), 'print("agent scratch")');
    await fs.mkdir(path.join(paper1DirA, '.venv'), { recursive: true });
    await fs.writeFile(path.join(paper1DirA, '.venv', 'pyvenv.cfg'), 'home = /usr/bin');
    await compA.app.inject({
      method: 'POST',
      url: `/api/papers/${paper1.id}/chats`,
      payload: {},
    });

    // Sync Computer A -> Drive
    const syncARes = await compA.app.inject({ method: 'POST', url: '/api/sync/run' });
    expect(syncARes.statusCode).toBe(200);
    const reportA = syncARes.json();
    expect(reportA).toMatchObject({
      uploadedPapers: 2,
      downloadedPapers: 0,
      localActiveCount: 2,
      remoteActiveCount: 2,
      consistent: true,
      failures: [],
    });

    // Verify NO scratch files or chats were uploaded to Drive
    const allRemoteNames = Array.from(drive.files.values()).map((f) => f.record.name);
    expect(allRemoteNames).not.toContain('experiment.py');
    expect(allRemoteNames).not.toContain('pyvenv.cfg');
    expect(allRemoteNames.some((n) => n.startsWith('chat_'))).toBe(false);

    // Sync empty Computer B <- Drive
    const syncBRes = await compB.app.inject({ method: 'POST', url: '/api/sync/run' });
    expect(syncBRes.statusCode).toBe(200);
    const reportB = syncBRes.json();
    expect(reportB).toMatchObject({
      uploadedPapers: 0,
      downloadedPapers: 2,
      localActiveCount: 2,
      remoteActiveCount: 2,
      consistent: true,
      failures: [],
    });

    // Verify Computer B has identical papers, nested folders, tags, and byte-exact MD5 PDFs
    const papersB = (await compB.app.inject({ method: 'GET', url: '/api/papers' })).json().papers;
    expect(papersB).toHaveLength(2);
    const foldersB = (await compB.app.inject({ method: 'GET', url: '/api/folders' })).json().folders;
    expect(foldersB).toHaveLength(2);

    const md5A1 = await computeFileMd5(path.join(paper1DirA, paper1.pdfFilename));
    const md5B1 = await computeFileMd5(
      path.join(tmpRoot, 'computerB', 'papers', paper1.id, paper1.pdfFilename),
    );
    expect(md5B1).toBe(md5A1);

    // Verify scratch file did not leak to Computer B
    await expect(
      fs.access(path.join(tmpRoot, 'computerB', 'papers', paper1.id, 'experiment.py')),
    ).rejects.toThrow();

    // Verify title rename on Computer A cleanly renames remote & Computer B PDF with zero duplicates
    await new Promise((r) => setTimeout(r, 15));
    await compA.app.inject({
      method: 'PATCH',
      url: `/api/papers/${paper1.id}`,
      payload: { title: 'Attention Mechanism Foundations' },
    });
    const renameSyncA = (await compA.app.inject({ method: 'POST', url: '/api/sync/run' })).json();
    expect(renameSyncA.consistent).toBe(true);

    const remotePdfsForP1 = Array.from(drive.files.values()).filter(
      (f) => !f.trashed && f.record.appProperties.paperId === paper1.id && f.record.appProperties.principiaRole === 'paper-pdf',
    );
    expect(remotePdfsForP1).toHaveLength(1);
    expect(remotePdfsForP1[0].record.name).toBe('Attention Mechanism Foundations.pdf');

    const renameSyncB = (await compB.app.inject({ method: 'POST', url: '/api/sync/run' })).json();
    expect(renameSyncB.consistent).toBe(true);
    const filesInBDir1 = await fs.readdir(path.join(tmpRoot, 'computerB', 'papers', paper1.id));
    expect(filesInBDir1).toContain('Attention Mechanism Foundations.pdf');
    expect(filesInBDir1).not.toContain('Attention Is All You Need.pdf');

    // Verify deletion on Computer A propagates tombstone to Drive and Computer B without resurrecting
    await new Promise((r) => setTimeout(r, 15));
    await compA.app.inject({ method: 'DELETE', url: `/api/papers/${paper2.id}` });
    const delSyncA = (await compA.app.inject({ method: 'POST', url: '/api/sync/run' })).json();
    expect(delSyncA.consistent).toBe(true);
    expect(delSyncA.localActiveCount).toBe(1);
    expect(delSyncA.remoteActiveCount).toBe(1);

    const delSyncB = (await compB.app.inject({ method: 'POST', url: '/api/sync/run' })).json();
    expect(delSyncB.consistent).toBe(true);
    expect(delSyncB.localActiveCount).toBe(1);
    const papersBAfterDel = (await compB.app.inject({ method: 'GET', url: '/api/papers' })).json()
      .papers;
    expect(papersBAfterDel).toHaveLength(1);
    expect(papersBAfterDel[0].id).toBe(paper1.id);
    // Deleted PDF removed on Computer B too
    await expect(
      fs.access(path.join(tmpRoot, 'computerB', 'papers', paper2.id, paper2.pdfFilename)),
    ).rejects.toThrow();
  });

  describe('per-paper notes', () => {
    let id: string;
    let url: string;
    const sync = async (computer: PrincipiaAppContext) => computer.syncService.runSync();
    const list = async (computer: PrincipiaAppContext): Promise<PaperNote[]> =>
      (await computer.app.inject({ method: 'GET', url })).json().notes;

    async function save(computer: PrincipiaAppContext, text: string, previous?: PaperNote) {
      const response = await computer.app.inject({
        method: previous ? 'PUT' : 'POST',
        url: previous ? `${url}/${previous.revision}` : url,
        payload: { text, page: 3 },
      });
      expect(response.statusCode).toBe(previous ? 200 : 201);
      return (response.json().notes as PaperNote[]).find((n) => decodeNote(n.note) === text)!;
    }

    const remoteNotes = () => [...drive.files.values()].filter(
      (f) => !f.trashed && f.record.appProperties.principiaRole === 'paper-notes',
    );

    beforeEach(async () => {
      const paper = await compA.library.importLocalByPath(pdfPath1, {
        title: 'A paper with notes',
        authors: [],
        publishedDate: '2024-01-01',
      });
      id = paper.id;
      url = `/api/papers/${id}/notes`;
    });

    it.each(['A first', 'B first'])('recovers unseen notes after parent deletion (%s)', async (order) => {
      const base = await save(compA, 'previous local text');
      const unrelated = await save(compA, 'unrelated old text');
      await sync(compA);
      await sync(compB);
      await save(compB, 'temporary edit', unrelated);
      const edited = (await list(compB)).find((note) => note.key === unrelated.key)!;
      await compB.app.inject({ method: 'DELETE', url: url + '/' + edited.revision });
      await compA.library.deletePaper(id);
      await save(compB, 'B edited this offline', base);
      await save(compB, 'B added this offline');
      if (order === 'B first') await sync(compB);
      const reportA = await sync(compA);
      if (order === 'B first') {
        expect(reportA.noteConflicts).toMatchObject([{ paperId: id, recovered: true, count: 2 }]);
        expect((await compA.app.inject({ url: url + '/recovery' })).body).toContain('B added this offline');
      } else {
        expect(reportA.noteConflicts).toEqual([]);
      }
      expect(await sync(compB)).toMatchObject({
        consistent: false, failures: [],
        noteConflicts: [{ paperId: id, recovered: true, count: 2 }],
      });
      expect(await sync(compB)).toMatchObject({ consistent: true, noteConflicts: [] });
      expect(remoteNotes()).toHaveLength(0);
      expect((await compB.app.inject({ url: '/api/notes/recovered' })).json().papers)
        .toMatchObject([{ paperId: id, count: 2 }]);
      const exported = await compB.app.inject({ url: url + '/recovery' });
      expect(exported.statusCode).toBe(200);
      expect(exported.headers['content-disposition']).toContain('attachment');
      expect(exported.body).toContain('B edited this offline');
      expect(exported.body).toContain('B added this offline');
      expect(exported.body).toContain('previous local text');
      expect(exported.body).not.toContain('unrelated old text');
      expect(exported.body).not.toContain('temporary edit');
      expect((await compB.app.inject({ url })).statusCode).toBe(404);
      const metadata = JSON.stringify(await compA.fsStore.readPaperMeta(id));
      expect(metadata).not.toContain('previous local text');
      expect(metadata).not.toContain('offline');
    });

    it('leaves unarchived snapshots available to retry when recovery storage fails', async () => {
      await save(compA, 'original');
      await sync(compA);
      await sync(compB);
      await compA.library.deletePaper(id);
      await save(compB, 'retain on Drive');
      await sync(compB);
      const dir = path.join(compA.fsStore.config.localDir, 'recovered-notes');
      await fs.writeFile(dir, 'block creation of the recovery directory');
      expect((await sync(compA)).failures).toMatchObject([{ scope: 'notes', paperId: id }]);
      expect(remoteNotes()[0].content.toString()).toContain('retain on Drive');
      await fs.rm(dir);
      expect((await sync(compA)).noteConflicts).toMatchObject([{ recovered: true, count: 1 }]);
      expect((await compA.app.inject({ url: url + '/recovery' })).body).toContain('retain on Drive');
    });

    it('validates input, serializes concurrent saves and rejects stale changes', async () => {
      for (const payload of [{ text: '  ' }, { text: 'X', page: 0 }, { text: 'X', extra: 'Y' }]) {
        expect((await compA.app.inject({ method: 'POST', url, payload })).statusCode).toBe(400);
      }
      expect((await compB.app.inject({ method: 'GET', url })).statusCode).toBe(404);
      const [one, two] = await Promise.all([save(compA, 'first'), save(compA, 'second')]);
      expect(await list(compA)).toHaveLength(2);
      const edited = await save(compA, 'revised', one);
      expect(edited).toMatchObject({ key: one.key, dateAdded: one.dateAdded });
      expect(edited.revision).not.toBe(one.revision);
      for (const method of ['PUT', 'DELETE'] as const) {
        const stale = await compA.app.inject({
          method, url: `${url}/${one.revision}`,
          payload: method === 'PUT' ? { text: 'stale' } : undefined,
        });
        expect(stale.statusCode).toBe(409);
        expect(stale.json().code).toBe('STALE_NOTE');
      }
      expect(await list(compA)).toEqual(expect.arrayContaining([edited, two]));
    });

    it('restores child notes, syncs edits separately from metadata, and leaves scratch files local', async () => {
      const text = '第一行 & <test>\n\n**Key result** $a < b$\n&lt;end&gt; 📝';
      const note = await save(compA, text);
      expect(note).toMatchObject({ itemType: 'note', parentItem: id, page: 3 });
      expect(note.note).toContain('<div data-schema-version="9"><p>第一行 &amp; &lt;test&gt;</p>');
      const dir = compA.fsStore.getPaperDir(id);
      await fs.writeFile(path.join(dir, 'notes.json'), 'scratch');
      await fs.writeFile(path.join(dir, '.meta', 'draft.txt'), 'scratch');
      expect(await sync(compA)).toMatchObject({ syncedNotePapers: 1, consistent: true });
      expect(remoteNotes()).toHaveLength(1);
      expect(remoteNotes()[0].content.toString()).not.toContain('scratch');
      expect(await sync(compB)).toMatchObject({ syncedNotePapers: 1, downloadedPapers: 1 });
      expect(await list(compB)).toEqual([note]);
      const before = drive.files.size;
      expect(await sync(compB)).toMatchObject({ syncedNotePapers: 0, noteConflicts: [] });
      expect(drive.files.size).toBe(before);

      const edited = await save(compB, 'B’s edit', note);
      await compA.library.updatePaper(id, { title: 'New title' });
      await sync(compA);
      await sync(compB);
      await sync(compA);
      expect(await list(compA)).toEqual([edited]);
      expect((await compB.library.getPaperDetail(id)).title).toBe('New title');
      expect(remoteNotes()).toHaveLength(1);
      expect(remoteNotes()[0].content.toString()).not.toContain('第一行');

      await compA.library.deletePaper(id);
      await sync(compA);
      expect(await sync(compB)).toMatchObject({ consistent: true, noteConflicts: [] });
      expect((await compB.app.inject({ url: '/api/notes/recovered' })).json().papers).toEqual([]);
      expect(remoteNotes()).toHaveLength(0);
      await expect(fs.access(path.join(compB.fsStore.getPaperDir(id), '.meta', 'notes.json')))
        .rejects.toThrow();
      expect((await compB.app.inject({ method: 'GET', url })).statusCode).toBe(404);
    });

    it('keeps both offline edits and propagates resolution without resurrecting removed notes', async () => {
      const base = await save(compA, 'original');
      const other = await save(compA, 'delete me');
      await sync(compA);
      await sync(compB);
      const left = await save(compA, 'left', base);
      const right = await save(compB, 'right', base);
      await compA.app.inject({ method: 'DELETE', url: `${url}/${other.revision}` });
      await sync(compA);
      expect(await sync(compB)).toMatchObject({
        consistent: true,
        noteConflicts: [{ paperId: id, count: 1 }],
      });
      await sync(compA);
      expect(await list(compA)).toEqual(await list(compB));
      expect(await list(compA)).toHaveLength(2);
      expect(await list(compA)).toEqual(expect.arrayContaining([left, right]));
      await compB.app.inject({ method: 'DELETE', url: `${url}/${left.revision}` });
      await sync(compB);
      expect((await sync(compA)).noteConflicts).toEqual([]);
      expect(await list(compA)).toEqual([right]);
      await compA.app.inject({ method: 'DELETE', url: `${url}/${right.revision}` });
      await sync(compA);
      await sync(compB);
      expect(await list(compB)).toEqual([]);
      expect(JSON.parse(remoteNotes()[0].content.toString()).notes).toEqual([]);
    });

    it('reconciles simultaneous Drive publications and an edit concurrent with deletion', async () => {
      const note = await save(compA, 'initial');
      await sync(compA);
      await sync(compB);
      await compA.app.inject({ method: 'DELETE', url: `${url}/${note.revision}` });
      const a = await save(compA, 'independent');
      const b = await save(compB, 'offline edit', note);

      // Hold publication until both clients have downloaded the old snapshot.
      let release!: () => void;
      const ready = new Promise<void>((resolve) => { release = resolve; });
      const upload = drive.uploadJson.bind(drive);
      let waiting = 0;
      drive.uploadJson = async (options) => {
        if (options.appProperties.principiaRole === 'paper-notes') {
          if (++waiting === 2) release();
          await ready;
        }
        return upload(options);
      };
      const reports = await Promise.all([sync(compA), sync(compB)]);
      expect(reports.every((report) => report.consistent)).toBe(true);
      drive.uploadJson = upload;
      expect(remoteNotes()).toHaveLength(2);
      await sync(compA);
      await sync(compB);
      expect(remoteNotes()).toHaveLength(1);
      expect(await list(compB)).toEqual(await list(compA));
      expect(await list(compA)).toEqual(expect.arrayContaining([a, b]));
      expect(await list(compA)).toHaveLength(2);
    });

    it('recovers after another device replaces a snapshot between listing and download', async () => {
      const base = await save(compA, 'original');
      await sync(compA);
      await sync(compB);
      const before = await drive.listPrincipiaFiles();
      const a = await save(compA, 'first device', base);
      const b = await save(compB, 'second device', base);
      await sync(compA);
      const listFiles = drive.listPrincipiaFiles.bind(drive);
      drive.listPrincipiaFiles = async () => before;
      expect(await sync(compB)).toMatchObject({ consistent: false, failures: [{ scope: 'notes' }] });
      expect(await list(compB)).toEqual([b]);
      drive.listPrincipiaFiles = listFiles;
      expect((await sync(compB)).consistent).toBe(true);
      await sync(compA);
      expect(await list(compA)).toEqual(expect.arrayContaining([a, b]));
      expect(await list(compB)).toEqual(await list(compA));
    });

    it('merges an edit saved locally while a remote download is in flight', async () => {
      const base = await save(compA, 'base');
      await sync(compA);
      await sync(compB);
      const remote = await save(compA, 'remote edit', base);
      await sync(compA);
      const snapshot = remoteNotes()[0];
      const download = drive.downloadBuffer.bind(drive);
      drive.downloadBuffer = async (fileId) => {
        if (fileId === snapshot.record.id) await save(compB, 'new local note');
        return download(fileId);
      };
      expect((await sync(compB)).consistent).toBe(true);
      await sync(compA);
      expect(await list(compB)).toContainEqual(remote);
      expect((await list(compB)).map((n) => decodeNote(n.note))).toContain('new local note');
      expect(await list(compA)).toEqual(await list(compB));
    });

    it('never uploads malformed notes or unknown fields from the paper directory', async () => {
      await save(compA, 'valid note');
      const file = path.join(compA.fsStore.getPaperDir(id), '.meta', 'notes.json');
      const original = JSON.parse(await fs.readFile(file, 'utf8'));
      for (const invalid of [
        { ...original, scratch: 'private' },
        { ...original, notes: [{ ...original.notes[0], note: '<img src="invalid">' }] },
      ]) {
        await fs.writeFile(file, JSON.stringify(invalid));
        const report = await sync(compA);
        expect(report).toMatchObject({ consistent: false, failures: [{ scope: 'notes' }] });
        expect(remoteNotes()).toHaveLength(0);
      }
    });

    it('keeps local edits and reports bad checksums or mismatched parents without overwriting Drive', async () => {
      const original = await save(compA, 'remote');
      await sync(compA);
      await sync(compB);
      const local = await save(compB, 'my edit', original);
      const snapshot = remoteNotes()[0];
      const validBytes = Buffer.from(snapshot.content);
      snapshot.content = Buffer.from('broken transfer');
      expect(await sync(compB)).toMatchObject({
        consistent: false, failures: [{ scope: 'notes', paperId: id, message: expect.stringMatching(/checksum/) }],
      });
      const changed = JSON.parse(validBytes.toString());
      changed.notes[0].parentItem = 'other';
      snapshot.content = Buffer.from(JSON.stringify(changed));
      snapshot.record.md5Checksum = computeBufferMd5(snapshot.content);
      expect(await sync(compB)).toMatchObject({
        consistent: false, failures: [{ scope: 'notes', message: expect.stringMatching(/different paper/) }],
      });
      expect(await list(compB)).toEqual([local]);
      expect(remoteNotes()).toEqual([snapshot]);
      snapshot.content = validBytes;
      snapshot.record.md5Checksum = computeBufferMd5(validBytes);
      expect((await sync(compB)).consistent).toBe(true);
      await sync(compA);
      expect(await list(compA)).toEqual([local]);
    });
  });

  it('retries 3 times on mid-transfer network failure and explicitly reports consistent: false with failure details', async () => {
    const paper = (
      await compA.app.inject({
        method: 'POST',
        url: '/api/papers/import-local',
        payload: {
          sourcePath: pdfPath1,
          title: 'Fault Tolerance Paper',
          authors: ['Leslie Lamport'],
          publishedDate: '1982-07-01',
        },
      })
    ).json();

    // Upload from A succeeds
    const syncA = (await compA.app.inject({ method: 'POST', url: '/api/sync/run' })).json();
    expect(syncA.consistent).toBe(true);

    // Inject persistent download failure on Drive for this paper
    drive.failDownloadsForPaperId = paper.id;
    drive.downloadAttempts = 0;

    const syncB = (await compB.app.inject({ method: 'POST', url: '/api/sync/run' })).json();
    expect(drive.downloadAttempts).toBe(3); // 3 retry attempts!
    expect(syncB.consistent).toBe(false);
    expect(syncB.failures).toHaveLength(1);
    expect(syncB.failures[0].paperId).toBe(paper.id);
    expect(syncB.failures[0].message).toContain('ECONNRESET');
  });
});
