import { Column, Entity, OneToMany } from "typeorm";
import type { AlertAutoArchive, DeviceTier } from "@escronet/shared";
import { GuardianRelation } from "./guardian-relation.entity";
import { GuardianLink } from "./guardian-link.entity";
import { Alert } from "./alert.entity";
import { BaseEntity } from "./base-entity";

@Entity("users")
export class User extends BaseEntity {
  @Column({ name: "firebase_uid", type: "varchar", length: 144, unique: true, nullable: true })
  firebaseUid!: string | null;

  @Column({ name: "device_id", type: "varchar", length: 128, unique: true, nullable: true })
  deviceId!: string | null;

  @Column({ name: "fcm_token", type: "text", nullable: true })
  fcmToken!: string | null;

  // ── Server-side transcription (opt-in, docs/server-transcription.md) ──
  @Column({ name: "server_transcription_enabled", type: "boolean", default: false })
  serverTranscriptionEnabled!: boolean;

  @Column({ name: "server_transcription_consent_at", type: "timestamptz", nullable: true })
  serverTranscriptionConsentAt!: Date | null;

  @Column({ name: "server_transcription_consent_version", type: "varchar", length: 16, nullable: true })
  serverTranscriptionConsentVersion!: string | null;

  @Column({ name: "device_tier", type: "varchar", length: 8, nullable: true })
  deviceTier!: DeviceTier | null;

  @Column({ name: "device_rtf", type: "real", nullable: true })
  deviceRtf!: number | null;

  // ── Guardian excerpt sharing (separate consent, docs/guardian.md) ──
  /** Guardians see the transcript excerpt of this user's alerts only while this is true. */
  @Column({ name: "guardian_excerpts_enabled", type: "boolean", default: false })
  guardianExcerptsEnabled!: boolean;

  @Column({ name: "guardian_excerpts_consent_at", type: "timestamptz", nullable: true })
  guardianExcerptsConsentAt!: Date | null;

  /** Ended alerts (own and guarded) move to Archived after this age: 1d, 1w or 1m. */
  @Column({ name: "alert_auto_archive", type: "varchar", length: 4, default: "1w" })
  alertAutoArchive!: AlertAutoArchive;

  @OneToMany(() => GuardianRelation, (rel) => rel.user)
  guardians!: GuardianRelation[];

  @OneToMany(() => GuardianRelation, (rel) => rel.guardianUser)
  asGuardianOf!: GuardianRelation[];

  @OneToMany(() => GuardianLink, (link) => link.user)
  guardianLinks!: GuardianLink[];

  @OneToMany(() => Alert, (alert) => alert.user)
  alerts!: Alert[];
}
