import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { FileService } from './application/file.service.js';
import { FilesController } from './presentation/files.controller.js';

/**
 * Files (T-STORAGE-001, ADR-0022). Owns: stored_files. The bytes live in S3-compatible storage
 * behind the platform's ObjectStorage port; no SDK is used here.
 */
@Module({
  imports: [IdentityModule],
  controllers: [FilesController],
  providers: [FileService],
  exports: [FileService],
})
export class FilesModule {}
