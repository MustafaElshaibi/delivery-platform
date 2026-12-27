import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { FilesModule } from '../files/files.public.js';
import { IdentityModule } from '../identity/identity.module.js';
import { ReportDocuments } from './application/report-documents.service.js';
import { ReportDesignController } from './presentation/report-design.controller.js';

/**
 * Reports as documents (T-SETTLEMENT-010): preview, Excel, Word and PDF in one design. Owns no table; the
 * design is a policy, and each report's figures stay with the module that owns them.
 */
@Module({
  imports: [ConfigurationCoreModule, FilesModule, IdentityModule],
  controllers: [ReportDesignController],
  providers: [ReportDocuments],
  exports: [ReportDocuments],
})
export class ReportingModule {}
