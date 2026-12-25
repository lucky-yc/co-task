import { z } from 'zod';

export const WIDGET_WIDTH = 340;
export const WIDGET_HEIGHT = 460;
export const WIDGET_FOLDED_WIDTH = 180;
export const WIDGET_FOLDED_HEIGHT = 48;
export const WIDGET_MIN_ALPHA = 20;
export const WIDGET_MAX_ALPHA = 100;
export const WIDGET_DEFAULT_ALPHA = 88;
export const WIDGET_DEFAULT_WINDOW_OPACITY = 100;
export const WIDGET_RESTORE_ACCELERATOR = 'CommandOrControl+Alt+P';
export const WIDGET_RESTORE_ACCELERATORS = [WIDGET_RESTORE_ACCELERATOR, 'Alt+Shift+P'] as const;

const widgetStateSchema = z.object({
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  displayId: z.number().int().optional(),
  alpha: z.number().optional(),
  windowOpacity: z.number().optional(),
  folded: z.boolean().optional(),
  privacy: z.boolean().optional(),
  clickThrough: z.boolean().optional(),
  alwaysOnTop: z.boolean().optional()
});

export interface WidgetState {
  x?: number;
  y?: number;
  displayId?: number;
  alpha: number;
  windowOpacity: number;
  folded: boolean;
  privacy: boolean;
  clickThrough: boolean;
  alwaysOnTop: boolean;
}

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WidgetDisplay {
  id: number;
  workArea: DisplayWorkArea;
}

export interface WidgetRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WidgetPlacement extends WidgetRect {
  displayId: number | null;
  fallback: boolean;
}

export interface WidgetStateStore {
  load(): unknown;
  save(state: WidgetState): void;
}

export function defaultWidgetState(): WidgetState {
  return {
    alpha: WIDGET_DEFAULT_ALPHA,
    windowOpacity: WIDGET_DEFAULT_WINDOW_OPACITY,
    folded: false,
    privacy: false,
    clickThrough: false,
    alwaysOnTop: true
  };
}

export function clampAlpha(alpha: number): number {
  if (!Number.isFinite(alpha)) return WIDGET_MIN_ALPHA;
  return Math.min(WIDGET_MAX_ALPHA, Math.max(WIDGET_MIN_ALPHA, Math.round(alpha)));
}

export function normalizeWidgetState(raw: unknown): WidgetState {
  const parsed = widgetStateSchema.safeParse(raw);
  if (!parsed.success) return defaultWidgetState();
  const data = parsed.data;
  return {
    ...(data.x !== undefined ? { x: data.x } : {}),
    ...(data.y !== undefined ? { y: data.y } : {}),
    ...(data.displayId !== undefined ? { displayId: data.displayId } : {}),
    alpha: clampAlpha(data.alpha ?? WIDGET_DEFAULT_ALPHA),
    windowOpacity: clampAlpha(data.windowOpacity ?? WIDGET_DEFAULT_WINDOW_OPACITY),
    folded: data.folded ?? false,
    privacy: data.privacy ?? false,
    clickThrough: data.clickThrough ?? false,
    alwaysOnTop: data.alwaysOnTop ?? true
  };
}

export function widgetSize(state: Pick<WidgetState, 'folded'>): { width: number; height: number } {
  return state.folded
    ? { width: WIDGET_FOLDED_WIDTH, height: WIDGET_FOLDED_HEIGHT }
    : { width: WIDGET_WIDTH, height: WIDGET_HEIGHT };
}

export function clampPositionToWorkArea(
  x: number,
  y: number,
  width: number,
  height: number,
  workAreas: DisplayWorkArea[]
): { x: number; y: number } {
  if (workAreas.length === 0) return { x, y };
  let best = workAreas[0] as DisplayWorkArea;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const area of workAreas) {
    const cx = Math.max(area.x, Math.min(x, area.x + area.width));
    const cy = Math.max(area.y, Math.min(y, area.y + area.height));
    const dist = (cx - x) ** 2 + (cy - y) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      best = area;
    }
  }
  return clampToWorkArea(x, y, width, height, best);
}

