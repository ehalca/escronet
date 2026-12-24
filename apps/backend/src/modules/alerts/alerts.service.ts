import { Injectable, Logger, NotFoundException, OnModuleDestroy } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { In, LessThan, QueryFailedError, Repository } from "typeorm";
import { Alert } from "../../entities/alert.entity";
import { AlertNotification } from "../../entities/alert-notification.entity";
import { GuardianRelation } from "../../entities/guardian-relation.entity";
import { User } from "../../entities/user.entity";
import { Report } from "../../entities/report.entity";
import { GuardianEventsGateway } from "../../gateway/guardian-events.gateway";
import { FirebaseMessagingService } from "../firebase/firebase-messaging.service";
import { riskLevelRank } from "@escronet/shared";
import type {
  CreateAlertInput,
  UpdateAlertRiskInput,
  CreateAlertResponse,
  AlertRecord,
  AlertNotificationRecord,
  ListMyAlertsResponse,
  ListAlertNotificationsResponse,
  ArchiveAlertsInput,
  ArchiveAlertsResponse,
  AlertArchiveSettings,
} from "@escronet/shared";

const INITIAL_RETRY_MS = 30_000;
const MIN_RETRY_MS = 10_000;
const RETRY_DECAY = 0.7;
// Calls longer than this are certainly over — the hang event was just never received.
const STALE_ALERT_TTL_MS = 4 * 60 * 60 * 1_000; // 4 hours
/** Alerts (with their reports and guardian notifications, by cascade) are deleted after this. The privacy policy promises it. */
const ALERT_RETENTION_MONTHS = 12;

@Injectable()
export class AlertsService implements OnModuleDestroy {
  private readonly logger = new Logger(AlertsService.name);

  // notificationId → active retry timer
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();
  // alertId → Set of notificationIds (for bulk cancel on "hung")
  private readonly alertRetryIndex = new Map<string, Set<string>>();

