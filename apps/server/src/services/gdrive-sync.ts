import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { google } from 'googleapis';
import {
  conflictingNoteKeys,
  isSafeBareFilename,
  PaperMetaSchema,
  SyncReportSchema,
  TaxonomySchema,
  type Folder,
  type PaperMeta,
  type SyncFailure,
  type SyncReport,
  type SyncStatus,
  type Taxonomy,
} from '@principia/shared';
import {
  atomicWriteJson,
  computeBufferMd5,
  computeFileMd5,
  type FsStore,
} from '../store/fs-store.js';
import { parseNoteFile, type NoteFile, type PaperNotes } from '../store/paper-notes.js';
import type { SqliteIndex } from '../store/sqlite-index.js';
import { HttpError } from './library-service.js';

// Mandatory compliance: ONLY non-sensitive least-privilege scope
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface DriveFileRecord {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  md5Checksum?: string | null;
  modifiedTime?: string | null;
  appProperties: Record<string, string>;
}

export interface DriveTransport {
  findRootFolder(): Promise<DriveFileRecord | null>;
  createFolder(
    name: string,
    parentId: string | null,
    appProperties: Record<string, string>,
  ): Promise<DriveFileRecord>;
  listPrincipiaFiles(): Promise<DriveFileRecord[]>;
  downloadBuffer(fileId: string): Promise<Buffer>;
  downloadToFile(fileId: string, destPath: string): Promise<void>;
  uploadJson(options: {
    existingFileId?: string;
    name: string;
    parentId: string;
    appProperties: Record<string, string>;
    content: Buffer;
  }): Promise<DriveFileRecord>;
  uploadFileFromPath(options: {
    existingFileId?: string;
    name: string;
    parentId: string;
    mimeType: string;
    appProperties: Record<string, string>;
    filePath: string;
  }): Promise<DriveFileRecord>;
  renameFile(fileId: string, newName: string): Promise<DriveFileRecord>;
  trashFile(fileId: string): Promise<void>;
  getAccountEmail?(): Promise<string | null>;
}

interface StoredGoogleOAuth {
  clientId: string;
  clientSecret: string;
  tokens?: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
    scope?: string;
    token_type?: string | null;
  } | null;
  accountEmail?: string | null;
}

interface StoredSyncState {
  rootFolderId?: string | null;
  lastSyncAt: string | null;
  lastReport: SyncReport | null;
}

interface PendingPkce {
  codeVerifier: string;
  expiresAt: number;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

class GoogleDriveTransport implements DriveTransport {
  private readonly drive;

  constructor(authClient: InstanceType<typeof google.auth.OAuth2>) {
    this.drive = google.drive({ version: 'v3', auth: authClient });
  }

  private toRecord(f: {
    id?: string | null;
    name?: string | null;
    mimeType?: string | null;
    parents?: string[] | null;
    md5Checksum?: string | null;
    modifiedTime?: string | null;
    appProperties?: Record<string, string> | null;
  }): DriveFileRecord {
    return {
      id: f.id ?? '',
      name: f.name ?? '',
      mimeType: f.mimeType ?? '',
      parents: f.parents ?? [],
      md5Checksum: f.md5Checksum ?? null,
      modifiedTime: f.modifiedTime ?? null,
      appProperties: f.appProperties ?? {},
    };
  }

  async findRootFolder(): Promise<DriveFileRecord | null> {
    const res = await this.drive.files.list({
      q: `mimeType = '${FOLDER_MIME}' and appProperties has { key='principiaApp' and value='principia' } and appProperties has { key='principiaRole' and value='root' } and trashed = false`,
      fields: 'files(id, name, mimeType, parents, modifiedTime, appProperties)',
      pageSize: 5,
    });
    const first = res.data.files?.[0];
    return first ? this.toRecord(first) : null;
  }

  async createFolder(
    name: string,
    parentId: string | null,
    appProperties: Record<string, string>,
  ): Promise<DriveFileRecord> {
    const res = await this.drive.files.create({
      requestBody: {
        name,
        mimeType: FOLDER_MIME,
        parents: parentId ? [parentId] : undefined,
        appProperties,
      },
      fields: 'id, name, mimeType, parents, modifiedTime, appProperties',
    });
    return this.toRecord(res.data);
  }