function clampToWorkArea(
  x: number,
  y: number,
  width: number,
  height: number,
  area: DisplayWorkArea
): { x: number; y: number } {
  const maxX = area.x + Math.max(0, area.width - width);
  const maxY = area.y + Math.max(0, area.height - height);
  return {
    x: Math.min(Math.max(x, area.x), maxX),
    y: Math.min(Math.max(y, area.y), maxY)
  };
}

function rectsIntersect(a: WidgetRect, b: DisplayWorkArea): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function pickPrimary(displays: WidgetDisplay[], primaryDisplayId?: number): WidgetDisplay | null {
  if (displays.length === 0) return null;
  return (
    (primaryDisplayId !== undefined ? displays.find((display) => display.id === primaryDisplayId) : undefined) ??
    displays[0] ??
    null
  );
}

function defaultPrimaryPlacement(rect: WidgetRect, primary: WidgetDisplay): WidgetPlacement {
  const clamped = clampToWorkArea(
    primary.workArea.x + primary.workArea.width - rect.width - 24,
    primary.workArea.y + primary.workArea.height - rect.height - 48,
    rect.width,
    rect.height,
    primary.workArea
  );
  return {
    ...clamped,
    width: rect.width,
    height: rect.height,
    displayId: primary.id,
    fallback: true
  };
}

export function resolveInitialPlacement(
  state: Pick<WidgetState, 'x' | 'y' | 'displayId' | 'folded'>,
  displays: WidgetDisplay[],
  primaryDisplayId?: number
): WidgetPlacement {
  const size = widgetSize(state);
  const primary = pickPrimary(displays, primaryDisplayId);
  if (!primary) {
    return {
      x: state.x ?? 0,
      y: state.y ?? 0,
      width: size.width,
      height: size.height,
      displayId: state.displayId ?? null,
      fallback: true
    };
  }

  if (state.x !== undefined && state.y !== undefined) {
    const savedDisplayId = state.displayId;
    if (savedDisplayId !== undefined) {
      const remembered = displays.find((display) => display.id === savedDisplayId);
      if (!remembered) {
        return defaultPrimaryPlacement({ x: 0, y: 0, width: size.width, height: size.height }, primary);
      }
      const clamped = clampToWorkArea(state.x, state.y, size.width, size.height, remembered.workArea);
      return { ...clamped, width: size.width, height: size.height, displayId: remembered.id, fallback: false };
    }
    const rect = { x: state.x, y: state.y, width: size.width, height: size.height };
    const matching = displays.find((display) => rectsIntersect(rect, display.workArea));
    if (matching) {
      const clamped = clampToWorkArea(state.x, state.y, size.width, size.height, matching.workArea);
      return { ...clamped, width: size.width, height: size.height, displayId: matching.id, fallback: false };
    }
    return defaultPrimaryPlacement({ x: 0, y: 0, width: size.width, height: size.height }, primary);
  }

  const placement = defaultPrimaryPlacement({ x: 0, y: 0, width: size.width, height: size.height }, primary);
  return { ...placement, fallback: false };
}

export function revalidateWidgetRect(
  rect: WidgetRect,
  displayId: number | null | undefined,
  displays: WidgetDisplay[],
  primaryDisplayId?: number
): WidgetPlacement {
  const primary = pickPrimary(displays, primaryDisplayId);
  if (!primary) {
    return { ...rect, displayId: displayId ?? null, fallback: true };
  }
  if (displayId !== null && displayId !== undefined) {
    const remembered = displays.find((display) => display.id === displayId);
    if (!remembered) {
      return defaultPrimaryPlacement(rect, primary);
    }
    const clamped = clampToWorkArea(rect.x, rect.y, rect.width, rect.height, remembered.workArea);
    return { ...clamped, width: rect.width, height: rect.height, displayId: remembered.id, fallback: false };
  }
  const matching = displays.find((display) => rectsIntersect(rect, display.workArea));
  if (matching) {
    const clamped = clampToWorkArea(rect.x, rect.y, rect.width, rect.height, matching.workArea);
    return { ...clamped, width: rect.width, height: rect.height, displayId: matching.id, fallback: false };
  }
  return defaultPrimaryPlacement(rect, primary);
}
