import type { AnnotationItem } from '../types/models';

export type NotesSortMode = 'chapter' | 'latest';

export interface SortedAnnotationBookGroup {
  bookId: string;
  latestActivityAt: number;
  annotations: AnnotationItem[];
}

/** Return the most recent timestamp across highlight creation/update and thought replies. */
export function getAnnotationActivityTime(ann: AnnotationItem): number {
  let latest = Math.max(ann.updatedAt || 0, ann.createdAt || 0);
  if (Array.isArray(ann.thoughts)) {
    for (const th of ann.thoughts) {
      latest = Math.max(latest, th.updatedAt || 0, th.createdAt || 0);
    }
  }
  return latest;
}

/** Compare two EPUB CFI / location strings naturally so `/4/2` precedes `/4/10`. */
export function compareCfiNatural(a: string, b: string): number {
  if (!a || !b || a === b) return 0;
  const partsA = a.match(/\d+|\D+/g) ?? [a];
  const partsB = b.match(/\d+|\D+/g) ?? [b];
  const len = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const pa = partsA[i];
    const pb = partsB[i];
    if (pa === pb) continue;
    const na = /^\d+$/.test(pa) ? Number(pa) : NaN;
    const nb = /^\d+$/.test(pb) ? Number(pb) : NaN;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else {
      return pa < pb ? -1 : 1;
    }
  }
  return partsA.length - partsB.length;
}

/**
 * Group annotations by book (ordered by most recent book annotation activity descending)
 * and sort notes inside each book by either chapter position or latest activity.
 */
export function groupAndSortAnnotations(
  annotations: AnnotationItem[],
  mode: NotesSortMode
): SortedAnnotationBookGroup[] {
  const grouped = new Map<string, AnnotationItem[]>();
  for (const ann of annotations) {
    const list = grouped.get(ann.bookId);
    if (list) list.push(ann);
    else grouped.set(ann.bookId, [ann]);
  }

  const groups: SortedAnnotationBookGroup[] = [];
  for (const [bookId, anns] of grouped.entries()) {
    let latestActivityAt = 0;
    for (const ann of anns) {
      latestActivityAt = Math.max(latestActivityAt, getAnnotationActivityTime(ann));
    }

    const sorted = [...anns].sort((a, b) => {
      if (mode === 'latest') {
        const diff = getAnnotationActivityTime(b) - getAnnotationActivityTime(a);
        if (diff !== 0) return diff;
        return (b.createdAt || 0) - (a.createdAt || 0);
      }

      const secDiff = (a.sectionIndex ?? 0) - (b.sectionIndex ?? 0);
      if (secDiff !== 0) return secDiff;
      const cfiDiff = compareCfiNatural(a.cfi || '', b.cfi || '');
      if (cfiDiff !== 0) return cfiDiff;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    groups.push({ bookId, latestActivityAt, annotations: sorted });
  }

  groups.sort((a, b) => {
    const diff = b.latestActivityAt - a.latestActivityAt;
    if (diff !== 0) return diff;
    return a.bookId < b.bookId ? -1 : a.bookId > b.bookId ? 1 : 0;
  });

  return groups;
}
