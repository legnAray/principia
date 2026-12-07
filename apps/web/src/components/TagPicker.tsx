import { useMemo, useState } from 'react';
import { Check, Hash, Plus, X } from 'lucide-react';
import type { TagCount } from '@principia/shared';

interface TagPickerProps {
  availableTags: TagCount[];
  selectedTags: string[];
  onChange: (tags: string[]) => void;
}

export function TagPicker({ availableTags, selectedTags, onChange }: TagPickerProps) {
  const [draft, setDraft] = useState('');

  const selectedLowerSet = useMemo(
    () => new Set(selectedTags.map((t) => t.toLowerCase())),
    [selectedTags],
  );

  const addTag = (raw: string) => {
    const parts = raw
      .split(',')
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    if (parts.length === 0) return;

    const next = [...selectedTags];
    const lowerSet = new Set(next.map((t) => t.toLowerCase()));
    for (const part of parts) {
      const lower = part.toLowerCase();
      if (!lowerSet.has(lower)) {
        // Prefer existing canonical casing if it matches an existing library tag
        const canonical = availableTags.find((a) => a.tag.toLowerCase() === lower)?.tag ?? part;
        lowerSet.add(lower);
        next.push(canonical);
      }
    }
    onChange(next);
    setDraft('');
  };

  const toggleTag = (tag: string) => {
    const lower = tag.toLowerCase();
    if (selectedLowerSet.has(lower)) {
      onChange(selectedTags.filter((t) => t.toLowerCase() !== lower));
    } else {
      onChange([...selectedTags, tag]);
    }
  };

  const removeTag = (tag: string) => {
    const lower = tag.toLowerCase();
    onChange(selectedTags.filter((t) => t.toLowerCase() !== lower));
  };

  const query = draft.trim().toLowerCase();
  const filteredAvailable = useMemo(() => {
    if (!query) return availableTags;
    return availableTags.filter((t) => t.tag.toLowerCase().includes(query));
  }, [availableTags, query]);

  const exactMatchExists =
    query.length > 0 &&
    (selectedLowerSet.has(query) ||
      availableTags.some((t) => t.tag.toLowerCase() === query));

  return (
    <div className="space-y-2">
      {/* Selected tags + inline new-tag input */}
      <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 focus-within:border-blue-500">
        {selectedTags.map((tag) => (
          <span
            key={tag.toLowerCase()}
            className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 ring-1 ring-blue-200/80"
          >
            <Hash className="h-2.5 w-2.5 opacity-70" />
            <span>{tag}</span>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => removeTag(tag)}
              aria-label={`Remove tag ${tag}`}
              className="rounded-full p-0.5 hover:bg-blue-100 hover:text-blue-950"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </span>
        ))}

        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft.trim()) {
              addTag(draft);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              if (draft.trim()) addTag(draft);
            } else if (e.key === 'Backspace' && !draft && selectedTags.length > 0) {
              onChange(selectedTags.slice(0, -1));
            }
          }}
          placeholder={
            selectedTags.length === 0
              ? 'Click existing tags below or type a new tag + Enter...'
              : 'Add or filter tags...'
          }
          className="min-w-[140px] flex-1 bg-transparent py-0.5 text-xs text-zinc-900 outline-none placeholder:text-zinc-400"
        />

        {draft.trim() && !exactMatchExists && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => addTag(draft)}
            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-zinc-900 px-1.5 py-0.5 text-[11px] font-medium text-white hover:bg-zinc-800"
          >
            <Plus className="h-3 w-3" />
            Add
          </button>
        )}
      </div>

      {/* Clickable list of existing library tags */}
      {availableTags.length > 0 && (
        <div className="rounded-lg border border-stone-200 bg-stone-50/80 p-2">
          <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
            Existing Tags (click to toggle)
          </div>
          {filteredAvailable.length === 0 ? (
            <div className="text-[11px] text-zinc-400">
              No matching existing tags — press <kbd className="rounded bg-white px-1 py-0.5 font-mono text-[10px] ring-1 ring-stone-200">Enter</kbd> to create &ldquo;{draft.trim()}&rdquo;.
            </div>
          ) : (
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {filteredAvailable.map((item) => {
                const selected = selectedLowerSet.has(item.tag.toLowerCase());
                return (
                  <button
                    key={item.tag}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      toggleTag(item.tag);
                      setDraft('');
                    }}
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition-colors ${
                      selected
                        ? 'bg-blue-600 font-medium text-white hover:bg-blue-700'
                        : 'bg-white text-zinc-700 ring-1 ring-stone-200 hover:bg-stone-100 hover:text-zinc-900'
                    }`}
                  >
                    {selected ? (
                      <Check className="h-2.5 w-2.5" />
                    ) : (
                      <Hash className="h-2.5 w-2.5 opacity-60" />
                    )}
                    <span>{item.tag}</span>
                    <span
                      className={`text-[10px] tabular-nums ${
                        selected ? 'text-blue-100' : 'text-zinc-400'
                      }`}
                    >
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
