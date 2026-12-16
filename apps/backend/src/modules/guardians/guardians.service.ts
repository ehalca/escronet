import { ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { GuardianRelation } from "../../entities/guardian-relation.entity";
import { User } from "../../entities/user.entity";
import { GuardianEventsGateway } from "../../gateway/guardian-events.gateway";
import type {
  GuardianRecord,
  GuardedUser,
  GuardianSharingSettings,
  UpdateGuardianSharingInput,
} from "@escronet/shared";

@Injectable()
export class GuardiansService {
  private readonly logger = new Logger(GuardiansService.name);

  constructor(
    @InjectRepository(GuardianRelation)
    private readonly relationRepo: Repository<GuardianRelation>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly events: GuardianEventsGateway,
  ) {}

  async getSharing(userId: string): Promise<GuardianSharingSettings> {
    const user = await this.userRepo.findOneByOrFail({ id: userId });
    return {
      shareExcerpts: user.guardianExcerptsEnabled,
      consentAt: user.guardianExcerptsConsentAt?.toISOString() ?? null,
    };
  }

  /**
   * Turning it on records the consent time; turning it off takes effect for every alert,
   * past ones included, because excerpts are filtered when guardians read them
   * (AlertsService.listGuardianNotifications).
   */
  async updateSharing(userId: string, input: UpdateGuardianSharingInput): Promise<GuardianSharingSettings> {
    await this.userRepo.update(
      { id: userId },
      input.shareExcerpts
        ? { guardianExcerptsEnabled: true, guardianExcerptsConsentAt: new Date() }
        : { guardianExcerptsEnabled: false },
    );
    this.logger.log(`[updateSharing] user=${userId} shareExcerpts=${input.shareExcerpts}`);
    return this.getSharing(userId);
  }

  async listGuardians(userId: string): Promise<{ guardians: GuardianRecord[] }> {
    const rows = await this.relationRepo.find({
      where: { userId },
      order: { createdAt: "ASC" },
    });
    this.logger.log(`[listGuardians] user=${userId} count=${rows.length}`);
    return {
      guardians: rows.map((r) => ({
        id: r.id,
        userLabel: r.userLabel,
        guardianLabel: r.guardianLabel,
        guardianUserId: r.guardianUserId,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async listGuardedUsers(guardianUserId: string): Promise<{ guardedUsers: GuardedUser[] }> {
    const rows = await this.relationRepo.find({
      where: { guardianUserId },
      order: { createdAt: "ASC" },
    });
    this.logger.log(`[listGuardedUsers] guardian=${guardianUserId} count=${rows.length}`);
    return {
      guardedUsers: rows.map((r) => ({
        id: r.id,
        userLabel: r.userLabel,
        guardianLabel: r.guardianLabel,
        userId: r.userId,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async updateLabel(requesterId: string, relationId: string, label: string): Promise<void> {
    const relation = await this.relationRepo.findOne({ where: { id: relationId } });
    if (!relation) throw new NotFoundException("Guardian relation not found");

    if (relation.userId === requesterId) {
      relation.userLabel = label;
    } else if (relation.guardianUserId === requesterId) {
      relation.guardianLabel = label;
    } else {
      throw new ForbiddenException("Not part of this guardian relation");
    }

    await this.relationRepo.save(relation);
    this.logger.log(`[updateLabel] relation=${relationId} updated by requester=${requesterId}`);
  }

  async remove(requesterId: string, relationId: string): Promise<void> {
    const relation = await this.relationRepo.findOne({ where: { id: relationId } });
    if (!relation) throw new NotFoundException("Guardian relation not found");

    if (relation.userId !== requesterId && relation.guardianUserId !== requesterId) {
      throw new ForbiddenException("Not authorized to remove this guardian relation");
    }

    const { userId, guardianUserId } = relation;
    await this.relationRepo.remove(relation);
    this.logger.log(
      `[remove] relation=${relationId} removed by requester=${requesterId} userId=${userId} guardianUserId=${guardianUserId}`,
    );
    this.events.notifyRemoved(userId, guardianUserId, relationId);
  }
}
