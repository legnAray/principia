import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isValid, ulid } from 'ulid';
import {
  decodeNote,
  MAX_NOTE_LENGTH,
  type NoteInput,
  type NoteProposal,
  type PaperNote,
} from '@principia/shared';
import { api, ApiError, type NoteSnapshot } from '../api/client';

export type Draft = NoteInput & { revision: string | null; createId?: string };
export type Review = {
  before: Draft | null;
  after: NoteInput | null;
  label: string;
  operationId: string;
};
export type PaperNotesModel = ReturnType<typeof usePaperNotes>;

function readDraft(key: string): Draft | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (typeof value?.text !== 'string') return null;
    if (
      value.createId !== undefined &&
      (typeof value.createId !== 'string' || !isValid(value.createId))
    )
      return null;
    if (value.revision !== null && typeof value.revision !== 'string') return null;
    if (value.page !== null && !(Number.isInteger(value.page) && value.page > 0)) return null;
    return value;
  } catch {
    return null;
  }
}

export function asDraft(note: PaperNote): Draft {
  return { revision: note.revision, page: note.page, text: decodeNote(note.note) };
}

export function usePaperNotes(
  paperId: string,
  requestedRevision: string | null,
  requestedKey: string | null,
) {
  const storageKey = 'principia:note-draft:' + paperId;
  const [snapshot, setSnapshot] = useState<NoteSnapshot | null>(null);
  const notes = snapshot?.notes ?? null;
  const applied = useMemo(
    () =>
      new Set([...(snapshot?.retired ?? []), ...(snapshot?.notes.map((n) => n.revision) ?? [])]),
    [snapshot],
  );
  const [draft, setDraft] = useState<Draft | null>(() => readDraft(storageKey));
  const current = useRef(draft);
  const [editorKey, setEditorKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [selection, setSelection] = useState('');
  const [edited, setEdited] = useState(false);
  const pending = useRef<Promise<boolean> | null>(null);
  const version = useRef(0);
  const loading = useRef(true);

  function remember(next: Draft | null, unsaved: boolean) {
    current.current = next;
    setDraft(next);
    try {
      if (unsaved && next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch {
      setError('Browser draft storage is unavailable. Save before leaving this paper.');
    }
  }

  function open(next: Draft | null) {
    setEditorKey((k) => k + 1);
    setSelection('');
    setEdited(false);
    setError('');
    remember(next, false);
  }

  const refresh = useCallback(async () => {
    const seq = ++version.current;
    try {
      const result = await api.listNotes(paperId);
      if (seq !== version.current) return;
      setSnapshot(result);
      if (loading.current && requestedRevision) {
        const matches = result.notes.filter((n) => n.key === requestedKey);
        const requested =
          result.notes.find(
            (n) => n.revision === requestedRevision && (!requestedKey || n.key === requestedKey),
          ) ?? (matches.length === 1 ? matches[0] : undefined);
        if (current.current && current.current.revision !== requested?.revision) {
          setError('An unsaved draft was recovered. Save it before opening the search result.');
        } else if (requested && !current.current) open(asDraft(requested));
        else if (!requested && matches.length > 1)
          setError('Multiple versions exist. Choose the one to open.');
        else if (!requested) setError('The search result has changed. Select its latest version.');
      }
      loading.current = false;
    } catch (err) {
      if (seq === version.current) setError((err as Error).message);
    }
  }, [paperId, requestedRevision, requestedKey]);

  useEffect(() => {
    void refresh();
    const onFocus = () => {
      if (!pending.current) void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      version.current++;
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  const original = notes?.find((n) => n.revision === draft?.revision);
  const stale = Boolean(notes && draft?.revision && !original);
  const dirty = Boolean(
    draft &&
    (draft.text !== (original ? decodeNote(original.note) : '') ||
      (original && draft.page !== original.page)),
  );
  const tooLong = Boolean(draft && draft.text.length > MAX_NOTE_LENGTH);
  const canSave = Boolean(notes && dirty && !tooLong && draft?.text.trim());

  function edit(next: Draft) {
    setEdited(true);
    setError('');
    const changed =
      pending.current ||
      !original ||
      next.text !== decodeNote(original.note) ||
      next.page !== original.page;
    remember(next, Boolean(changed));
  }

  function report(err: unknown) {
    setError((err as Error).message);
    if (err instanceof ApiError && err.code === 'STALE_NOTE') void refresh();
  }

  function persist(copy = false): Promise<boolean> {
    if (pending.current) return pending.current;
    const draftAtSave = current.current;
    if (!draftAtSave || !dirty) return Promise.resolve(true);
    if (!canSave || (stale && !copy)) return Promise.resolve(false);
    setSaving(true);
    setError('');
    version.current++;
    const base = copy ? null : draftAtSave.revision;
    const createId = base ? undefined : (draftAtSave.createId ?? ulid());
    if (createId) remember({ ...draftAtSave, createId }, true);
    const input = { text: draftAtSave.text, page: draftAtSave.page };
    async function save() {
      if (draftAtSave?.createId && createId) {
        // A previous response may have been lost. If the user kept typing,
        // edit that exact first revision instead of creating a second note.
        const fresh = await api.listNotes(paperId);
        const saved = fresh.notes.find((n) => n.revision === createId);
        if (saved) {
          if (decodeNote(saved.note) === input.text && saved.page === input.page) {
            return { ...fresh, savedRevision: createId };
          }
          return api.saveNote(paperId, createId, input);
        }
        if (fresh.retired?.includes(createId)) {
          const latest = current.current;
          if (latest) remember({ ...latest, revision: createId, createId: undefined }, true);
          throw new ApiError(
            409,
            'The saved note has since changed. Your draft was kept.',
            'STALE_NOTE',
          );
        }
      }
      return api.saveNote(paperId, base, input, createId);
    }
    const request = save()
      .then((result) => {
        version.current++;
        setSnapshot(result);
        const latest = current.current;
        if (!latest || latest.revision !== draftAtSave.revision) return false;
        const more = latest.text !== draftAtSave.text || latest.page !== draftAtSave.page;
        // Rebase the in-flight keystrokes on the new revision, keeping the selection.
        remember({ ...latest, revision: result.savedRevision, createId: undefined }, more);
        setEdited(more);
        return !more;
      })
      .catch((err) => {
        report(err);
        return false;
      })
      .finally(() => {
        pending.current = null;
        setSaving(false);
      });
    pending.current = request;
    return request;
  }

  // Restored drafts and conflicts are never published without a fresh user action.
  useEffect(() => {
    if (!edited || !canSave || stale || saving || error || blocked || review) return;
    const timer = window.setTimeout(() => void persist(), 1200);
    return () => window.clearTimeout(timer);
  }, [draft, canSave, stale, edited, saving, error, blocked, review]);

  useEffect(() => {
    if (!dirty && !saving && !blocked) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, saving, blocked]);

  async function back() {
    if (blocked || saving) return;
    if (dirty && !(await persist()) && !window.confirm('Discard the unsaved draft?')) return;
    open(null);
  }

  // Build the diff from the exact revision seen by the agent. An outdated edit
  // must not be applied to a newer note, even if the note key is unchanged.
  async function propose(change: NoteProposal, label: string) {
    if (blocked || review) return;
    setBlocked(true);
    setError('');
    try {
      if (dirty && !(await persist())) {
        setError('Save or resolve the current draft before reviewing another change.');
        return;
      }
      const state = await api.listNotes(paperId);
      const fresh = state.notes;
      version.current++;
      setSnapshot(state);
      if (
        change.id &&
        (state.retired?.includes(change.id) || fresh.some((n) => n.revision === change.id))
      ) {
        setError('This suggestion has already been applied.');
        return;
      }
      // Only the user's Add to Notes command targets the live editor. Tool calls
      // always supply the original revision and can never silently rebase.
      const revision =
        change.revision ?? (change.action === 'append' ? current.current?.revision : null);
      const target = fresh.find((n) => n.revision === revision);
      if (change.action !== 'create' && !target) {
        setError('This version has changed. Reopen the latest note and request an updated edit.');
        return;
      }
      const before = target ? asDraft(target) : null;
      const after =
        change.action === 'delete'
          ? null
          : {
              text:
                change.action === 'append'
                  ? before!.text.trimEnd() + '\n\n' + change.text
                  : change.text!,
              page: change.page === undefined ? (before?.page ?? null) : change.page,
            };
      if (after && (!after.text.trim() || after.text.length > MAX_NOTE_LENGTH)) {
        setError('The proposed note is empty or too long. Nothing was changed.');
        return;
      }
      setReview({ before, after, label, operationId: change.id ?? ulid() });
    } catch (err) {
      report(err);
    } finally {
      setBlocked(false);
    }
  }

  async function applyReview() {
    if (!review || blocked || saving) return;
    setBlocked(true);
    const { before, after, operationId } = review;
    try {
      if (after) {
        const result = await api.saveNote(paperId, before?.revision ?? null, after, operationId);
        version.current++;
        setSnapshot(result);
        open({ ...after, revision: result.savedRevision });
      } else if (before?.revision) {
        const result = await api.deleteNote(paperId, before.revision, operationId);
        version.current++;
        setSnapshot(result);
        if (current.current?.revision === before.revision) open(null);
      }
      setReview(null);
    } catch (err) {
      setReview(null);
      report(err);
    } finally {
      setBlocked(false);
    }
  }

  // An explicit capture can create a new note immediately. Appending an answer
  // to an existing draft always goes through the same review as an agent edit.
  async function capture(text: string, page: number, source: 'Chat' | 'PDF', hasTarget: boolean) {
    if (blocked || review || !text.trim()) return;
    if (text.length > MAX_NOTE_LENGTH) {
      setError('The selection is too long. Please select a shorter passage.');
      return;
    }
    // A capture without a target starts a new note. Protect any hidden draft.
    if (!hasTarget && (dirty || saving)) {
      setError('Finish the current draft before adding material, then try again.');
      return;
    }
    const active = hasTarget ? current.current : null;
    if (active?.text.trim() && source === 'Chat') {
      await propose({ action: 'append', text }, 'Add answer to note');
      return;
    }
    if (stale || (active?.revision && !active.text.trim())) {
      setError('Resolve the current draft before adding material.');
      return;
    }
    const next = active?.text.trim()
      ? { ...active, text: active.text.trimEnd() + '\n\n' + text }
      : { text, page, revision: null };
    if (next.text.length > MAX_NOTE_LENGTH) {
      setError('This excerpt would exceed the note length limit. Start another note first.');
      return;
    }
    setEditorKey((k) => k + 1);
    setSelection('');
    edit(next);
  }

  return {
    notes,
    applied,
    draft,
    open,
    edit,
    dirty,
    stale,
    error,
    setError,
    blocked,
    saving,
    canSave,
    tooLong,
    persist,
    back,
    refresh,
    review,
    propose,
    applyReview,
    cancelReview: () => setReview(null),
    capture,
    editorKey,
    selection,
    setSelection,
  };
}
