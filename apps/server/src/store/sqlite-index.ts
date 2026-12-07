import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { Folder, PaperMeta, ReadStatus, TagCount, Taxonomy } from '@principia/shared';
import type { FsStore } from './fs-store.js';

export interface PaperQueryOptions {
  folderId?: string;
  includeSubfolders?: boolean;
  tag?: string;
  readStatus?: ReadStatus;
  q?: string;
  sort?: 'publishedDate' | 'createdAt' | 'title';
  order?: 'asc' | 'desc';
}

export interface FolderWithCount extends Folder {
  directCount: number;
  totalCount: number;
}

interface PaperRow {
  id: string;
  title: string;
  authors_json: string;
  published_date: string;
  source: 'arxiv' | 'local';
  arxiv_id: string | null;
  source_url: string | null;
  pdf_filename: string;
  read_status: ReadStatus;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function buildSafeFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((tok) => tok.replace(/["'()*^:]/g, '').trim())
    .filter((tok) => tok.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((tok) => `"${tok}"*`).join(' AND ');
}

export class SqliteIndex {
  private db: DatabaseSync;

  constructor(private readonly dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = OFF;

      CREATE TABLE IF NOT EXISTS papers (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        authors_json TEXT NOT NULL,
        published_date TEXT NOT NULL,
        source TEXT NOT NULL,
        arxiv_id TEXT,
        source_url TEXT,
        pdf_filename TEXT NOT NULL,
        read_status TEXT NOT NULL DEFAULT 'not_reading',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_papers_active_date ON papers(deleted_at, published_date);
      CREATE INDEX IF NOT EXISTS idx_papers_arxiv_id ON papers(arxiv_id);

      CREATE TABLE IF NOT EXISTS paper_folders (
        paper_id TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        PRIMARY KEY (paper_id, folder_id)
      );
      CREATE INDEX IF NOT EXISTS idx_paper_folders_folder ON paper_folders(folder_id);

      CREATE TABLE IF NOT EXISTS paper_tags (
        paper_id TEXT NOT NULL,
        tag TEXT NOT NULL,
        tag_lower TEXT NOT NULL,
        PRIMARY KEY (paper_id, tag_lower)
      );
      CREATE INDEX IF NOT EXISTS idx_paper_tags_lower ON paper_tags(tag_lower);

      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        parent_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
        paper_id UNINDEXED,
        title,
        authors,
        tags,
        arxiv_id
      );
    `);

    // Migrate existing local SQLite caches created before read_status existed
    const cols = this.db.prepare('PRAGMA table_info(papers)').all() as unknown as Array<{
      name: string;
    }>;
    if (!cols.some((c) => c.name === 'read_status')) {
      this.db.exec(
        `ALTER TABLE papers ADD COLUMN read_status TEXT NOT NULL DEFAULT 'not_reading'`,
      );
    }
    this.db.exec(
      `CREATE INDEX IF NOT EXISTS idx_papers_read_status ON papers(deleted_at, read_status)`,
    );
  }

  close(): void {
    this.db.close();
  }

  async rebuildFromDisk(fsStore: FsStore): Promise<{ papers: number; folders: number }> {
    const [taxonomy, metas] = await Promise.all([
      fsStore.readTaxonomy(),
      fsStore.listAllPaperMetas(),
    ]);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
        DELETE FROM papers;
        DELETE FROM paper_folders;
        DELETE FROM paper_tags;
        DELETE FROM folders;
        DELETE FROM papers_fts;
      `);

      this.syncFoldersInTx(taxonomy);
      for (const meta of metas) {
        this.upsertPaperInTx(meta);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const activePapers = metas.filter((m) => m.deletedAt === null).length;
    const activeFolders = taxonomy.folders.filter((f) => f.deletedAt === null).length;
    return { papers: activePapers, folders: activeFolders };
  }

  syncFolders(taxonomy: Taxonomy): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM folders;');
      this.syncFoldersInTx(taxonomy);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private syncFoldersInTx(taxonomy: Taxonomy): void {
    const insert = this.db.prepare(`
      INSERT INTO folders (id, name, parent_id, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const f of taxonomy.folders) {
      insert.run(f.id, f.name, f.parentId, f.createdAt, f.updatedAt, f.deletedAt);
    }
  }

  upsertPaper(meta: PaperMeta): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.upsertPaperInTx(meta);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private upsertPaperInTx(meta: PaperMeta): void {
    this.db
      .prepare(
        `
        INSERT INTO papers (
          id, title, authors_json, published_date, source, arxiv_id, source_url,
          pdf_filename, read_status, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          authors_json = excluded.authors_json,
          published_date = excluded.published_date,
          source = excluded.source,
          arxiv_id = excluded.arxiv_id,
          source_url = excluded.source_url,
          pdf_filename = excluded.pdf_filename,
          read_status = excluded.read_status,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at
      `,
      )
      .run(
        meta.id,
        meta.title,
        JSON.stringify(meta.authors),
        meta.publishedDate,
        meta.source,
        meta.arxivId,
        meta.sourceUrl,
        meta.pdfFilename,
        meta.readStatus ?? 'not_reading',
        meta.createdAt,
        meta.updatedAt,
        meta.deletedAt,
      );

    this.db.prepare('DELETE FROM paper_folders WHERE paper_id = ?').run(meta.id);
    this.db.prepare('DELETE FROM paper_tags WHERE paper_id = ?').run(meta.id);
    this.db.prepare('DELETE FROM papers_fts WHERE paper_id = ?').run(meta.id);

    if (meta.deletedAt === null) {
      const insertFolder = this.db.prepare(
        'INSERT OR IGNORE INTO paper_folders (paper_id, folder_id) VALUES (?, ?)',
      );
      for (const folderId of meta.folderIds) {
        insertFolder.run(meta.id, folderId);
      }

      const insertTag = this.db.prepare(
        'INSERT OR IGNORE INTO paper_tags (paper_id, tag, tag_lower) VALUES (?, ?, ?)',
      );
      for (const tag of meta.tags) {
        insertTag.run(meta.id, tag, tag.toLowerCase());
      }

      this.db
        .prepare(
          'INSERT INTO papers_fts (paper_id, title, authors, tags, arxiv_id) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          meta.id,
          meta.title,
          meta.authors.join(' '),
          meta.tags.join(' '),
          meta.arxivId ?? '',
        );
    }
  }

  private hydratePaperRow(row: PaperRow): PaperMeta {
    const folderRows = this.db
      .prepare('SELECT folder_id FROM paper_folders WHERE paper_id = ?')
      .all(row.id) as unknown as Array<{ folder_id: string }>;
    const tagRows = this.db
      .prepare('SELECT tag FROM paper_tags WHERE paper_id = ? ORDER BY tag_lower ASC')
      .all(row.id) as unknown as Array<{ tag: string }>;

    return {
      schemaVersion: 1,
      id: row.id,
      title: row.title,
      authors: JSON.parse(row.authors_json) as string[],
      publishedDate: row.published_date,
      source: row.source,
      arxivId: row.arxiv_id,
      sourceUrl: row.source_url,
      pdfFilename: row.pdf_filename,
      folderIds: folderRows.map((r) => r.folder_id),
      tags: tagRows.map((r) => r.tag),
      readStatus: row.read_status ?? 'not_reading',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  }

  getActivePaperById(paperId: string): PaperMeta | null {
    const row = this.db
      .prepare('SELECT * FROM papers WHERE id = ? AND deleted_at IS NULL')
      .get(paperId) as unknown as PaperRow | undefined;
    return row ? this.hydratePaperRow(row) : null;
  }

  findActiveByArxivId(arxivId: string): PaperMeta | null {
    const row = this.db
      .prepare('SELECT * FROM papers WHERE LOWER(arxiv_id) = LOWER(?) AND deleted_at IS NULL LIMIT 1')
      .get(arxivId) as unknown as PaperRow | undefined;
    return row ? this.hydratePaperRow(row) : null;
  }

  countActivePapers(): {
    total: number;
    unfiled: number;
    byReadStatus: Record<ReadStatus, number>;
  } {
    const totalRow = this.db
      .prepare('SELECT COUNT(*) as cnt FROM papers WHERE deleted_at IS NULL')
      .get() as unknown as { cnt: number };
    const unfiledRow = this.db
      .prepare(`
        SELECT COUNT(*) as cnt FROM papers p
        WHERE p.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM paper_folders pf
            INNER JOIN folders f ON f.id = pf.folder_id AND f.deleted_at IS NULL
            WHERE pf.paper_id = p.id
          )
      `)
      .get() as unknown as { cnt: number };
    const statusRows = this.db
      .prepare(
        'SELECT read_status, COUNT(*) as cnt FROM papers WHERE deleted_at IS NULL GROUP BY read_status',
      )
      .all() as unknown as Array<{ read_status: ReadStatus; cnt: number }>;

    const byReadStatus: Record<ReadStatus, number> = {
      not_reading: 0,
      to_read: 0,
      in_progress: 0,
      read: 0,
    };
    for (const r of statusRows) {
      if (r.read_status in byReadStatus) {
        byReadStatus[r.read_status] = Number(r.cnt);
      }
    }

    return {
      total: Number(totalRow.cnt),
      unfiled: Number(unfiledRow.cnt),
      byReadStatus,
    };
  }

  private getDescendantFolderIds(rootFolderId: string): string[] {
    const rows = this.db
      .prepare('SELECT id, parent_id FROM folders WHERE deleted_at IS NULL')
      .all() as unknown as Array<{ id: string; parent_id: string | null }>;

    const childrenByParent = new Map<string, string[]>();
    for (const r of rows) {
      if (r.parent_id) {
        const list = childrenByParent.get(r.parent_id) ?? [];
        list.push(r.id);
        childrenByParent.set(r.parent_id, list);
      }
    }

    const result: string[] = [];
    const visited = new Set<string>();
    const queue = [rootFolderId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      result.push(cur);
      for (const child of childrenByParent.get(cur) ?? []) {
        queue.push(child);
      }
    }
    return result;
  }

  queryPapers(opts: PaperQueryOptions = {}): PaperMeta[] {
    const where: string[] = ['p.deleted_at IS NULL'];
    const params: Array<string | number> = [];

    if (opts.folderId && opts.folderId !== 'all') {
      if (opts.folderId === 'unfiled') {
        where.push(`
          NOT EXISTS (
            SELECT 1 FROM paper_folders pf
            INNER JOIN folders f ON f.id = pf.folder_id AND f.deleted_at IS NULL
            WHERE pf.paper_id = p.id
          )
        `);
      } else {
        const ids =
          opts.includeSubfolders === false
            ? [opts.folderId]
            : this.getDescendantFolderIds(opts.folderId);
        const placeholders = ids.map(() => '?').join(', ');
        where.push(`
          EXISTS (
            SELECT 1 FROM paper_folders pf
            WHERE pf.paper_id = p.id AND pf.folder_id IN (${placeholders})
          )
        `);
        params.push(...ids);
      }
    }

    if (opts.tag && opts.tag.trim()) {
      where.push(`
        EXISTS (
          SELECT 1 FROM paper_tags pt
          WHERE pt.paper_id = p.id AND pt.tag_lower = ?
        )
      `);
      params.push(opts.tag.trim().toLowerCase());
    }

    if (opts.readStatus) {
      where.push('p.read_status = ?');
      params.push(opts.readStatus);
    }

    if (opts.q && opts.q.trim()) {
      const ftsQuery = buildSafeFtsQuery(opts.q);
      if (ftsQuery) {
        where.push(`
          p.id IN (SELECT paper_id FROM papers_fts WHERE papers_fts MATCH ?)
        `);
        params.push(ftsQuery);
      } else {
        const likePattern = `%${opts.q.trim().toLowerCase()}%`;
        where.push(
          `(LOWER(p.title) LIKE ? OR LOWER(p.authors_json) LIKE ? OR LOWER(COALESCE(p.arxiv_id, '')) LIKE ?)`,
        );
        params.push(likePattern, likePattern, likePattern);
      }
    }

    const sortColumnMap: Record<NonNullable<PaperQueryOptions['sort']>, string> = {
      publishedDate: 'p.published_date',
      createdAt: 'p.created_at',
      title: 'LOWER(p.title)',
    };
    const sortCol = sortColumnMap[opts.sort ?? 'publishedDate'] ?? 'p.published_date';
    const orderDir = opts.order === 'asc' ? 'ASC' : 'DESC';

    const sql = `
      SELECT p.* FROM papers p
      WHERE ${where.join(' AND ')}
      ORDER BY ${sortCol} ${orderDir}, p.created_at DESC
    `;

    const rows = this.db.prepare(sql).all(...params) as unknown as PaperRow[];
    return rows.map((row) => this.hydratePaperRow(row));
  }

  listActiveFoldersWithCounts(): FolderWithCount[] {
    const folderRows = this.db
      .prepare('SELECT * FROM folders WHERE deleted_at IS NULL ORDER BY LOWER(name) ASC')
      .all() as unknown as Array<{
      id: string;
      name: string;
      parent_id: string | null;
      created_at: string;
      updated_at: string;
      deleted_at: string | null;
    }>;

    const pfRows = this.db
      .prepare(`
        SELECT pf.folder_id, pf.paper_id
        FROM paper_folders pf
        INNER JOIN papers p ON p.id = pf.paper_id AND p.deleted_at IS NULL
      `)
      .all() as unknown as Array<{ folder_id: string; paper_id: string }>;

    const papersByFolder = new Map<string, Set<string>>();
    for (const r of pfRows) {
      let set = papersByFolder.get(r.folder_id);
      if (!set) {
        set = new Set<string>();
        papersByFolder.set(r.folder_id, set);
      }
      set.add(r.paper_id);
    }

    const childrenByParent = new Map<string, string[]>();
    for (const f of folderRows) {
      if (f.parent_id) {
        const list = childrenByParent.get(f.parent_id) ?? [];
        list.push(f.id);
        childrenByParent.set(f.parent_id, list);
      }
    }

    const collectSubtreePapers = (folderId: string, visited = new Set<string>()): Set<string> => {
      const out = new Set<string>();
      if (visited.has(folderId)) return out;
      visited.add(folderId);
      for (const pid of papersByFolder.get(folderId) ?? []) {
        out.add(pid);
      }
      for (const childId of childrenByParent.get(folderId) ?? []) {
        for (const pid of collectSubtreePapers(childId, visited)) {
          out.add(pid);
        }
      }
      return out;
    };

    return folderRows.map((f) => ({
      id: f.id,
      name: f.name,
      parentId: f.parent_id,
      createdAt: f.created_at,
      updatedAt: f.updated_at,
      deletedAt: f.deleted_at,
      directCount: papersByFolder.get(f.id)?.size ?? 0,
      totalCount: collectSubtreePapers(f.id).size,
    }));
  }

  listTags(): TagCount[] {
    const rows = this.db
      .prepare(`
        SELECT MIN(pt.tag) AS tag, COUNT(DISTINCT pt.paper_id) AS cnt
        FROM paper_tags pt
        INNER JOIN papers p ON p.id = pt.paper_id AND p.deleted_at IS NULL
        GROUP BY pt.tag_lower
        ORDER BY cnt DESC, pt.tag_lower ASC
      `)
      .all() as unknown as Array<{ tag: string; cnt: number }>;

    return rows.map((r) => ({ tag: r.tag, count: Number(r.cnt) }));
  }
}
