import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { ScheduleModule } from "@nestjs/schedule";
import { TerminusModule } from "@nestjs/terminus";
import { TypeOrmModule } from "@nestjs/typeorm";
import { buildDataSourceOptions } from "./database/database.config";
import { AlertsModule } from "./modules/alerts/alerts.module";
import { AuthModule } from "./modules/auth/auth.module";
import { CallersModule } from "./modules/callers/callers.module";
import { FirebaseModule } from "./modules/firebase/firebase.module";
import { GuardianEventsModule } from "./gateway/guardian-events.module";
import { GuardianLinksModule } from "./modules/guardian-links/guardian-links.module";
import { GuardiansModule } from "./modules/guardians/guardians.module";
import { AccountModule } from "./modules/account/account.module";
import { ReportsModule } from "./modules/reports/reports.module";
import { StatsModule } from "./modules/stats/stats.module";
import { TranscriptionModule } from "./modules/transcription/transcription.module";
import { FirebaseAuthGuard } from "./common/auth.guard";
import { HealthController } from "./controllers/health.controller";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        buildDataSourceOptions((key, fallback) => config.get<string>(key, fallback)),
    }),
    TerminusModule,
    AlertsModule,
    AuthModule,
    CallersModule,
    FirebaseModule,
    GuardianEventsModule,
    GuardianLinksModule,
    GuardiansModule,
    AccountModule,
    ReportsModule,
    StatsModule,
    TranscriptionModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: FirebaseAuthGuard },
  ],
})
export class AppModule {}
