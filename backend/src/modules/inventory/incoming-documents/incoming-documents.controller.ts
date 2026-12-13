import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequestUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/permissions.decorator';
import { SendIncomingDocumentDto, UpdateIncomingDocumentDto } from './dto/incoming-document.dto';
import { IncomingDocumentsService } from './incoming-documents.service';

/**
 * Накладні та інвойси, надіслані комірнику (2026-12-13).
 *
 * Two audiences, two permissions, same as заявки в цех:
 *  - whoever runs procurement SENDS (`purchase-orders:manage`),
 *  - the warehouse READS them (`stock:read`) and marks them processed
 *    (`stock:adjust`) once received against.
 */
@ApiTags('inventory')
@Controller({ path: 'incoming-documents', version: '1' })
export class IncomingDocumentsController {
  constructor(private readonly service: IncomingDocumentsService) {}

  @Get()
  @RequirePermissions('stock:read')
  @ApiOperation({ summary: 'Документи, надіслані комірнику — з прикріпленими файлами та посиланнями на завантаження.' })
  async list(@CurrentUser() user: RequestUser, @Query('status') status?: string) {
    return this.service.list(user, { status });
  }

  /**
   * Before `@Get(':id')` — Nest matches in declaration order and would
   * otherwise read "new-count" as an id.
   */
  @Get('new-count')
  @RequirePermissions('stock:read')
  @ApiOperation({ summary: 'Скільки надісланих документів комірник ще не опрацював — для позначки в меню.' })
  async newCount(@CurrentUser() user: RequestUser) {
    return this.service.newCount(user);
  }

  @Get(':id')
  @RequirePermissions('stock:read')
  @ApiOperation({ summary: 'Один документ із файлами.' })
  async findOne(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.findOne(user, id);
  }

  @Post()
  @RequirePermissions('purchase-orders:manage')
  @ApiOperation({
    summary:
      'Надіслати комірнику накладну чи інвойс. Створює «конверт»; сам файл завантажується після цього ' +
      'на entityType "IncomingDocument" з доменом INCOMING_DOCUMENT.',
  })
  async send(@CurrentUser() user: RequestUser, @Body() dto: SendIncomingDocumentDto) {
    return this.service.send(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('purchase-orders:manage')
  @ApiOperation({ summary: 'Поправити заголовок, тип, постачальника чи коментар.' })
  async update(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() dto: UpdateIncomingDocumentDto) {
    return this.service.update(user, id, dto);
  }

  @Post(':id/processed')
  @RequirePermissions('stock:adjust')
  @ApiOperation({ summary: 'Позначити опрацьованим — комірник оприбуткував за цим документом або закрив його.' })
  async markProcessed(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.setProcessed(user, id, true);
  }

  @Post(':id/reopen')
  @RequirePermissions('stock:adjust')
  @ApiOperation({ summary: 'Повернути до нових — якщо позначили опрацьованим помилково.' })
  async reopen(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.setProcessed(user, id, false);
  }

  @Delete(':id')
  @RequirePermissions('purchase-orders:manage')
  @ApiOperation({ summary: 'Відкликати надісланий документ разом із файлом.' })
  async remove(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.remove(user, id);
  }
}
