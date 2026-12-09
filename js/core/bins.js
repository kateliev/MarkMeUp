// Sorting bins: the slots of the bottom bar. Each bin can point to a folder.
// A folder made in MarkMeUp gets a new id when it is applied to the browser,
// so a bin also keeps the folder's path and finds the folder again by it.
import { pathOf } from './model.js';

/** The names of a folder and of all folders above it, one per line. */
export const folderPath = (nodes, id) => pathOf(nodes, id).map((n) => n.title).join('\n');

const isFolder = (nodes, id) => id !== '0' && !!nodes[id]?.children;

/**
 * bins: [{ id, path } or null]. Returns { bins, changed }.
 * A bin whose folder is gone keeps its old id and path, marked `missing`, so Undo can bring it back.
 */
export function resolveBins(nodes, bins) {
  let changed = false;
  let byPath = null;
  const find = (path) => {
    if (!byPath) {
      byPath = new Map();
      for (const id in nodes) if (isFolder(nodes, id)) byPath.set(folderPath(nodes, id), byPath.get(folderPath(nodes, id)) ?? id);
    }
    return byPath.get(path);
  };
  const out = bins.map((bin) => {
    if (!bin) return null;
    const id = isFolder(nodes, bin.id) ? bin.id : find(bin.path);
    if (!id) return { id: bin.id, path: bin.path, missing: true };
    const path = folderPath(nodes, id);
    if (id !== bin.id || path !== bin.path) changed = true;
    return { id, path };
  });
  return { bins: out, changed };
}