  async listPrincipiaFiles(): Promise<DriveFileRecord[]> {
    const out: DriveFileRecord[] = [];
    let pageToken: string | undefined;
    do {
      const res = await this.drive.files.list({
        q: `appProperties has { key='principiaApp' and value='principia' } and trashed = false`,
        fields:
          'nextPageToken, files(id, name, mimeType, parents, md5Checksum, modifiedTime, appProperties)',
        pageSize: 1000,
        pageToken,
      });
      for (const f of res.data.files ?? []) {
        out.push(this.toRecord(f));
      }
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
    return out;
  }

  async downloadBuffer(fileId: string): Promise<Buffer> {
    const res = await this.drive.files.get(
      { fileId, alt: 'media' },
      { responseType: 'arraybuffer' },
    );
    return Buffer.from(res.data as ArrayBuffer);
  }

  async downloadToFile(fileId: string, destPath: string): Promise<void> {
    const res = await this.drive.files.get(
      { fileId, alt: 'media' },
      { responseType: 'stream' },
    );
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await pipeline(res.data as Readable, fsSync.createWriteStream(destPath));
  }

  async uploadJson(options: {
    existingFileId?: string;
    name: string;
    parentId: string;
    appProperties: Record<string, string>;
    content: Buffer;
  }): Promise<DriveFileRecord> {
    const media = {
      mimeType: 'application/json',
      body: Readable.from(options.content),
    };
    const fields = 'id, name, mimeType, parents, md5Checksum, modifiedTime, appProperties';

    if (options.existingFileId) {
      const res = await this.drive.files.update({
        fileId: options.existingFileId,
        requestBody: {
          name: options.name,
          appProperties: options.appProperties,
        },
        media,
        fields,
      });
      return this.toRecord(res.data);
    }

    const res = await this.drive.files.create({
      requestBody: {
        name: options.name,
        parents: [options.parentId],
        appProperties: options.appProperties,
      },
      media,
      fields,
    });
    return this.toRecord(res.data);
  }

  async uploadFileFromPath(options: {
    existingFileId?: string;
    name: string;
    parentId: string;
    mimeType: string;
    appProperties: Record<string, string>;
    filePath: string;
  }): Promise<DriveFileRecord> {
    const media = {
      mimeType: options.mimeType,
      body: fsSync.createReadStream(options.filePath),
    };
    const fields = 'id, name, mimeType, parents, md5Checksum, modifiedTime, appProperties';

    if (options.existingFileId) {
      const res = await this.drive.files.update({
        fileId: options.existingFileId,
        requestBody: {
          name: options.name,
          appProperties: options.appProperties,
        },
        media,
        fields,
      });
      return this.toRecord(res.data);
    }

    const res = await this.drive.files.create({
      requestBody: {
        name: options.name,
        parents: [options.parentId],
        appProperties: options.appProperties,
      },
      media,
      fields,
    });
    return this.toRecord(res.data);
  }

  async renameFile(fileId: string, newName: string): Promise<DriveFileRecord> {
    const res = await this.drive.files.update({
      fileId,
      requestBody: { name: newName },
      fields: 'id, name, mimeType, parents, md5Checksum, modifiedTime, appProperties',
    });
    return this.toRecord(res.data);
  }

  async trashFile(fileId: string): Promise<void> {
    await this.drive.files.update({
      fileId,
      requestBody: { trashed: true },
    });
  }

  async getAccountEmail(): Promise<string | null> {
    try {
      const res = await this.drive.about.get({ fields: 'user(emailAddress)' });
      return res.data.user?.emailAddress ?? null;
    } catch {
      return null;
    }
  }
}

export function mergeTaxonomies(local: Taxonomy, remote: Taxonomy): Taxonomy {
  const byId = new Map<string, Folder>();
  for (const f of local.folders) {
    byId.set(f.id, f);
  }
  for (const rf of remote.folders) {
    const existing = byId.get(rf.id);
    if (!existing || rf.updatedAt > existing.updatedAt) {
      byId.set(rf.id, rf);
    }
  }
  const folders = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
  return { schemaVersion: 1, folders };
}

function serializeCanonicalJson(obj: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class GDriveSyncService {
  private syncing = false;
  private readonly pendingPkce = new Map<string, PendingPkce>();

  constructor(
    private readonly fsStore: FsStore,
    private readonly index: SqliteIndex,
    private readonly notes: PaperNotes,
    private readonly options?: {
      transportFactory?: () => Promise<DriveTransport>;
      retryBaseDelayMs?: number;
    },
  ) {}

  getRedirectUri(): string {
    return `http://127.0.0.1:${this.fsStore.config.port}/api/sync/auth/callback`;
  }

  private async readOAuthFile(): Promise<StoredGoogleOAuth | null> {
    try {
      const raw = await fs.readFile(this.fsStore.config.googleOAuthPath, 'utf8');
      return JSON.parse(raw) as StoredGoogleOAuth;
    } catch {
      return null;
    }
  }

  private async writeOAuthFile(data: StoredGoogleOAuth): Promise<void> {
    await atomicWriteJson(this.fsStore.config.googleOAuthPath, data, 0o600);
  }

  private async readSyncState(): Promise<StoredSyncState> {
    try {
      const raw = await fs.readFile(this.fsStore.config.syncStatePath, 'utf8');
      const parsed = JSON.parse(raw) as StoredSyncState;
      return {
        rootFolderId: parsed.rootFolderId ?? null,
        lastSyncAt: parsed.lastSyncAt ?? null,
        lastReport: parsed.lastReport ? SyncReportSchema.parse(parsed.lastReport) : null,
      };
    } catch {
      return { rootFolderId: null, lastSyncAt: null, lastReport: null };
    }
  }

  private async writeSyncState(state: StoredSyncState): Promise<void> {
    await atomicWriteJson(this.fsStore.config.syncStatePath, state);
  }

  async getStatus(): Promise<SyncStatus> {
    const [oauth, state] = await Promise.all([this.readOAuthFile(), this.readSyncState()]);
    const configured = Boolean(oauth?.clientId && oauth?.clientSecret);
    const connected = Boolean(
      this.options?.transportFactory ||
        (configured && (oauth?.tokens?.refresh_token || oauth?.tokens?.access_token)),
    );
    return {
      configured,
      connected,
      clientId: oauth?.clientId ?? null,
      hasClientSecret: Boolean(oauth?.clientSecret),
      redirectUri: this.getRedirectUri(),
      scope: GOOGLE_DRIVE_SCOPE,
      accountEmail: oauth?.accountEmail ?? null,
      syncing: this.syncing,
      lastSyncAt: state.lastSyncAt,
      lastReport: state.lastReport,
    };
  }

  async saveCredentials(clientId: string, clientSecret: string): Promise<SyncStatus> {
    const cleanId = clientId.trim();
    const cleanSecret = clientSecret.trim();
    if (!cleanId || !cleanSecret) {
      throw new HttpError(400, 'Both Google OAuth Client ID and Client Secret are required.');
    }
    const existing = await this.readOAuthFile();
    const next: StoredGoogleOAuth = {
      clientId: cleanId,
      clientSecret: cleanSecret,
      tokens: existing?.clientId === cleanId ? existing.tokens : null,
      accountEmail: existing?.clientId === cleanId ? existing.accountEmail : null,
    };
    await this.writeOAuthFile(next);
    return this.getStatus();
  }

  async startAuth(): Promise<{ authUrl: string }> {
    const oauth = await this.readOAuthFile();
    if (!oauth?.clientId || !oauth?.clientSecret) {
      throw new HttpError(
        400,
        'Save your Google OAuth Client ID and Client Secret in Settings first.',
      );
    }

    const state = crypto.randomBytes(24).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    // Prune expired PKCE states
    const now = Date.now();
    for (const [k, v] of this.pendingPkce.entries()) {
      if (v.expiresAt < now) this.pendingPkce.delete(k);
    }
    this.pendingPkce.set(state, { codeVerifier, expiresAt: now + 10 * 60 * 1000 });

    const oauth2Client = new google.auth.OAuth2(
      oauth.clientId,
      oauth.clientSecret,
      this.getRedirectUri(),
    );

    const authUrl = oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: [GOOGLE_DRIVE_SCOPE],
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256' as never,
    });

    return { authUrl };
  }

