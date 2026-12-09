export interface ProgressDisplayInput {
  fraction: number;
  sectionIndex: number;
  sectionTotal: number;
  isPageBased: boolean;
  locationCurrent?: number;
  locationTotal?: number;
}

export interface ProgressDisplayResult {
  current: number;
  total: number;
  percent: number;
  ratioText: string;
  fullText: string;
  unit: '页' | '章';
}

function clampFraction(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function resolveTotalAndUnit(input: ProgressDisplayInput): {
  mode: 'page' | 'location' | 'section' | 'empty';
  total: number;
  unit: '页' | '章';
} {
  if (input.isPageBased) {
    const total = Math.max(0, Math.floor(input.sectionTotal || 0));
    return total > 0
      ? { mode: 'page', total, unit: '页' }
      : { mode: 'empty', total: 0, unit: '页' };
  }
  if (typeof input.locationTotal === 'number' && Number.isFinite(input.locationTotal) && input.locationTotal > 0) {
    return {
      mode: 'location',
      total: Math.max(1, Math.floor(input.locationTotal)),
      unit: '页',
    };
  }
  if (typeof input.sectionTotal === 'number' && Number.isFinite(input.sectionTotal) && input.sectionTotal > 0) {
    return {
      mode: 'section',
      total: Math.max(1, Math.floor(input.sectionTotal)),
      unit: '章',
    };
  }
  return { mode: 'empty', total: 0, unit: '页' };
}

/** Format reader reading progress into a numeric ratio + percentage readout. */
export function formatProgressDisplay(input: ProgressDisplayInput): ProgressDisplayResult {
  const clamped = clampFraction(input.fraction);
  const percent = Math.round(clamped * 100);
  const { mode, total, unit } = resolveTotalAndUnit(input);

  let current = 0;
  if (mode === 'page' || mode === 'section') {
    const safeIdx = Number.isFinite(input.sectionIndex) ? Math.floor(input.sectionIndex) : 0;
    current = Math.min(total, Math.max(1, safeIdx + 1));
  } else if (mode === 'location') {
    if (typeof input.locationCurrent === 'number' && Number.isFinite(input.locationCurrent)) {
      current = Math.min(total, Math.max(1, Math.floor(input.locationCurrent)));
    } else {
      current = Math.min(total, Math.max(1, Math.round(clamped * total)));
    }
  }

  const ratioText = total > 0 ? `${current}/${total}` : '';
  const fullText = ratioText ? `${ratioText} · ${percent}%` : `${percent}%`;
  return { current, total, percent, ratioText, fullText, unit };
}

/** Preview page/chapter ratio and percentage while dragging the HUD progress slider. */
export function previewProgressAtFraction(
  base: ProgressDisplayInput,
  targetFraction: number
): ProgressDisplayResult {
  const clamped = clampFraction(targetFraction);
  const percent = Math.round(clamped * 100);
  const { total, unit } = resolveTotalAndUnit(base);

  const current =
    total > 0 ? (clamped <= 0 ? 1 : Math.min(total, Math.max(1, Math.round(clamped * total)))) : 0;

  const ratioText = total > 0 ? `${current}/${total}` : '';
  const fullText = ratioText ? `${ratioText} · ${percent}%` : `${percent}%`;
  return { current, total, percent, ratioText, fullText, unit };
}

export const FOLIATE_SIZE_PER_LOCATION = 1500;

export interface TocPageNumberInput {
  sectionIndex: number | null;
  sectionTotal: number;
  isPageBased: boolean;
  locationTotal?: number;
  sectionPrefixSize?: number;
  totalSize?: number;
  sectionFraction?: number;
}

/** Compute the starting display page number for a TOC entry on the active progress scale. */
export function computeTocPageNumber(input: TocPageNumberInput): number | null {
  if (typeof input.sectionIndex !== 'number' || !Number.isFinite(input.sectionIndex)) {
    return null;
  }
  const idx = Math.floor(input.sectionIndex);
  if (idx < 0) return null;

  const sectionTotal =
    typeof input.sectionTotal === 'number' && Number.isFinite(input.sectionTotal)
      ? Math.floor(input.sectionTotal)
      : 0;
  if (sectionTotal > 0 && idx >= sectionTotal) {
    return null;
  }

  if (input.isPageBased) {
    if (sectionTotal <= 0) return idx + 1;
    return Math.min(sectionTotal, Math.max(1, idx + 1));
  }

  const hasExplicitLocTotal =
    typeof input.locationTotal === 'number' && Number.isFinite(input.locationTotal) && input.locationTotal > 0;
  const hasValidTotalSize =
    typeof input.totalSize === 'number' && Number.isFinite(input.totalSize) && input.totalSize > 0;

  const locTotal = hasExplicitLocTotal
    ? Math.floor(input.locationTotal!)
    : hasValidTotalSize
      ? Math.ceil(input.totalSize! / FOLIATE_SIZE_PER_LOCATION)
      : 0;

  if (locTotal > 0) {
    if (
      typeof input.sectionPrefixSize === 'number' &&
      Number.isFinite(input.sectionPrefixSize) &&
      input.sectionPrefixSize >= 0 &&
      hasValidTotalSize &&
      Math.ceil(input.totalSize! / FOLIATE_SIZE_PER_LOCATION) === locTotal
    ) {
      const rawLoc = Math.floor(input.sectionPrefixSize / FOLIATE_SIZE_PER_LOCATION);
      return Math.min(locTotal, Math.max(1, rawLoc + 1));
    }
    if (typeof input.sectionFraction === 'number' && Number.isFinite(input.sectionFraction)) {
      const clamped = clampFraction(input.sectionFraction);
      return Math.min(locTotal, Math.max(1, Math.floor(clamped * locTotal) + 1));
    }
  }

  if (sectionTotal > 0) {
    return Math.min(sectionTotal, Math.max(1, idx + 1));
  }

  return null;
}
