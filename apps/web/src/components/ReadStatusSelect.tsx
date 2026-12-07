import type { ReadStatus } from '@principia/shared';

export const READ_STATUS_META: Record<
  ReadStatus,
  { label: string; pillClass: string; dotClass: string }
> = {
  not_reading: {
    label: 'Not Reading',
    pillClass: 'bg-stone-100 text-zinc-600 ring-stone-200/90 hover:bg-stone-200/70',
    dotClass: 'bg-zinc-400',
  },
  to_read: {
    label: 'To Read',
    pillClass: 'bg-amber-50 text-amber-800 ring-amber-200/80 hover:bg-amber-100/80',
    dotClass: 'bg-amber-500',
  },
  in_progress: {
    label: 'In Progress',
    pillClass: 'bg-blue-50 text-blue-700 ring-blue-200/80 hover:bg-blue-100/80',
    dotClass: 'bg-blue-500',
  },
  read: {
    label: 'Read',
    pillClass: 'bg-emerald-50 text-emerald-700 ring-emerald-200/80 hover:bg-emerald-100/80',
    dotClass: 'bg-emerald-500',
  },
};

export const READ_STATUS_OPTIONS: Array<{ value: ReadStatus; label: string }> = [
  { value: 'not_reading', label: READ_STATUS_META.not_reading.label },
  { value: 'to_read', label: READ_STATUS_META.to_read.label },
  { value: 'in_progress', label: READ_STATUS_META.in_progress.label },
  { value: 'read', label: READ_STATUS_META.read.label },
];

interface ReadStatusSelectProps {
  value: ReadStatus;
  onChange: (next: ReadStatus) => void;
  disabled?: boolean;
  size?: 'compact' | 'form';
}

export function ReadStatusSelect({
  value,
  onChange,
  disabled,
  size = 'compact',
}: ReadStatusSelectProps) {
  const safeVal: ReadStatus = value in READ_STATUS_META ? value : 'not_reading';
  const meta = READ_STATUS_META[safeVal];

  if (size === 'form') {
    return (
      <select
        value={safeVal}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as ReadStatus)}
        className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs font-medium text-zinc-800 outline-none focus:border-blue-500 disabled:opacity-50"
      >
        {READ_STATUS_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  }

  return (
    <select
      aria-label="Read status"
      value={safeVal}
      disabled={disabled}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value as ReadStatus)}
      className={`cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 transition-colors outline-none disabled:cursor-not-allowed disabled:opacity-50 ${meta.pillClass}`}
    >
      {READ_STATUS_OPTIONS.map((opt) => (
        <option key={opt.value} value={opt.value} className="bg-white text-zinc-800">
          {opt.label}
        </option>
      ))}
    </select>
  );
}
