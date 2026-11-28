import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequestUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { SourcingAppActivityService } from './sourcing-app-activity.service';

/**
 * "я можу відслідковувати і дивитись хто коли і де користується веб
 * додатком телеграм" (2026-11-28). Behind `audit:read`, not the
 * `suppliers:read` that the neighbouring price-proposals queue uses —
 * this is a record of what colleagues did, not procurement data, so it
 * belongs with "View the audit trail" rather than with anything a regular
 * purchaser needs.
 */
@ApiTags('procurement')
@Controller({ path: 'sourcing-app-activity', version: '1' })
export class SourcingAppActivityController {
  constructor(private readonly activityService: SourcingAppActivityService) {}

  @Get()
  @RequirePermissions('audit:read')
  @ApiOperation({ summary: 'Who used the Telegram sourcing Mini App, when, and from which client — per-person summary plus a recent-request feed.' })
  async query(@CurrentUser() user: RequestUser) {
    return this.activityService.query(user);
  }
}
