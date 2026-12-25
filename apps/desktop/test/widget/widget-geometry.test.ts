import { describe, expect, it } from 'vitest';
import {
  WIDGET_FOLDED_HEIGHT,
  WIDGET_FOLDED_WIDTH,
  WIDGET_HEIGHT,
  WIDGET_WIDTH,
  clampAlpha,
  clampPositionToWorkArea,
  defaultWidgetState,
  normalizeWidgetState,
  revalidateWidgetRect,
  resolveInitialPlacement,
  widgetSize,
  type WidgetDisplay
} from '../../src/main/windows/widget-geometry';

const PRIMARY: WidgetDisplay = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const SECONDARY: WidgetDisplay = { id: 2, workArea: { x: 1920, y: 0, width: 1280, height: 984 } };

describe('widget geometry', () => {
  it('normalizes state and clamps both alpha sliders to 20-100', () => {
    expect(defaultWidgetState()).toMatchObject({
      alpha: 88,
      windowOpacity: 100,
      folded: false,
      privacy: false,
      clickThrough: false,
      alwaysOnTop: true
    });
    expect(normalizeWidgetState(null)).toEqual(defaultWidgetState());
    expect(normalizeWidgetState({ alpha: 5, windowOpacity: 250, folded: true, alwaysOnTop: false })).toEqual({
      alpha: 20,
      windowOpacity: 100,
      folded: true,
      privacy: false,
      clickThrough: false,
      alwaysOnTop: false
    });
    expect(clampAlpha(Number.NaN)).toBe(20);
    expect(clampAlpha(19.4)).toBe(20);
    expect(clampAlpha(100.6)).toBe(100);
    expect(clampAlpha(88.6)).toBe(89);
    expect(widgetSize({ folded: false })).toEqual({ width: WIDGET_WIDTH, height: WIDGET_HEIGHT });
    expect(widgetSize({ folded: true })).toEqual({ width: WIDGET_FOLDED_WIDTH, height: WIDGET_FOLDED_HEIGHT });
    expect([WIDGET_WIDTH, WIDGET_HEIGHT, WIDGET_FOLDED_WIDTH, WIDGET_FOLDED_HEIGHT]).toEqual([340, 460, 180, 48]);
  });

  it('falls back to primary bottom-right with 24/48 margins when no position is stored', () => {
    const placement = resolveInitialPlacement({ folded: false }, [PRIMARY, SECONDARY], PRIMARY.id);
    expect(placement).toEqual({
      x: 1920 - WIDGET_WIDTH - 24,
      y: 1040 - WIDGET_HEIGHT - 48,
      width: WIDGET_WIDTH,
      height: WIDGET_HEIGHT,
      displayId: PRIMARY.id,
      fallback: false
    });
  });

  it('keeps a remembered display and clamps the widget back into its work area', () => {
    const placement = resolveInitialPlacement(
      { x: 3300, y: -200, displayId: SECONDARY.id, folded: false },
      [PRIMARY, SECONDARY],
      PRIMARY.id
    );
    expect(placement).toEqual({
      x: 1920 + 1280 - WIDGET_WIDTH,
      y: 0,
      width: WIDGET_WIDTH,
      height: WIDGET_HEIGHT,
      displayId: SECONDARY.id,
      fallback: false
    });
  });

  it('falls back to primary when the remembered display is disconnected', () => {
    const placement = resolveInitialPlacement(
      { x: 300, y: 200, displayId: 99, folded: true },
      [PRIMARY, SECONDARY],
      PRIMARY.id
    );
    expect(placement).toEqual({
      x: 1920 - WIDGET_FOLDED_WIDTH - 24,
      y: 1040 - WIDGET_FOLDED_HEIGHT - 48,
      width: WIDGET_FOLDED_WIDTH,
      height: WIDGET_FOLDED_HEIGHT,
      displayId: PRIMARY.id,
      fallback: true
    });
  });

  it('revalidates onto an intersecting display and pushes offscreen rects back', () => {
    const moved = resolveInitialPlacement({ x: 1980, y: 120, folded: false }, [PRIMARY, SECONDARY], PRIMARY.id);
    expect(moved).toMatchObject({ x: 1980, y: 120, displayId: SECONDARY.id, fallback: false });

    const revalidated = revalidateWidgetRect(
      { x: 3100, y: 900, width: WIDGET_WIDTH, height: WIDGET_HEIGHT },
      SECONDARY.id,
      [PRIMARY, SECONDARY],
      PRIMARY.id
    );
    expect(revalidated).toMatchObject({
      x: 1920 + 1280 - WIDGET_WIDTH,
      y: 984 - WIDGET_HEIGHT,
      displayId: SECONDARY.id,
      fallback: false
    });

    const clampedRemembered = revalidateWidgetRect(
      { x: 4000, y: 4000, width: WIDGET_WIDTH, height: WIDGET_HEIGHT },
      SECONDARY.id,
      [PRIMARY, SECONDARY],
      SECONDARY.id
    );
    expect(clampedRemembered).toMatchObject({
      x: 1920 + 1280 - WIDGET_WIDTH,
      y: 984 - WIDGET_HEIGHT,
      displayId: SECONDARY.id,
      fallback: false
    });

    const lost = revalidateWidgetRect(
      { x: 400, y: 300, width: WIDGET_WIDTH, height: WIDGET_HEIGHT },
      99,
      [PRIMARY, SECONDARY],
      PRIMARY.id
    );
    expect(lost).toEqual({
      x: 1920 - WIDGET_WIDTH - 24,
      y: 1040 - WIDGET_HEIGHT - 48,
      width: WIDGET_WIDTH,
      height: WIDGET_HEIGHT,
      displayId: PRIMARY.id,
      fallback: true
    });
  });

  it('clamps positions into the nearest work area', () => {
    const clamped = clampPositionToWorkArea(-5000, 99999, WIDGET_WIDTH, WIDGET_HEIGHT, [PRIMARY.workArea]);
    expect(clamped).toEqual({ x: 0, y: 1040 - WIDGET_HEIGHT });
  });
});
