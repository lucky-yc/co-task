import { z } from 'zod';

export const ONBOARDING_SETTINGS_KEY = 'onboarding.state';

export const onboardingStateSchema = z
  .object({
    completed: z.boolean(),
    widgetEnabled: z.boolean(),
    completedAt: z.string().min(1).nullable()
  })
  .strict();
export type OnboardingState = z.infer<typeof onboardingStateSchema>;

export const onboardingCompleteInputSchema = z.object({ widgetEnabled: z.boolean() }).strict();
export type OnboardingCompleteInput = z.infer<typeof onboardingCompleteInputSchema>;