  async handleAuthCallback(code: string, state: string): Promise<void> {
    const entry = this.pendingPkce.get(state);
    this.pendingPkce.delete(state);
    if (!entry || entry.expiresAt < Date.now()) {
      throw new HttpError(400, 'Invalid or expired OAuth state parameter.');
    }

    const oauth = await this.readOAuthFile();
    if (!oauth?.clientId || !oauth?.clientSecret) {
      throw new HttpError(400, 'Google OAuth credentials are not configured.');
    }

    const oauth2Client = new google.auth.OAuth2(
      oauth.clientId,
      oauth.clientSecret,
      this.getRedirectUri(),
    );

    const { tokens } = await oauth2Client.getToken({
      code,
      codeVerifier: entry.codeVerifier,
    });

    oauth2Client.setCredentials(tokens);
    const transport = new GoogleDriveTransport(oauth2Client);
    const accountEmail = (await transport.getAccountEmail?.()) ?? null;

    await this.writeOAuthFile({
      clientId: oauth.clientId,
      clientSecret: oauth.clientSecret,
      tokens: {
        access_token: tokens.access_token ?? null,
        refresh_token: tokens.refresh_token ?? oauth.tokens?.refresh_token ?? null,
        expiry_date: tokens.expiry_date ?? null,
        scope: tokens.scope ?? GOOGLE_DRIVE_SCOPE,
        token_type: tokens.token_type ?? null,
      },
      accountEmail,
    });
  }

  async disconnect(): Promise<SyncStatus> {
    const oauth = await this.readOAuthFile();
    if (oauth) {
      await this.writeOAuthFile({
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret,
        tokens: null,
        accountEmail: null,
      });
    }
    return this.getStatus();
  }

