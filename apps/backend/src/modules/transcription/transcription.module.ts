import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Alert } from "../../entities/alert.entity";
import { TranscriptionJob } from "../../entities/transcription-job.entity";
import { TranscriptionSession } from "../../entities/transcription-session.entity";
import { User } from "../../entities/user.entity";
import { AlertsModule } from "../alerts/alerts.module";
import { TranscriptionConfig } from "./transcription.config";
import { TranscriptionController } from "./transcription.controller";
import { TranscriptionMaintenanceService } from "./transcription-maintenance.service";
import { TranscriptionResultsService } from "./transcription-results.service";
import { TranscriptionService } from "./transcription.service";
import { TranscriptionSettingsController } from "./transcription-settings.controller";

/** Opt-in server-side transcription: see docs/server-transcription.md. */
@Module({
  imports: [
    TypeOrmModule.forFeature([TranscriptionSession, TranscriptionJob, User, Alert]),
    AlertsModule,
  ],
  controllers: [TranscriptionController, TranscriptionSettingsController],
  providers: [
    TranscriptionConfig,
    TranscriptionService,
    TranscriptionResultsService,
    TranscriptionMaintenanceService,
  ],
})
export class TranscriptionModule {}
