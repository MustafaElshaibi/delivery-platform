import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { FileQueries } from './application/file-queries.js';
import { FileRemovalRules } from './application/file-removal-rules.js';
import { FileUploadRules } from './application/file-upload-rules.js';
import { FileService } from './application/file.service.js';
import { FileTakedown } from './application/file-takedown.js';
import { FilesController } from './presentation/files.controller.js';

/**
 * Files (T-STORAGE-001, ADR-0022). Owns: stored_files. The bytes live in S3-compatible storage
 * behind the platform's ObjectStorage port; no SDK is used here.
 */
@Module({
  imports: [IdentityModule],
  controllers: [FilesController],
  providers: [FileService, FileQueries, FileRemovalRules, FileUploadRules, FileTakedown],
  exports: [FileService, FileQueries, FileRemovalRules, FileUploadRules, FileTakedown],
})
export class FilesModule {}
