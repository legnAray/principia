import { Hash, X } from 'lucide-react';
import type { TagCount } from '@principia/shared';

interface TagSidebarProps {
  tags: TagCount[];
  selectedTag: string | null;
  onSelectTag: (tag: string | null) => void;
}

export function TagSidebar({ tags, selectedTag, onSelectTag }: TagSidebarProps) {
  return (
    <div className="mt-6">
      <div className="mb-2 flex items-center justify-between px-2">
        <span className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
          Tags
        </span>
        {selectedTag && (
          <button
            type="button"
            onClick={() => onSelectTag(null)}
            className="flex items-center gap-0.5 text-[11px] text-zinc-500 hover:text-zinc-900"
          >
            <X className="h-3 w-3" />
            Clear
          </button>
        )}
      </div>

      {tags.length === 0 ? (
        <p className="px-2 py-1 text-xs text-zinc-400">No tags yet</p>
      ) : (
        <div className="flex flex-wrap gap-1.5 px-2">
          {tags.map((item) => {
            const isActive =
              selectedTag !== null && selectedTag.toLowerCase() === item.tag.toLowerCase();
            return (
              <button
                key={item.tag}
                type="button"
                onClick={() => onSelectTag(isActive ? null : item.tag)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs transition-colors ${
                  isActive
                    ? 'bg-blue-600 text-white'
                    : 'bg-stone-200/80 text-zinc-700 hover:bg-stone-300/80'
                }`}
              >
                <Hash className="h-2.5 w-2.5 opacity-70" />
                <span className="max-w-[140px] truncate">{item.tag}</span>
                <span
                  className={`text-[10px] tabular-nums ${
                    isActive ? 'text-blue-100' : 'text-zinc-400'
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
  );
}
