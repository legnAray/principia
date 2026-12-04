import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import type { FolderWithCount } from '../api/client';

interface FolderTreeProps {
  folders: FolderWithCount[];
  selectedFolderId: string;
  onSelectFolder: (folderId: string) => void;
  onCreateFolder: (name: string, parentId: string | null) => Promise<void>;
  onRenameFolder: (folderId: string, newName: string) => Promise<void>;
  onDeleteFolder: (folderId: string, name: string) => Promise<void>;
}

interface FolderNode extends FolderWithCount {
  children: FolderNode[];
}

export function buildFolderTree(folders: FolderWithCount[]): FolderNode[] {
  const map = new Map<string, FolderNode>();
  for (const f of folders) {
    map.set(f.id, { ...f, children: [] });
  }
  const roots: FolderNode[] = [];
  for (const node of map.values()) {
    if (node.parentId && map.has(node.parentId)) {
      map.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const sortNodes = (list: FolderNode[]) => {
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const n of list) sortNodes(n.children);
  };
  sortNodes(roots);
  return roots;
}

export function flattenFolderOptions(
  folders: FolderWithCount[],
): Array<{ id: string; name: string; depth: number }> {
  const tree = buildFolderTree(folders);
  const out: Array<{ id: string; name: string; depth: number }> = [];
  const walk = (nodes: FolderNode[], depth: number) => {
    for (const n of nodes) {
      out.push({ id: n.id, name: n.name, depth });
      walk(n.children, depth + 1);
    }
  };
  walk(tree, 0);
  return out;
}

export function FolderTree({
  folders,
  selectedFolderId,
  onSelectFolder,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
}: FolderTreeProps) {
  const tree = useMemo(() => buildFolderTree(folders), [folders]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [creatingParentId, setCreatingParentId] = useState<string | null | undefined>(undefined);
  const [newFolderName, setNewFolderName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [busy, setBusy] = useState(false);

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleStartCreate = (parentId: string | null) => {
    setCreatingParentId(parentId);
    setNewFolderName('');
    if (parentId) {
      setCollapsed((prev) => ({ ...prev, [parentId]: false }));
    }
  };

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed || creatingParentId === undefined || busy) return;
    setBusy(true);
    try {
      await onCreateFolder(trimmed, creatingParentId);
      setCreatingParentId(undefined);
      setNewFolderName('');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = editingName.trim();
    if (!trimmed || !editingId || busy) return;
    setBusy(true);
    try {
      await onRenameFolder(editingId, trimmed);
      setEditingId(null);
      setEditingName('');
    } finally {
      setBusy(false);
    }
  };

  const renderNode = (node: FolderNode, depth: number) => {
    const isSelected = selectedFolderId === node.id;
    const isCollapsed = Boolean(collapsed[node.id]);
    const hasChildren = node.children.length > 0;

    return (
      <div key={node.id}>
        {editingId === node.id ? (
          <form
            onSubmit={handleSubmitRename}
            className="flex items-center gap-1 py-1 pr-2"
            style={{ paddingLeft: `${depth * 14 + 8}px` }}
          >
            <input
              autoFocus
              type="text"
              value={editingName}
              onChange={(e) => setEditingName(e.target.value)}
              onBlur={() => setEditingId(null)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditingId(null);
              }}
              className="w-full rounded border border-blue-400 bg-white px-2 py-0.5 text-xs text-zinc-900 outline-none"
            />
          </form>
        ) : (
          <div
            className={`group flex items-center rounded-md py-1 pr-1.5 text-sm transition-colors ${
              isSelected
                ? 'bg-zinc-900 text-white'
                : 'text-zinc-700 hover:bg-stone-200/70'
            }`}
            style={{ paddingLeft: `${depth * 14 + 6}px` }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleCollapse(node.id);
              }}
              className={`mr-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded ${
                hasChildren ? 'opacity-70 hover:opacity-100' : 'invisible'
              }`}
              aria-label={isCollapsed ? 'Expand folder' : 'Collapse folder'}
            >
              {isCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => onSelectFolder(node.id)}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              {isSelected ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-blue-300" />
              ) : (
                <FolderIcon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              )}
              <span className="truncate text-[13px] font-medium">{node.name}</span>
            </button>

            <span
              className={`ml-1 text-[11px] tabular-nums group-hover:hidden ${
                isSelected ? 'text-zinc-300' : 'text-zinc-400'
              }`}
            >
              {node.totalCount}
            </span>

            <div className="ml-1 hidden items-center gap-0.5 group-hover:flex">
              <button
                type="button"
                title="New subfolder"
                onClick={(e) => {
                  e.stopPropagation();
                  handleStartCreate(node.id);
                }}
                className={`rounded p-0.5 ${
                  isSelected ? 'hover:bg-zinc-700' : 'hover:bg-stone-300/80'
                }`}
              >
                <FolderPlus className="h-3 w-3" />
              </button>
              <button
                type="button"
                title="Rename folder"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingId(node.id);
                  setEditingName(node.name);
                }}
                className={`rounded p-0.5 ${
                  isSelected ? 'hover:bg-zinc-700' : 'hover:bg-stone-300/80'
                }`}
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                title="Delete folder"
                onClick={(e) => {
                  e.stopPropagation();
                  void onDeleteFolder(node.id, node.name);
                }}
                className={`rounded p-0.5 ${
                  isSelected
                    ? 'text-red-300 hover:bg-zinc-700'
                    : 'text-red-600 hover:bg-red-100'
                }`}
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}

        {creatingParentId === node.id && (
          <form
            onSubmit={handleSubmitCreate}
            className="flex items-center gap-1 py-1 pr-2"
            style={{ paddingLeft: `${(depth + 1) * 14 + 12}px` }}
          >
            <input
              autoFocus
              type="text"
              placeholder="Subfolder name..."
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onBlur={() => {
                if (!newFolderName.trim()) setCreatingParentId(undefined);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setCreatingParentId(undefined);
              }}
              className="w-full rounded border border-blue-400 bg-white px-2 py-0.5 text-xs text-zinc-900 outline-none"
            />
          </form>
        )}

        {!isCollapsed && node.children.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  return (
    <div className="mt-5">
      <div className="mb-1.5 flex items-center justify-between px-2">
        <span className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
          Folders
        </span>
        <button
          type="button"
          onClick={() => handleStartCreate(null)}
          title="New folder"
          className="rounded p-0.5 text-zinc-500 hover:bg-stone-200 hover:text-zinc-900"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {creatingParentId === null && (
        <form onSubmit={handleSubmitCreate} className="mb-1 px-2">
          <input
            autoFocus
            type="text"
            placeholder="New folder name..."
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onBlur={() => {
              if (!newFolderName.trim()) setCreatingParentId(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setCreatingParentId(undefined);
            }}
            className="w-full rounded border border-blue-400 bg-white px-2 py-1 text-xs text-zinc-900 outline-none"
          />
        </form>
      )}

      {tree.length === 0 && creatingParentId === undefined ? (
        <p className="px-2 py-1 text-xs text-zinc-400">No folders yet</p>
      ) : (
        <div className="space-y-0.5">{tree.map((node) => renderNode(node, 0))}</div>
      )}
    </div>
  );
}
