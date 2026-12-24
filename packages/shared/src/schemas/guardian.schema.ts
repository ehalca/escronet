import { z } from "zod";

export const GuardianRecordSchema = z.object({
  id: z.string().uuid(),
  /** Name the protected USER gave to this guardian */
  userLabel: z.string().nullable(),
  /** Name the GUARDIAN gave to the user they protect */
  guardianLabel: z.string().nullable(),
  guardianUserId: z.string().uuid(),
  createdAt: z.string().datetime(),
});

export const ListGuardiansResponseSchema = z.object({
  guardians: z.array(GuardianRecordSchema),
});

export const GuardedUserSchema = z.object({
  id: z.string().uuid(),
  userLabel: z.string().nullable(),
  guardianLabel: z.string().nullable(),
  userId: z.string().uuid(),
  createdAt: z.string().datetime(),
});

export const ListGuardedUsersResponseSchema = z.object({
  guardedUsers: z.array(GuardedUserSchema),
});

export const UpdateLabelInputSchema = z.object({
  label: z.string().min(1).max(100),
});

/**
 * Whether guardians may see the transcript excerpt of the user's alerts. Separate from
 * any other consent; off by default. Guardians always see risk level and category.
 */
export const GuardianSharingSettingsSchema = z.object({
  shareExcerpts: z.boolean(),
  consentAt: z.string().datetime().nullable(),
});

export const UpdateGuardianSharingInputSchema = z.object({
  shareExcerpts: z.boolean(),
});

export type GuardianSharingSettings = z.infer<typeof GuardianSharingSettingsSchema>;
export type UpdateGuardianSharingInput = z.infer<typeof UpdateGuardianSharingInputSchema>;
export type GuardianRecord = z.infer<typeof GuardianRecordSchema>;
export type ListGuardiansResponse = z.infer<typeof ListGuardiansResponseSchema>;
export type GuardedUser = z.infer<typeof GuardedUserSchema>;
export type ListGuardedUsersResponse = z.infer<typeof ListGuardedUsersResponseSchema>;
export type UpdateLabelInput = z.infer<typeof UpdateLabelInputSchema>;
