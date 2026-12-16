import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  OpenTranscriptionSessionInputSchema,
  UploadTranscriptionChunkInputSchema,
} from "@escronet/shared";
import type { OpenTranscriptionSessionInput, UploadTranscriptionChunkInput } from "@escronet/shared";
import { CurrentUser, SkipAuth } from "../../common/current-user.decorator";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { TranscriptionService, type UploadedAudio } from "./transcription.service";

// Hard cap at the HTTP layer (multer); the configurable limit is checked in the service.
const MULTER_MAX_BYTES = 1024 * 1024;

@Controller("transcription")
export class TranscriptionController {
  constructor(private readonly transcription: TranscriptionService) {}

  @Post("sessions")
  openSession(
    @CurrentUser() userId: string,
    @Body(new ZodValidationPipe(OpenTranscriptionSessionInputSchema)) body: OpenTranscriptionSessionInput,
  ) {
    return this.transcription.openSession(userId, body);
  }

  /** multipart/form-data: `audio` file + chunkIndex, recordedAt, durationMs, audioFormat. */
  @Post("sessions/:id/chunks")
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(FileInterceptor("audio", { limits: { fileSize: MULTER_MAX_BYTES, files: 1 } }))
  uploadChunk(
    @CurrentUser() userId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UploadTranscriptionChunkInputSchema)) body: UploadTranscriptionChunkInput,
    @UploadedFile() file: UploadedAudio | undefined,
  ) {
    return this.transcription.uploadChunk(userId, id, body, file);
  }

  @Get("sessions/:id")
  getSession(@CurrentUser() userId: string, @Param("id", ParseUUIDPipe) id: string) {
    return this.transcription.getSessionState(userId, id);
  }

  @Post("sessions/:id/end")
  @HttpCode(HttpStatus.NO_CONTENT)
  endSession(@CurrentUser() userId: string, @Param("id", ParseUUIDPipe) id: string) {
    return this.transcription.endSession(userId, id);
  }

  /** Queue metrics for monitoring: counts only, no user data. */
  @SkipAuth()
  @Get("health")
  health() {
    return this.transcription.health();
  }
}
