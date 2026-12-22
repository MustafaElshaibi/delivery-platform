import { Module } from '@nestjs/common';
import { LivePublisher } from './application/live-publisher.js';

/** Public contract of the realtime module (AGENTS.md §2). Imports no other business module. */
@Module({ providers: [LivePublisher], exports: [LivePublisher] })
export class LivePublisherModule {}

export { LivePublisher } from './application/live-publisher.js';
export { RealtimeEvent, rooms } from './domain/routing.js';
