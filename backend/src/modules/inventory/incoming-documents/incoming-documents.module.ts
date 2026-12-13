import { Module } from '@nestjs/common';
import { FilesModule } from '../../files/files.module';
import { IncomingDocumentsController } from './incoming-documents.controller';
import { IncomingDocumentsService } from './incoming-documents.service';

/**
 * Накладні/інвойси, надіслані комірнику (2026-12-13). A leaf module: it
 * needs FilesModule only, since the row is an envelope and the paper
 * itself is an ordinary FileAsset.
 */
@Module({
  imports: [FilesModule],
  controllers: [IncomingDocumentsController],
  providers: [IncomingDocumentsService],
  exports: [IncomingDocumentsService],
})
export class IncomingDocumentsModule {}