  constructor(
    @InjectRepository(Alert)
    private readonly alertRepo: Repository<Alert>,
    @InjectRepository(AlertNotification)
    private readonly notificationRepo: Repository<AlertNotification>,
    @InjectRepository(GuardianRelation)
    private readonly relationRepo: Repository<GuardianRelation>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Report)
    private readonly reportRepo: Repository<Report>,
    private readonly messaging: FirebaseMessagingService,
    private readonly gateway: GuardianEventsGateway,
  ) {}

  onModuleDestroy() {
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    this.alertRetryIndex.clear();
  }

  // ── Stale alert expiry ──────────────────────────────────────────────────────

  @Cron(CronExpression.EVERY_5_MINUTES)
  async expireStaleAlerts(): Promise<void> {
    const cutoff = new Date(Date.now() - STALE_ALERT_TTL_MS);
    const stale = await this.alertRepo.find({
      where: { status: "active", detectedAt: LessThan(cutoff) },
      select: ["id", "userId"],
    });
    if (stale.length === 0) return;
    this.logger.log(`[expireStaleAlerts] closing ${stale.length} alert(s) older than ${cutoff.toISOString()}`);
    await Promise.allSettled(
      stale.map((a) => this.updateAlertStatus(a.id, a.userId, "hung")),
    );
  }

  // ── Retention ───────────────────────────────────────────────────────────────

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async deleteExpiredAlerts(): Promise<void> {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - ALERT_RETENTION_MONTHS);
    const { affected } = await this.alertRepo.delete({ detectedAt: LessThan(cutoff) });
    if (affected) this.logger.log(`[deleteExpiredAlerts] deleted ${affected} alert(s) detected before ${cutoff.toISOString()}`);
  }

  // ── Archive ─────────────────────────────────────────────────────────────────

  /**
   * Moves ended alerts to Archived once they are older than the owner's setting
   * (users.alert_auto_archive): the protected user's alerts by the protected user's
   * setting, each guardian's notifications by that guardian's. The age counts from the
   * last restore if there was one, so a restored alert stays out for a full period.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async autoArchive(): Promise<void> {
    const age = `CASE u.alert_auto_archive WHEN '1d' THEN interval '1 day' WHEN '1m' THEN interval '1 month' ELSE interval '7 days' END`;
    const [, alerts]: [unknown, number] = await this.alertRepo.query(
      `UPDATE alerts a SET archived_at = now()
       FROM users u
       WHERE a.user_id = u.id AND a.archived_at IS NULL AND a.status <> 'active'
         AND greatest(a.detected_at, coalesce(a.unarchived_at, a.detected_at)) < now() - ${age}`,
    );
    const [, notifications]: [unknown, number] = await this.notificationRepo.query(
      `UPDATE alert_notifications n SET archived_at = now()
       FROM alerts a, users u
       WHERE n.alert_id = a.id AND n.guardian_user_id = u.id
         AND n.archived_at IS NULL AND a.status <> 'active'
         AND greatest(a.detected_at, coalesce(n.unarchived_at, a.detected_at)) < now() - ${age}`,
    );
    if (alerts || notifications) {
      this.logger.log(`[autoArchive] archived ${alerts} alert(s) and ${notifications} guardian notification(s)`);
    }
  }

  /** Archives or restores the user's own alerts. An alert whose call is still going stays. */
  async archiveMyAlerts(userId: string, input: ArchiveAlertsInput): Promise<ArchiveAlertsResponse> {
    const [, updated]: [unknown, number] = input.archived
      ? await this.alertRepo.query(
          `UPDATE alerts SET archived_at = now()
           WHERE user_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NULL AND status <> 'active'`,
          [userId, input.ids],
        )
      : await this.alertRepo.query(
          `UPDATE alerts SET archived_at = NULL, unarchived_at = now()
           WHERE user_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NOT NULL`,
          [userId, input.ids],
        );
    this.logger.log(`[archiveMyAlerts] user=${userId} archived=${input.archived} updated=${updated}/${input.ids.length}`);
    return { updated };
  }

  /** Archives or restores the guardian's notifications. One whose call is still going stays. */
  async archiveNotifications(guardianUserId: string, input: ArchiveAlertsInput): Promise<ArchiveAlertsResponse> {
    const [, updated]: [unknown, number] = input.archived
      ? await this.notificationRepo.query(
          `UPDATE alert_notifications n SET archived_at = now()
           FROM alerts a
           WHERE n.alert_id = a.id AND n.guardian_user_id = $1 AND n.id = ANY($2::uuid[])
             AND n.archived_at IS NULL AND a.status <> 'active'`,
          [guardianUserId, input.ids],
        )
      : await this.notificationRepo.query(
          `UPDATE alert_notifications SET archived_at = NULL, unarchived_at = now()
           WHERE guardian_user_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NOT NULL`,
          [guardianUserId, input.ids],
        );
    this.logger.log(`[archiveNotifications] guardian=${guardianUserId} archived=${input.archived} updated=${updated}/${input.ids.length}`);
    return { updated };
  }

  async getArchiveSettings(userId: string): Promise<AlertArchiveSettings> {
    const user = await this.userRepo.findOne({ where: { id: userId }, select: ["id", "alertAutoArchive"] });
    if (!user) throw new NotFoundException("User not found");
    return { autoArchiveAfter: user.alertAutoArchive };
  }

  async updateArchiveSettings(userId: string, input: AlertArchiveSettings): Promise<AlertArchiveSettings> {
    await this.userRepo.update({ id: userId }, { alertAutoArchive: input.autoArchiveAfter });
    return { autoArchiveAfter: input.autoArchiveAfter };
  }

  async createAlert(userId: string, input: CreateAlertInput): Promise<CreateAlertResponse> {
    this.logger.log(
      `[createAlert] user=${userId} callerHash=${input.callerHash} riskLevel=${input.riskLevel} duration=${input.callDuration ?? "?"} detectedAt=${input.detectedAt}`,
    );

    // Idempotent per call: the phone's threshold handler and server-side transcription
    // may both create the alert for the same callSessionId.
    if (input.callSessionId) {
      const existing = await this.alertRepo.findOne({
        where: { callSessionId: input.callSessionId, userId },
        select: ["id"],
      });
      if (existing) {
        this.logger.log(`[createAlert] callSession=${input.callSessionId} already has alert ${existing.id}`);
        return { alertId: existing.id, notificationsDispatched: 0 };
      }
    }

    const alert = this.alertRepo.create({
      userId,
      callerHash: input.callerHash,
      riskLevel: input.riskLevel,
      score: input.score ?? null,
      transcriptSnippet: input.transcriptSnippet ?? null,
      category: input.category ?? null,
      callDuration: input.callDuration ?? null,
      callStartedAt: input.callStartedAt ? new Date(input.callStartedAt) : null,
      detectedAt: new Date(input.detectedAt),
      status: "active",
      callSessionId: input.callSessionId ?? null,
    });
    try {
      await this.alertRepo.save(alert);
    } catch (err) {
      // Lost a race with a concurrent create for the same call (unique call_session_id).
      if (input.callSessionId && err instanceof QueryFailedError && (err.driverError as { code?: string })?.code === "23505") {
        const existing = await this.alertRepo.findOneOrFail({
          where: { callSessionId: input.callSessionId, userId },
          select: ["id"],
        });
        return { alertId: existing.id, notificationsDispatched: 0 };
      }
      throw err;
    }
    this.logger.log(`[createAlert] alert saved id=${alert.id}`);

    const relations = await this.relationRepo.find({ where: { userId } });
    this.logger.log(`[createAlert] guardian relations found: ${relations.length}`);

    if (relations.length === 0) {
      this.logger.warn(`[createAlert] user=${userId} has no guardians — no push sent`);
      return { alertId: alert.id, notificationsDispatched: 0 };
    }

    const guardianIds = relations.map((r) => r.guardianUserId);
    const labelByGuardian = new Map<string, string>(
      relations.map((r) => [r.guardianUserId, r.guardianLabel ?? ""]),
    );
    const guardians = await this.userRepo.findBy({ id: In(guardianIds) });
    this.logger.log(
      `[createAlert] loaded ${guardians.length} guardian(s): ` +
        guardians
          .map((g) => `${g.id}(fcm=${g.fcmToken ? g.fcmToken.slice(0, 12) + "…" : "null"})`)
          .join(", "),
    );

    let dispatched = 0;
    const retryEntries: Array<{ notificationId: string; guardianId: string; guardianLabel: string }> = [];

    await Promise.all(
      guardians.map(async (guardian) => {
        const notification = this.notificationRepo.create({
          alertId: alert.id,
          guardianUserId: guardian.id,
          fcmTokenSnapshot: guardian.fcmToken,
          delivered: false,
          deliveredAt: null,
          seen: false,
          seenAt: null,
        });
        await this.notificationRepo.save(notification);

        if (!guardian.fcmToken) {
          this.logger.warn(`[createAlert] guardian=${guardian.id} has no fcmToken — skipping push`);
          retryEntries.push({ notificationId: notification.id, guardianId: guardian.id, guardianLabel: labelByGuardian.get(guardian.id) ?? "" });
          return;
        }

        try {
          await this.messaging.sendToDevice(guardian.fcmToken, {
            data: {
              type: "alert_created",
              alertId: alert.id,
              notificationId: notification.id,
              riskLevel: String(alert.riskLevel),
              protectedUserLabel: labelByGuardian.get(guardian.id) ?? "",
            },
          });
          notification.delivered = true;
          notification.deliveredAt = new Date();
          await this.notificationRepo.save(notification);
          dispatched++;
          this.logger.log(`[createAlert] push delivered to guardian=${guardian.id}`);
        } catch (err) {
          this.logger.warn(`[createAlert] FCM failed for guardian=${guardian.id}: ${String(err)}`);
        }

        retryEntries.push({ notificationId: notification.id, guardianId: guardian.id, guardianLabel: labelByGuardian.get(guardian.id) ?? "" });
      }),
    );

    if (retryEntries.length > 0) {
      this.startRetryLoop(alert.id, retryEntries);
    }

    this.logger.log(`[createAlert] done — alertId=${alert.id} dispatched=${dispatched}/${guardians.length}`);
    return { alertId: alert.id, notificationsDispatched: dispatched };
  }

  // ── Retry loop ──────────────────────────────────────────────────────────────

  private startRetryLoop(
    alertId: string,
    entries: Array<{ notificationId: string; guardianId: string; guardianLabel: string }>,
  ): void {
    const ids = new Set(entries.map((e) => e.notificationId));
    this.alertRetryIndex.set(alertId, ids);
    for (const { notificationId, guardianId, guardianLabel } of entries) {
      this.scheduleRetry(alertId, notificationId, guardianId, guardianLabel, INITIAL_RETRY_MS);
    }
    this.logger.log(`[retry] loop started alertId=${alertId} guardians=${entries.length} initialInterval=${INITIAL_RETRY_MS}ms`);
  }

  private scheduleRetry(
    alertId: string,
    notificationId: string,
    guardianId: string,
    guardianLabel: string,
    intervalMs: number,
  ): void {
    const timer = setTimeout(() => {
      void this.executeRetry(alertId, notificationId, guardianId, guardianLabel, intervalMs);
    }, intervalMs);
    this.retryTimers.set(notificationId, timer);
  }

  private async executeRetry(
    alertId: string,
    notificationId: string,
    guardianId: string,
    guardianLabel: string,
    currentInterval: number,
  ): Promise<void> {
    this.retryTimers.delete(notificationId);

    const alert = await this.alertRepo.findOneBy({ id: alertId });
    if (!alert || alert.status === "hung") {
      this.logger.log(`[retry] alertId=${alertId} is hung or gone — stopping all retries`);
      this.cancelAllRetries(alertId);
      return;
    }

    const notif = await this.notificationRepo.findOneBy({ id: notificationId });
    if (!notif || notif.seen) {
      this.logger.log(`[retry] notif=${notificationId} already seen — stopping`);
      this.removeFromIndex(alertId, notificationId);
      return;
    }

    const guardian = await this.userRepo.findOneBy({ id: guardianId });
    if (guardian?.fcmToken) {
      try {
        await this.messaging.sendToDevice(guardian.fcmToken, {
          data: {
            type: "alert_retry",
            alertId,
            notificationId,
            riskLevel: String(alert.riskLevel),
            protectedUserLabel: guardianLabel,
          },
        });
        this.logger.log(`[retry] push sent to guardian=${guardianId} interval=${currentInterval}ms`);
      } catch (err) {
        this.logger.warn(`[retry] FCM failed guardian=${guardianId}: ${String(err)}`);
      }
    }

    const nextInterval = Math.max(MIN_RETRY_MS, Math.round(currentInterval * RETRY_DECAY));
    this.scheduleRetry(alertId, notificationId, guardianId, guardianLabel, nextInterval);
    this.logger.log(`[retry] next retry for notif=${notificationId} in ${nextInterval}ms`);
  }

  private cancelAllRetries(alertId: string): void {
    const ids = this.alertRetryIndex.get(alertId);
    if (!ids) return;
    for (const nid of ids) {
      const timer = this.retryTimers.get(nid);
      if (timer) {
        clearTimeout(timer);
        this.retryTimers.delete(nid);
      }
    }
    this.alertRetryIndex.delete(alertId);
    this.logger.log(`[retry] cancelled all retries for alertId=${alertId}`);
  }

  private removeFromIndex(alertId: string, notificationId: string): void {
    const ids = this.alertRetryIndex.get(alertId);
    if (ids) {
      ids.delete(notificationId);
      if (ids.size === 0) this.alertRetryIndex.delete(alertId);
    }
    const timer = this.retryTimers.get(notificationId);
    if (timer) {
      clearTimeout(timer);
      this.retryTimers.delete(notificationId);
    }
  }

  // ── Risk update ─────────────────────────────────────────────────────────────

  async updateAlertRisk(alertId: string, userId: string, input: UpdateAlertRiskInput): Promise<void> {
    const alert = await this.alertRepo.findOneBy({ id: alertId, userId });
    if (!alert) throw new NotFoundException("Alert not found");
    const { riskLevel } = input;

    // Risk only moves up during a call. A same-or-lower level never downgrades the
    // alert and never re-notifies guardians; it may only fill in evidence fields that
    // are still empty (e.g. a transcript match arriving after an OTP-SMS escalation).
    if (riskLevelRank(riskLevel) <= riskLevelRank(alert.riskLevel)) {
      let filled = false;
      if (alert.category == null && input.category != null) { alert.category = input.category; filled = true; }
      if (alert.score == null && input.score != null) { alert.score = input.score; filled = true; }
      if (alert.transcriptSnippet == null && input.transcriptSnippet != null) {
        alert.transcriptSnippet = input.transcriptSnippet;
        filled = true;
      }
      if (filled) await this.alertRepo.save(alert);
      this.logger.log(
        `[updateAlertRisk] alertId=${alertId} ignored ${riskLevel} (current=${alert.riskLevel})${filled ? ", evidence filled" : ""}`,
      );
      return;
    }

    alert.riskLevel = riskLevel as Alert["riskLevel"];
    if (input.category != null) alert.category = input.category;
    if (input.score != null) alert.score = input.score;
    if (input.transcriptSnippet != null) alert.transcriptSnippet = input.transcriptSnippet;
    await this.alertRepo.save(alert);
    this.logger.log(`[updateAlertRisk] alertId=${alertId} riskLevel=${riskLevel} category=${alert.category ?? "-"}`);

    const notifications = await this.notificationRepo.findBy({ alertId });
    if (notifications.length === 0) return;

    const guardianIds = notifications.map((n) => n.guardianUserId);
    const guardians = await this.userRepo.findBy({ id: In(guardianIds) });

    const relations = await this.relationRepo.find({ where: { userId, guardianUserId: In(guardianIds) } });
    const labelByGuardian = new Map<string, string>(relations.map((r) => [r.guardianUserId, r.guardianLabel ?? ""]));

    await Promise.all(
      guardians.map(async (guardian) => {
        if (!guardian.fcmToken) return;
        try {
          await this.messaging.sendToDevice(guardian.fcmToken, {
            data: {
              type: "risk_escalated",
              alertId,
              riskLevel,
              protectedUserLabel: labelByGuardian.get(guardian.id) ?? "",
            },
          });
        } catch (err) {
          this.logger.warn(`[updateAlertRisk] FCM failed for guardian=${guardian.id}: ${String(err)}`);
        }
      }),
    );

    this.gateway.notifyAlertRiskChanged(guardianIds, alertId, riskLevel);
    this.logger.log(`[updateAlertRisk] WS + FCM notified ${guardianIds.length} guardian(s)`);
  }

  // ── Status update ───────────────────────────────────────────────────────────

  async updateAlertStatus(alertId: string, userId: string, status: string): Promise<void> {
    const alert = await this.alertRepo.findOneBy({ id: alertId, userId });
    if (!alert) throw new NotFoundException("Alert not found");
    alert.status = status;
    if (status === "hung") alert.hungAt = new Date();
    await this.alertRepo.save(alert);
    this.logger.log(`[updateAlertStatus] alertId=${alertId} status=${status}`);
    if (status === "hung") {
      this.cancelAllRetries(alertId);
      const notifications = await this.notificationRepo.findBy({ alertId });
      const guardianIds = notifications.map((n) => n.guardianUserId);
      if (guardianIds.length > 0) {
        this.gateway.notifyAlertStatusChanged(guardianIds, alertId, status);
        this.logger.log(`[updateAlertStatus] WS notified ${guardianIds.length} guardian(s) alert=${alertId} status=hung`);
      }
    }
  }

  // ── Existing read methods ───────────────────────────────────────────────────

  async listMyAlerts(userId: string): Promise<ListMyAlertsResponse> {
    const alerts = await this.alertRepo.find({ where: { userId }, order: { detectedAt: "DESC" } });
    if (alerts.length === 0) return { alerts: [] };

    const alertIds = alerts.map((a) => a.id);
    const myReports = await this.reportRepo.find({
      where: { alertId: In(alertIds), reporterId: userId },
      select: ["id", "alertId", "type"],
    });
    const reportByAlertId = new Map(myReports.map((r) => [r.alertId, r]));

    return {
      alerts: alerts.map((a) => {
        const report = reportByAlertId.get(a.id) ?? null;
        return {
          ...this.toAlertRecord(a),
          myReport: report ? { id: report.id, type: report.type } : null,
        };
      }),
    };
  }

  async listGuardianNotifications(guardianUserId: string): Promise<ListAlertNotificationsResponse> {
    const notifications = await this.notificationRepo.find({
      where: { guardianUserId },
      relations: { alert: true },
      order: { createdAt: "DESC" },
    });

    if (notifications.length === 0) return { notifications: [] };

    const protectedUserIds = [...new Set(notifications.map((n) => n.alert.userId))];
    const relations = await this.relationRepo.find({
      where: { guardianUserId, userId: In(protectedUserIds) },
    });
    const labelMap = new Map<string, string | null>(
      relations.map((r) => [r.userId, r.guardianLabel]),
    );
    // Excerpts are shown to guardians only while the protected user allows it (separate
    // consent). Checked at read time, so turning it off hides past excerpts too.
    const sharingUsers = await this.userRepo.find({
      where: { id: In(protectedUserIds), guardianExcerptsEnabled: true },
      select: ["id"],
    });
    const sharesExcerpts = new Set(sharingUsers.map((u) => u.id));

    const alertIds = notifications.map((n) => n.alertId);
    const myReports = await this.reportRepo.find({
      where: { alertId: In(alertIds), reporterId: guardianUserId },
      select: ["id", "alertId", "type"],
    });
    const reportByAlertId = new Map(myReports.map((r) => [r.alertId, r]));

    return {
      notifications: notifications.map((n) => {
        const report = reportByAlertId.get(n.alertId) ?? null;
        return {
          id: n.id,
          alertId: n.alertId,
          guardianUserId: n.guardianUserId,
          delivered: n.delivered,
          deliveredAt: n.deliveredAt?.toISOString() ?? null,
          seen: n.seen,
          seenAt: n.seenAt?.toISOString() ?? null,
          archivedAt: n.archivedAt?.toISOString() ?? null,
          createdAt: n.createdAt.toISOString(),
          updatedAt: n.updatedAt.toISOString(),
          alert: {
            riskLevel: n.alert.riskLevel,
            callerHash: n.alert.callerHash,
            callDuration: n.alert.callDuration,
            callStartedAt: n.alert.callStartedAt?.toISOString() ?? null,
            detectedAt: n.alert.detectedAt.toISOString(),
            transcriptSnippet: sharesExcerpts.has(n.alert.userId) ? n.alert.transcriptSnippet : null,
            category: n.alert.category,
            score: n.alert.score,
            status: (n.alert.status ?? "active") as "active" | "hung",
            hungAt: n.alert.hungAt?.toISOString() ?? null,
          },
          protectedUserId: n.alert.userId,
          protectedUserLabel: labelMap.get(n.alert.userId) ?? null,
          myReport: report ? { id: report.id, type: report.type } : null,
        };
      }),
    };
  }

  async markSeen(notificationId: string, guardianUserId: string): Promise<void> {
    const notification = await this.notificationRepo.findOne({
      where: { id: notificationId, guardianUserId },
    });
    if (!notification) throw new NotFoundException("Notification not found");
    if (notification.seen) return;
    notification.seen = true;
    notification.seenAt = new Date();
    await this.notificationRepo.save(notification);
    this.logger.log(`[markSeen] notification=${notificationId} marked seen by guardian=${guardianUserId}`);
    // Retry loop will self-terminate on next tick when it reads seen=true
  }

  private toAlertRecord(a: Alert): AlertRecord {
    return {
      id: a.id,
      userId: a.userId,
      callerHash: a.callerHash,
      riskLevel: a.riskLevel,
      score: a.score,
      transcriptSnippet: a.transcriptSnippet,
      category: a.category,
      callDuration: a.callDuration,
      callStartedAt: a.callStartedAt?.toISOString() ?? null,
      detectedAt: a.detectedAt.toISOString(),
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
      status: (a.status ?? "active") as "active" | "hung",
      hungAt: a.hungAt?.toISOString() ?? null,
      archivedAt: a.archivedAt?.toISOString() ?? null,
      myReport: null,
    };
  }
}
