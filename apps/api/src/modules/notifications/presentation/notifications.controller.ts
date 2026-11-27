import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CurrentPrincipal, type Principal } from '../../identity/identity.public.js';
import {
  type NotificationReader,
  NotificationService,
} from '../application/notification.service.js';
import {
  MarkedReadDto,
  NotificationDto,
  NotificationPageDto,
  NotificationsQueryDto,
  UnreadCountDto,
} from './notification.dto.js';

/** The reader is the account and its session's application, never anything the client sends. */
const readerOf = (principal: Principal): NotificationReader => ({
  userId: principal.userId,
  app: principal.clientType,
});

/**
 * In-app notifications (T-NOTIFY-001). Any signed-in session, like `/me`: each application sees
 * its own notifications of the account (DC-002).
 */
@ApiTags('notifications')
@ApiErrorResponses(401)
@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  @ApiOperation({ summary: 'Your notifications in this app, newest first' })
  @ApiEnvelopedResponse(NotificationPageDto)
  @ApiErrorResponses(400)
  list(@CurrentPrincipal() principal: Principal, @Query() query: NotificationsQueryDto) {
    return this.notifications.list(readerOf(principal), query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'How many of your notifications in this app are unread' })
  @ApiEnvelopedResponse(UnreadCountDto)
  async unreadCount(@CurrentPrincipal() principal: Principal) {
    return { count: await this.notifications.unreadCount(readerOf(principal)) };
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all your notifications in this app read' })
  @ApiEnvelopedResponse(MarkedReadDto)
  readAll(@CurrentPrincipal() principal: Principal) {
    return this.notifications.markAllRead(readerOf(principal));
  }

  @Post(':notificationId/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark a notification read (again keeps the first time)' })
  @ApiEnvelopedResponse(NotificationDto)
  @ApiErrorResponses(404)
  read(
    @CurrentPrincipal() principal: Principal,
    @Param('notificationId', new ParseUUIDPipe()) notificationId: string,
  ) {
    return this.notifications.markRead(readerOf(principal), notificationId);
  }
}
