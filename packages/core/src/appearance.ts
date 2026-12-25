import { z } from 'zod';

export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export const ACCENTS = ['jade', 'amber', 'ink', 'crimson', 'violet'] as const;
export type Accent = (typeof ACCENTS)[number];

export const appearanceStateSchema = z
  .object({
    mode: z.enum(THEME_MODES),
    accent: z.enum(ACCENTS)
  })
  .strict();

export type AppearanceState = z.infer<typeof appearanceStateSchema>;

export const appearancePatchSchema = z
  .object({
    mode: z.enum(THEME_MODES).optional(),
    accent: z.enum(ACCENTS).optional()
  })
  .strict()
  .refine((patch) => patch.mode !== undefined || patch.accent !== undefined, {
    message: '至少需要提供 mode 或 accent'
  });

export type AppearancePatch = z.infer<typeof appearancePatchSchema>;

export const DEFAULT_APPEARANCE: AppearanceState = { mode: 'system', accent: 'jade' };

export function parseAppearance(raw: unknown): AppearanceState {
  const parsed = appearanceStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_APPEARANCE;
}

export function patchAppearance(current: AppearanceState, patch: AppearancePatch): AppearanceState {
  return appearanceStateSchema.parse({
    mode: patch.mode ?? current.mode,
    accent: patch.accent ?? current.accent
  });
}
