import { Body, Controller, Get, HttpCode, HttpStatus, Put } from "@nestjs/common";
import {
  UpdateDevicePerformanceInputSchema,
  UpdateServerTranscriptionInputSchema,
} from "@escronet/shared";
import type { UpdateDevicePerformanceInput, UpdateServerTranscriptionInput } from "@escronet/shared";
import { CurrentUser } from "../../common/current-user.decorator";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { TranscriptionService } from "./transcription.service";

/** The user's opt-in and device-tier telemetry, under /account. */
@Controller("account")
export class TranscriptionSettingsController {
  constructor(private readonly transcription: TranscriptionService) {}

  @Get("server-transcription")
  getSettings(@CurrentUser() userId: string) {
    return this.transcription.getSettings(userId);
  }

  /** Turning it on requires the current consentVersion; turning it off purges queued audio. */
  @Put("server-transcription")
  updateSettings(
    @CurrentUser() userId: string,
    @Body(new ZodValidationPipe(UpdateServerTranscriptionInputSchema)) body: UpdateServerTranscriptionInput,
  ) {
    return this.transcription.updateSettings(userId, body);
  }

  @Put("device-performance")
  @HttpCode(HttpStatus.NO_CONTENT)
  updateDevicePerformance(
    @CurrentUser() userId: string,
    @Body(new ZodValidationPipe(UpdateDevicePerformanceInputSchema)) body: UpdateDevicePerformanceInput,
  ) {
    return this.transcription.updateDevicePerformance(userId, body);
  }
}