  private async createTransport(): Promise<DriveTransport> {
    if (this.options?.transportFactory) {
      return this.options.transportFactory();
    }
    const oauth = await this.readOAuthFile();
    if (!oauth?.clientId || !oauth?.clientSecret || !oauth.tokens) {
      throw new HttpError(
        400,
        'Google Drive is not connected. Connect your account in Settings first.',
        'DRIVE_NOT_CONNECTED',
      );
    }

    const oauth2Client = new google.auth.OAuth2(
      oauth.clientId,
      oauth.clientSecret,
      this.getRedirectUri(),
    );
    oauth2Client.setCredentials(oauth.tokens);

    // Persist refreshed access tokens automatically (mode 0600)
    oauth2Client.on('tokens', (newTokens) => {
      void this.writeOAuthFile({
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret,
        tokens: {
          access_token: newTokens.access_token ?? oauth.tokens?.access_token ?? null,
          refresh_token: newTokens.refresh_token ?? oauth.tokens?.refresh_token ?? null,
          expiry_date: newTokens.expiry_date ?? oauth.tokens?.expiry_date ?? null,
          scope: newTokens.scope ?? oauth.tokens?.scope ?? GOOGLE_DRIVE_SCOPE,
          token_type: newTokens.token_type ?? oauth.tokens?.token_type ?? null,
        },
        accountEmail: oauth.accountEmail ?? null,
      }).catch(() => {});
    });

    return new GoogleDriveTransport(oauth2Client);
  }

