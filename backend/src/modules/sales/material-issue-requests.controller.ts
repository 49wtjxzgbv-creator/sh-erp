import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequestUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { MaterialIssueRequestsService } from './material-issue-requests.service';
import { AddIssueLineDto, CreateAdHocIssueRequestDto, CreateMaterialIssueRequestDto, IssueMaterialDto, SavePickedDto, CloseIssueRequestDto } from './dto/material-issue-request.dto';

/**
 * Заявка на видачу в цех (2026-12-12). Two audiences, two permissions:
 *
 *  - whoever runs the order FORMS the document (`customer-orders:manage`),
 *  - the STOREKEEPER reads and issues against it (`stock:read` /
 *    `stock:adjust`) — the same keys that govern every other movement of
 *    material off the shelf, so nothing new has to be granted to the
 *    Storekeeper role for this to work.
 */
@ApiTags('material-issue-requests')
@Controller({ path: 'material-issue-requests', version: '1' })
export class MaterialIssueRequestsController {
  constructor(private readonly service: MaterialIssueRequestsService) {}

  @Get()
  @RequirePermissions('stock:read')
  @ApiOperation({ summary: 'Заявки на видачу в цех — список, з кількістю невиданих рядків.' })
  async list(@CurrentUser() user: RequestUser, @Query('status') status?: string, @Query('customerOrderId') customerOrderId?: string) {
    return this.service.list(user, { status, customerOrderId });
  }

  /**
   * Declared BEFORE `@Get(':id')` on purpose: Nest matches routes in
   * declaration order, so the other way round "open-count" arrives as an
   * id and 404s.
   */
  @Get('open-count')
  @RequirePermissions('stock:read')
  @ApiOperation({ summary: 'Скільки заявок ще не видано — для позначки в меню комірника.' })
  async openCount(@CurrentUser() user: RequestUser) {
    return this.service.openCount(user);
  }

  @Get(':id')
  @RequirePermissions('stock:read')
  @ApiOperation({ summary: 'Одна заявка з рядками, залишком на складі по кожному та одиницями.' })
  async findOne(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.findOne(user, id);
  }

  @Post()
  @RequirePermissions('customer-orders:manage')
  @ApiOperation({
    summary:
      'Сформувати заявку без замовлення — просто перелік того, що треба видати в цех. ' +
      'Далі так само: чернетка → редагування → «Надіслати».',
  })
  async createAdHoc(@CurrentUser() user: RequestUser, @Body() dto: CreateAdHocIssueRequestDto) {
    return this.service.createAdHoc(user, dto);
  }

  @Get('for-order/:customerOrderId/preview')
  @RequirePermissions('customer-orders:manage')
  @ApiOperation({
    summary:
      'Що це замовлення ще винне цеху — з категорією, товарною групою, постачальником і залишком по кожній позиції. ' +
      'Нічого не створює: це перелік, з якого обирають, що відправити зараз.',
  })
  async previewForOrder(@CurrentUser() user: RequestUser, @Param('customerOrderId') customerOrderId: string) {
    return this.service.previewForOrder(user, customerOrderId);
  }

  @Post('for-order/:customerOrderId')
  @RequirePermissions('customer-orders:manage')
  @ApiOperation({
    summary:
      'Сформувати заявку на все замовлення. Потреба береться з того самого пулу, що й аналіз дефіциту; ' +
      'уже видане за попередніми заявками віднімається, тож повторне формування просить лише залишок.',
  })
  async createForOrder(
    @CurrentUser() user: RequestUser,
    @Param('customerOrderId') customerOrderId: string,
    @Body() dto: CreateMaterialIssueRequestDto,
  ) {
    return this.service.createForOrder(user, customerOrderId, dto.comment, dto.productIds);
  }

  @Post(':id/send')
  @RequirePermissions('customer-orders:manage')
  @ApiOperation({
    summary:
      'Надіслати чернетку комірнику. До цього моменту заявки для складу не існує — ' +
      'її не видно ні в списку, ні за прямим посиланням.',
  })
  async send(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.send(user, id);
  }

  @Post(':id/lines')
  @RequirePermissions('customer-orders:manage')
  @ApiOperation({ summary: 'Додати позицію до чернетки — те, чого немає в потребах замовлення (витратні матеріали тощо).' })
  async addLine(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() dto: AddIssueLineDto) {
    return this.service.addLine(user, id, dto);
  }

  @Delete(':id/lines/:lineId')
  @RequirePermissions('customer-orders:manage')
  @ApiOperation({ summary: 'Прибрати позицію з чернетки. Після надсилання рядки вже не змінюються.' })
  async removeLine(@CurrentUser() user: RequestUser, @Param('id') id: string, @Param('lineId') lineId: string) {
    return this.service.removeLine(user, id, lineId);
  }

  @Post(':id/picked')
  @RequirePermissions('stock:adjust')
  @ApiOperation({
    summary:
      'Зберегти зібране — скільки комірник набрав, виправлену потребу й примітки. ' +
      'Складу НЕ чіпає: списання відбувається лише окремим підтвердженням.',
  })
  async savePicked(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() dto: SavePickedDto) {
    return this.service.savePicked(user, id, dto);
  }

  @Post(':id/issue')
  @RequirePermissions('stock:adjust')
  @ApiOperation({
    summary:
      'Підтвердити видачу — ЦЕ той момент, коли матеріал списується зі складу рухом PRODUCTION_CONSUMPTION ' +
      'і закривається бронь замовлення. Без явних рядків підтверджується рівно те, що було зібрано.',
  })
  async issue(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() dto: IssueMaterialDto) {
    return this.service.issue(user, id, dto);
  }

  @Post(':id/close')
  @RequirePermissions('stock:adjust')
  @ApiOperation({
    summary:
      'Закрити заявку: видано стільки, скільки видано, більше видач не буде. Недовидане НЕ втрачається — наступна заявка по цьому ж замовленню попросить його знову. Знімає заявку з лічильника комірника.',
  })
  async close(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() dto: CloseIssueRequestDto) {
    return this.service.close(user, id, dto.reason);
  }

  @Post(':id/reopen')
  @RequirePermissions('stock:adjust')
  @ApiOperation({ summary: 'Повернути закриту заявку в роботу — статус перераховується з рядків.' })
  async reopen(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.reopen(user, id);
  }

  @Post(':id/cancel')
  @RequirePermissions('customer-orders:manage')
  @ApiOperation({ summary: 'Скасувати заявку. Уже видане лишається виданим — матеріал фізично в цеху.' })
  async cancel(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.cancel(user, id);
  }
}
