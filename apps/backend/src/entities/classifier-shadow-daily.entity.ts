import { Column, Entity, Unique } from "typeorm";
import { BaseEntity } from "./base-entity";

/**
 * Daily counts comparing the shadow scam classifier with the regex analyzer, one row per
 * day (of the call) and classifier model. Anonymous: no user, session or caller. Filled by
 * TranscriptionMaintenanceService from sessions as they reach retention and are deleted,
 * so the comparison outlives the 24 h session retention.
 * See docs/server-transcription.md#scam-classifier-shadow-mode.
 */
@Entity("classifier_shadow_daily")
@Unique("UQ_classifier_shadow_daily_day_model", ["day", "model"])
export class ClassifierShadowDaily extends BaseEntity {
  @Column({ name: "day", type: "date" })
  day!: string;

  @Column({ name: "model", type: "varchar", length: 32 })
  model!: string;

  /** Score at or above which a session counts as a classifier hit. */
  @Column({ name: "threshold", type: "real" })
  threshold!: number;

  /** Sessions with at least one scored chunk. */
  @Column({ name: "sessions", type: "integer", default: 0 })
  sessions!: number;

  @Column({ name: "both_hits", type: "integer", default: 0 })
  bothHits!: number;

  @Column({ name: "regex_only", type: "integer", default: 0 })
  regexOnly!: number;

  @Column({ name: "classifier_only", type: "integer", default: 0 })
  classifierOnly!: number;

  /** Both hit, and the classifier did so on an earlier chunk than the regex. */
  @Column({ name: "classifier_earlier", type: "integer", default: 0 })
  classifierEarlier!: number;

  @Column({ name: "chunks", type: "integer", default: 0 })
  chunks!: number;
}