  private async withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
    const baseDelay = this.options?.retryBaseDelayMs ?? 300;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        if (attempt < maxAttempts) {
          await delay(baseDelay * Math.pow(2, attempt - 1));
        }
      }
    }
    throw lastErr;
  }

  private async downloadNoteSnapshots(
    transport: DriveTransport,
    paperId: string,
    snapshots: DriveFileRecord[],
    skipChecksum?: string,
  ) {
    const incoming: NoteFile[] = [];
    for (const record of snapshots) {
      if (skipChecksum && record.md5Checksum === skipChecksum) continue;
      const buffer = await this.withRetry(async () => {
        const bytes = await transport.downloadBuffer(record.id);
        if (computeBufferMd5(bytes) !== record.md5Checksum) {
          throw new Error('Notes checksum mismatch on download.');
        }
        return bytes;
      });
      incoming.push(parseNoteFile(paperId, buffer.toString('utf8')));
    }
    return incoming;
  }

  private async syncNotes(
    transport: DriveTransport,
    paperId: string,
    snapshots: DriveFileRecord[],
    ensureDirs: (id: string) => Promise<{ metaDirId: string }>,
  ): Promise<{ changed: boolean; conflicts: number }> {
    const local = await this.notes.read(paperId);
    if (!snapshots.length && !local.notes.length && !local.retired.length) {
      return { changed: false, conflicts: 0 };
    }
    const localMd5 = computeBufferMd5(serializeCanonicalJson(local));
    const incoming = await this.downloadNoteSnapshots(transport, paperId, snapshots, localMd5);

    // Re-read under the local write lock in case the user edited during download.
    const merged = await this.notes.merge(paperId, incoming);
    const content = serializeCanonicalJson(merged);
    const md5 = computeBufferMd5(content);
    // If retries produced identical copies, every device must keep the same one.
    const copies = snapshots.filter((record) => record.md5Checksum === md5);
    let keeper = copies.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)[0];
    const changed = localMd5 !== md5 || !keeper || snapshots.length > 1;
    if (!keeper) {
      const { metaDirId } = await ensureDirs(paperId);
      // Publish before retiring *only* the snapshots we read. Overwriting a
      // shared Drive file would lose edits if two devices sync simultaneously.
      // Concurrent publications are merged on the next sync.
      keeper = await this.withRetry(() => transport.uploadJson({
        name: 'notes.json',
        parentId: metaDirId,
        appProperties: { principiaApp: 'principia', principiaRole: 'paper-notes', paperId },
        content,
      }));
      if (keeper.md5Checksum !== md5) throw new Error('Notes checksum mismatch on upload.');
    }
    for (const record of snapshots) {
      if (record.id !== keeper.id) await this.withRetry(() => transport.trashFile(record.id));
    }
    return { changed, conflicts: conflictingNoteKeys(merged.notes).size };
  }

  async runSync(): Promise<SyncReport> {
    if (this.syncing) {
      throw new HttpError(409, 'A sync is already in progress.', 'SYNC_IN_PROGRESS');
    }

    this.syncing = true;
    const startedAt = new Date().toISOString();
    const failures: SyncFailure[] = [];
    let uploadedPapers = 0;
    let downloadedPapers = 0;
    let updatedMetadata = 0;
    let deletedPapers = 0;
    let taxonomyMerged = false;
    let syncedNotePapers = 0;
    const noteConflicts: SyncReport['noteConflicts'] = [];

    try {
      const transport = await this.createTransport();

      // 1. Scan strictly allowlisted local files:
      //    - .meta/taxonomy.json
      //    - papers/<id>/.meta/meta.json and validated .meta/notes.json
      //    - papers/<id>/<meta.pdfFilename> (for active papers)
      const localTaxonomy = await this.fsStore.readTaxonomy();
      const localMetas = await this.fsStore.listAllPaperMetas();
      const localById = new Map<string, PaperMeta>();
      for (const m of localMetas) {
        localById.set(m.id, m);
      }

      // 2. Locate or create PrincipiaLibrary root folder and fetch remote manifest
      let rootFolder = await this.withRetry(() => transport.findRootFolder());
      if (!rootFolder) {
        rootFolder = await this.withRetry(() =>
          transport.createFolder('PrincipiaLibrary', null, {
            principiaApp: 'principia',
            principiaRole: 'root',
          }),
        );
      }

      const remoteFiles = await this.withRetry(() => transport.listPrincipiaFiles());

      let rootMetaFolder = remoteFiles.find(
        (f) => f.mimeType === FOLDER_MIME && f.appProperties.principiaRole === 'root-meta-dir',
      );
      if (!rootMetaFolder) {
        rootMetaFolder = await this.withRetry(() =>
          transport.createFolder('.meta', rootFolder!.id, {
            principiaApp: 'principia',
            principiaRole: 'root-meta-dir',
          }),
        );
      }

      let remotePapersRoot = remoteFiles.find(
        (f) => f.mimeType === FOLDER_MIME && f.appProperties.principiaRole === 'papers-dir',
      );
      if (!remotePapersRoot) {
        remotePapersRoot = await this.withRetry(() =>
          transport.createFolder('papers', rootFolder!.id, {
            principiaApp: 'principia',
            principiaRole: 'papers-dir',
          }),
        );
      }

      // Index remote items by role and paperId
      let remoteTaxonomyFile = remoteFiles.find(
        (f) => f.appProperties.principiaRole === 'taxonomy',
      );
      const remotePaperDirById = new Map<string, DriveFileRecord>();
      const remotePaperMetaDirById = new Map<string, DriveFileRecord>();
      const remotePaperMetaById = new Map<string, DriveFileRecord>();
      const remotePaperPdfById = new Map<string, DriveFileRecord>();
      const remoteNotes = new Map<string, DriveFileRecord[]>();

      for (const f of remoteFiles) {
        const role = f.appProperties.principiaRole;
        const pid = f.appProperties.paperId;
        if (!pid) continue;
        if (role === 'paper-dir' && f.mimeType === FOLDER_MIME) {
          remotePaperDirById.set(pid, f);
        } else if (role === 'paper-meta-dir' && f.mimeType === FOLDER_MIME) {
          remotePaperMetaDirById.set(pid, f);
        } else if (role === 'paper-meta') {
          remotePaperMetaById.set(pid, f);
        } else if (role === 'paper-notes') {
          const snapshots = remoteNotes.get(pid) ?? [];
          snapshots.push(f);
          remoteNotes.set(pid, snapshots);
        } else if (role === 'paper-pdf') {
          remotePaperPdfById.set(pid, f);
        }
      }

      const ensureRemotePaperDirs = async (
        paperId: string,
      ): Promise<{ paperDirId: string; metaDirId: string }> => {
        let paperDir = remotePaperDirById.get(paperId);
        if (!paperDir) {
          paperDir = await this.withRetry(() =>
            transport.createFolder(paperId, remotePapersRoot!.id, {
              principiaApp: 'principia',
              principiaRole: 'paper-dir',
              paperId,
            }),
          );
          remotePaperDirById.set(paperId, paperDir);
        }

        let metaDir = remotePaperMetaDirById.get(paperId);
        if (!metaDir) {
          metaDir = await this.withRetry(() =>
            transport.createFolder('.meta', paperDir!.id, {
              principiaApp: 'principia',
              principiaRole: 'paper-meta-dir',
              paperId,
            }),
          );
          remotePaperMetaDirById.set(paperId, metaDir);
        }

        return { paperDirId: paperDir.id, metaDirId: metaDir.id };
      };

      // Step 1: Reconcile taxonomy.json
      try {
        const localTaxBuf = serializeCanonicalJson(localTaxonomy);
        const localTaxMd5 = computeBufferMd5(localTaxBuf);

        if (!remoteTaxonomyFile) {
          remoteTaxonomyFile = await this.withRetry(() =>
            transport.uploadJson({
              name: 'taxonomy.json',
              parentId: rootMetaFolder!.id,
              appProperties: {
                principiaApp: 'principia',
                principiaRole: 'taxonomy',
              },
              content: localTaxBuf,
            }),
          );
          taxonomyMerged = true;
        } else if (remoteTaxonomyFile.md5Checksum !== localTaxMd5) {
          const remoteTaxBuf = await this.withRetry(() =>
            transport.downloadBuffer(remoteTaxonomyFile!.id),
          );
          const remoteTax = TaxonomySchema.parse(JSON.parse(remoteTaxBuf.toString('utf8')));
          const merged = mergeTaxonomies(localTaxonomy, remoteTax);
          const mergedBuf = serializeCanonicalJson(merged);
          const mergedMd5 = computeBufferMd5(mergedBuf);

          if (mergedMd5 !== localTaxMd5) {
            await this.fsStore.writeTaxonomy(merged);
          }
          if (mergedMd5 !== remoteTaxonomyFile.md5Checksum) {
            remoteTaxonomyFile = await this.withRetry(() =>
              transport.uploadJson({
                existingFileId: remoteTaxonomyFile!.id,
                name: 'taxonomy.json',
                parentId: rootMetaFolder!.id,
                appProperties: {
                  principiaApp: 'principia',
                  principiaRole: 'taxonomy',
                },
                content: mergedBuf,
              }),
            );
          }
          taxonomyMerged = true;
        }
      } catch (err) {
        failures.push({
          scope: 'taxonomy',
          message: (err as Error).message,
        });
      }

      // Helper to download a remote PDF atomically with strict MD5 verification
      const downloadVerifiedPdf = async (
        remotePdf: DriveFileRecord,
        paperId: string,
        targetFilename: string,
      ): Promise<void> => {
        if (!isSafeBareFilename(targetFilename)) {
          throw new Error(`Unsafe remote pdfFilename: "${targetFilename}"`);
        }
        const paperDir = this.fsStore.getPaperDir(paperId);
        await fs.mkdir(paperDir, { recursive: true });
        const tmpPath = path.join(
          paperDir,
          `.sync.${crypto.randomBytes(6).toString('hex')}.tmp`,
        );
        const destPath = path.join(paperDir, targetFilename);
        try {
          await this.withRetry(async () => {
            await transport.downloadToFile(remotePdf.id, tmpPath);
            if (remotePdf.md5Checksum) {
              const actualMd5 = await computeFileMd5(tmpPath);
              if (actualMd5 !== remotePdf.md5Checksum) {
                throw new Error(
                  `MD5 checksum mismatch after download (expected ${remotePdf.md5Checksum}, got ${actualMd5})`,
                );
              }
            }
          });
          await fs.rename(tmpPath, destPath);
        } catch (err) {
          await fs.rm(tmpPath, { force: true }).catch(() => {});
          throw err;
        }
      };

      // Helper to upload a local PDF with strict MD5 verification
      const uploadVerifiedPdf = async (
        meta: PaperMeta,
        paperDirId: string,
        existingRemotePdfId?: string,
      ): Promise<DriveFileRecord> => {
        const localPdfPath = this.fsStore.getPaperPdfPath(meta);
        const localMd5 = await computeFileMd5(localPdfPath);
        const uploaded = await this.withRetry(async () => {
          const rec = await transport.uploadFileFromPath({
            existingFileId: existingRemotePdfId,
            name: meta.pdfFilename,
            parentId: paperDirId,
            mimeType: 'application/pdf',
            appProperties: {
              principiaApp: 'principia',
              principiaRole: 'paper-pdf',
              paperId: meta.id,
            },
            filePath: localPdfPath,
          });
          if (rec.md5Checksum && rec.md5Checksum !== localMd5) {
            throw new Error(
              `MD5 checksum mismatch after upload (local ${localMd5}, remote ${rec.md5Checksum})`,
            );
          }
          return rec;
        });
        remotePaperPdfById.set(meta.id, uploaded);
        return uploaded;
      };

      // Step 2: Reconcile Papers (union of local and remote paperIds)
      const allPaperIds = new Set<string>([
        ...localById.keys(),
        ...remotePaperMetaById.keys(),
      ]);

      // Track expected active count on remote for consistency reporting
      const active = new Set<string>();
      const failed = new Set<string>();

      for (const paperId of allPaperIds) {
        const localMeta = localById.get(paperId) ?? null;
        const remoteMetaRec = remotePaperMetaById.get(paperId) ?? null;
        const remotePdfRec = remotePaperPdfById.get(paperId) ?? null;

        try {
          // CASE 1: Local only
          if (localMeta && !remoteMetaRec) {
            const { paperDirId, metaDirId } = await ensureRemotePaperDirs(paperId);

            if (localMeta.deletedAt === null) {
              await uploadVerifiedPdf(localMeta, paperDirId, remotePdfRec?.id);
              const metaBuf = serializeCanonicalJson(localMeta);
              await this.withRetry(() =>
                transport.uploadJson({
                  name: 'meta.json',
                  parentId: metaDirId,
                  appProperties: {
                    principiaApp: 'principia',
                    principiaRole: 'paper-meta',
                    paperId,
                  },
                  content: metaBuf,
                }),
              );
              uploadedPapers += 1;
              active.add(paperId);
            } else {
              // Upload tombstone meta only
              const metaBuf = serializeCanonicalJson(localMeta);
              await this.withRetry(() =>
                transport.uploadJson({
                  name: 'meta.json',
                  parentId: metaDirId,
                  appProperties: {
                    principiaApp: 'principia',
                    principiaRole: 'paper-meta',
                    paperId,
                  },
                  content: metaBuf,
                }),
              );
              deletedPapers += 1;
            }
            continue;
          }

          // CASE 2: Remote only
          if (!localMeta && remoteMetaRec) {
            const remoteBuf = await this.withRetry(() =>
              transport.downloadBuffer(remoteMetaRec.id),
            );
            const remoteMeta = PaperMetaSchema.parse(JSON.parse(remoteBuf.toString('utf8')));

            if (remoteMeta.deletedAt === null) {
              if (!remotePdfRec) {
                throw new Error(
                  `Remote paper "${remoteMeta.title}" is missing its PDF file on Google Drive.`,
                );
              }
              await downloadVerifiedPdf(remotePdfRec, paperId, remoteMeta.pdfFilename);
              await this.fsStore.writePaperMeta(remoteMeta);
              downloadedPapers += 1;
              active.add(paperId);
            } else {
              // Store tombstone locally, no PDF
              await this.fsStore.writePaperMeta(remoteMeta);
              deletedPapers += 1;
            }
            continue;
          }

          // CASE 3: Exists on both sides
          if (localMeta && remoteMetaRec) {
            const localMetaBuf = serializeCanonicalJson(localMeta);
            const localMetaMd5 = computeBufferMd5(localMetaBuf);

            let winner: PaperMeta = localMeta;
            let remoteMeta: PaperMeta = localMeta;
            let metaDiffers = remoteMetaRec.md5Checksum !== localMetaMd5;

            if (metaDiffers) {
              const remoteBuf = await this.withRetry(() =>
                transport.downloadBuffer(remoteMetaRec.id),
              );
              remoteMeta = PaperMetaSchema.parse(JSON.parse(remoteBuf.toString('utf8')));
              winner = remoteMeta.updatedAt > localMeta.updatedAt ? remoteMeta : localMeta;
            }

            if (winner.deletedAt !== null) {
              // Tombstone wins
              const winnerBuf = serializeCanonicalJson(winner);
              const hadActiveSide =
                localMeta.deletedAt === null ||
                remoteMeta.deletedAt === null ||
                Boolean(remotePdfRec);

              if (localMeta.deletedAt === null || localMeta.updatedAt !== winner.updatedAt) {
                await this.fsStore.writePaperMeta(winner);
              }
              // Remove local PDF if present
              const localPdfPath = this.fsStore.getPaperPdfPath(localMeta);
              await fs.rm(localPdfPath, { force: true }).catch(() => {});

              if (
                !remoteMetaRec.md5Checksum ||
                remoteMetaRec.md5Checksum !== computeBufferMd5(winnerBuf)
              ) {
                const { metaDirId } = await ensureRemotePaperDirs(paperId);
                await this.withRetry(() =>
                  transport.uploadJson({
                    existingFileId: remoteMetaRec.id,
                    name: 'meta.json',
                    parentId: metaDirId,
                    appProperties: {
                      principiaApp: 'principia',
                      principiaRole: 'paper-meta',
                      paperId,
                    },
                    content: winnerBuf,
                  }),
                );
              }

              if (remotePdfRec) {
                await this.withRetry(() => transport.trashFile(remotePdfRec.id));
                remotePaperPdfById.delete(paperId);
              }

              if (hadActiveSide) {
                deletedPapers += 1;
              }
              continue;
            }

            // Winner is active
            const winnerBuf = serializeCanonicalJson(winner);
            const winnerMd5 = computeBufferMd5(winnerBuf);
            const remoteWon = winner === remoteMeta && metaDiffers;

            if (remoteWon) {
              // If title changed on remote, rename local PDF first if present at old filename
              if (localMeta.pdfFilename !== winner.pdfFilename) {
                const oldLocalPdf = this.fsStore.getPaperPdfPath(localMeta);
                const newLocalPdf = this.fsStore.getPaperPdfPath(winner);
                try {
                  await fs.access(oldLocalPdf);
                  await fs.rename(oldLocalPdf, newLocalPdf);
                } catch {
                  // will be re-downloaded below if missing
                }
              }
              await this.fsStore.writePaperMeta(winner);
              updatedMetadata += 1;
            } else if (metaDiffers && remoteMetaRec.md5Checksum !== winnerMd5) {
              const { metaDirId } = await ensureRemotePaperDirs(paperId);
              await this.withRetry(() =>
                transport.uploadJson({
                  existingFileId: remoteMetaRec.id,
                  name: 'meta.json',
                  parentId: metaDirId,
                  appProperties: {
                    principiaApp: 'principia',
                    principiaRole: 'paper-meta',
                    paperId,
                  },
                  content: winnerBuf,
                }),
              );
              updatedMetadata += 1;
            }

            // Ensure PDF consistency on both sides
            const winnerPdfPath = this.fsStore.getPaperPdfPath(winner);
            let localPdfMd5: string | null = null;
            try {
              localPdfMd5 = await computeFileMd5(winnerPdfPath);
            } catch {
              localPdfMd5 = null;
            }

            if (localPdfMd5 && !remotePdfRec) {
              const { paperDirId } = await ensureRemotePaperDirs(paperId);
              await uploadVerifiedPdf(winner, paperDirId);
              uploadedPapers += 1;
            } else if (!localPdfMd5 && remotePdfRec) {
              await downloadVerifiedPdf(remotePdfRec, paperId, winner.pdfFilename);
              downloadedPapers += 1;
            } else if (localPdfMd5 && remotePdfRec) {
              // Handle filename rename on remote cleanly (no orphan duplicates!)
              if (remotePdfRec.name !== winner.pdfFilename) {
                await this.withRetry(() =>
                  transport.renameFile(remotePdfRec.id, winner.pdfFilename),
                );
              }
              if (remotePdfRec.md5Checksum && remotePdfRec.md5Checksum !== localPdfMd5) {
                if (remoteWon) {
                  await downloadVerifiedPdf(remotePdfRec, paperId, winner.pdfFilename);
                  downloadedPapers += 1;
                } else {
                  const { paperDirId } = await ensureRemotePaperDirs(paperId);
                  await uploadVerifiedPdf(winner, paperDirId, remotePdfRec.id);
                  uploadedPapers += 1;
                }
              }
            } else {
              throw new Error(`PDF "${winner.pdfFilename}" is missing on both local disk and Google Drive.`);
            }

            active.add(paperId);
          }
        } catch (err) {
          failed.add(paperId);
          failures.push({
            scope: 'paper',
            paperId,
            title: localMeta?.title,
            message: (err as Error).message,
          });
        }
      }

      // Step 3: Notes have their own merge rules, independent of paper timestamps.
      const remoteActiveCount = active.size;
      for (const paperId of allPaperIds) {
        if (failed.has(paperId)) continue;
        const snapshots = remoteNotes.get(paperId) ?? [];
        try {
          if (!active.has(paperId)) {
            const incoming = await this.downloadNoteSnapshots(transport, paperId, snapshots);
            const recovered = await this.notes.reconcileDeletedPaper(paperId, incoming);
            if (recovered.count) noteConflicts.push({ paperId, ...recovered, recovered: true });
            for (const record of snapshots) {
              await this.withRetry(() => transport.trashFile(record.id));
            }
            continue;
          }
          const result = await this.syncNotes(transport, paperId, snapshots, ensureRemotePaperDirs);
          if (result.changed) syncedNotePapers++;
          if (result.conflicts) {
            const title = (await this.fsStore.readPaperMeta(paperId))?.title ?? paperId;
            noteConflicts.push({ paperId, title, count: result.conflicts });
          }
        } catch (err) {
          failures.push({
            scope: 'notes',
            paperId,
            title: localById.get(paperId)?.title,
            message: (err as Error).message,
          });
        }
      }

      // Step 4: Rebuild SQLite cache and construct deterministic SyncReport
      const rebuilt = await this.index.rebuildFromDisk(this.fsStore);
      const localActiveCount = rebuilt.papers;
      const finishedAt = new Date().toISOString();

      const report: SyncReport = {
        startedAt,
        finishedAt,
        uploadedPapers,
        downloadedPapers,
        updatedMetadata,
        deletedPapers,
        taxonomyMerged,
        syncedNotePapers,
        noteConflicts,
        failures,
        localActiveCount,
        remoteActiveCount,
        consistent: failures.length === 0 && localActiveCount === remoteActiveCount &&
          !noteConflicts.some((conflict) => conflict.recovered),
      };

      await this.writeSyncState({
        rootFolderId: rootFolder.id,
        lastSyncAt: finishedAt,
        lastReport: report,
      });

      return report;
    } finally {
      this.syncing = false;
    }
  }
}

export { escapeDriveQueryValue };
