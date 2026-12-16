import type { AnnotationItem } from '../types/models';

export type BookNotesFilter = 'all' | 'thoughts' | 'highlights';

export interface BookNoteEntry {
  kind: 'thought' | 'highlight';
  annotation: AnnotationItem;
}

/**
 * Sort a book's annotations in reading order and split written thoughts from
 * pure highlights for WeRead-style rendering and filtering.
 */
export function buildBookNoteEntries(
  annotations: AnnotationItem[],
  filter: BookNotesFilter = 'all'
): {
  entries: BookNoteEntry[];
  allCount: number;
  thoughtCount: number;
  highlightCount: number;
} {
  const ordered = [...annotations].sort(
    (a, b) => (a.sectionIndex - b.sectionIndex) || ((a.createdAt || 0) - (b.createdAt || 0))
  );

  const mapped: BookNoteEntry[] = ordered.map((annotation) => ({
    kind: annotation.thoughts && annotation.thoughts.length > 0 ? 'thought' : 'highlight',
    annotation,
  }));

  let thoughtCount = 0;
  let highlightCount = 0;
  for (const entry of mapped) {
    if (entry.kind === 'thought') thoughtCount += 1;
    else highlightCount += 1;
  }

  const entries =
    filter === 'all'
      ? mapped
      : mapped.filter(
          (entry) => entry.kind === (filter === 'thoughts' ? 'thought' : 'highlight')
        );

  return {
    entries,
    allCount: mapped.length,
    thoughtCount,
    highlightCount,
  };
}
