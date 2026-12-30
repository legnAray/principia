import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Cloud, X } from 'lucide-react';
import type { SyncReport } from '@principia/shared';

interface SyncButtonModalProps {
  open: boolean;
  report?: SyncReport | null;
  error?: string | null;
  needsSetup?: boolean;
  onClose: () => void;
}

export function SyncButtonModal({
  open,
  report,
  error,
  needsSetup,
  onClose,
}: SyncButtonModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-stone-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-zinc-600" />
            <h2 className="text-sm font-semibold text-zinc-900">Google Drive Sync Report</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-stone-100 hover:text-zinc-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          {error ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <div>
                  <p className="font-medium">{error}</p>
                  {needsSetup && (
                    <Link
                      to="/settings"
                      onClick={onClose}
                      className="mt-2 inline-block font-medium text-blue-700 underline"
                    >
                      Configure Google Drive in Settings →
                    </Link>
                  )}
                </div>
              </div>
            </div>
          ) : report ? (
            <>
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 ${
                  report.consistent
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                {report.consistent ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                )}
                <span className="font-medium">
                  {report.consistent
                    ? `Sync complete (${report.localActiveCount} papers).`
                    : report.failures.length
                      ? `Sync finished with ${report.failures.length} failure(s) — local/cloud may not match.`
                      : report.noteConflicts.some((item) => item.recovered)
                        ? 'Sync finished. Review the recovered notes below.'
                        : 'Local and cloud paper counts differ. Sync again.'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-stone-50 p-2.5">
                  <div className="text-zinc-400">Uploaded</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-900">
                    {report.uploadedPapers}
                  </div>
                </div>
                <div className="rounded-lg bg-stone-50 p-2.5">
                  <div className="text-zinc-400">Downloaded</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-900">
                    {report.downloadedPapers}
                  </div>
                </div>
                <div className="rounded-lg bg-stone-50 p-2.5">
                  <div className="text-zinc-400">Metadata Updated</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-900">
                    {report.updatedMetadata}
                  </div>
                </div>
                <div className="rounded-lg bg-stone-50 p-2.5">
                  <div className="text-zinc-400">Deleted</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-900">
                    {report.deletedPapers}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-stone-200 px-3 py-2 text-zinc-600">
                <span>Active Papers (Local / Cloud)</span>
                <span className="font-mono font-semibold text-zinc-900">
                  {report.localActiveCount} / {report.remoteActiveCount}
                </span>
              </div>

              {report.syncedNotePapers > 0 && (
                <p className="text-zinc-600">Notes updated for {report.syncedNotePapers} paper(s).</p>
              )}
              {report.noteConflicts.length > 0 && (
                <div className="rounded-lg bg-amber-50 p-3 text-amber-900">
                  <p className="font-medium">Concurrent note edits kept for review</p>
                  {report.noteConflicts.some((item) => item.recovered) && (
                    <p className="mt-1">Some papers were deleted. Download their recovered notes here or later in Search notes. These copies stay on this device.</p>
                  )}
                  <div className="mt-1 max-h-24 overflow-y-auto">
                    {report.noteConflicts.map(({ paperId, title, count, recovered }) => recovered ? (
                      <a key={paperId} href={`/api/papers/${encodeURIComponent(paperId)}/notes/recovery`}
                        download className="block truncate py-1 underline">
                        Download Markdown · {title} ({count})
                      </a>
                    ) : (
                      <Link key={paperId} to={`/papers/${encodeURIComponent(paperId)}?notes=1`}
                        className="block truncate py-1 underline">
                        {title} ({count})
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {report.failures.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-semibold text-red-700">Failures</div>
                  <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] text-red-800">
                    {report.failures.map((f, idx) => (
                      <div key={idx}>
                        <strong>{f.title || f.paperId || f.scope}:</strong> {f.message}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : null}

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-zinc-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
