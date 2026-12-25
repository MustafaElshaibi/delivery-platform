import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { BannerAdmin } from './application/banner-admin.service.js';
import { PublicBanners } from './application/public-banners.js';
import { AdminBannersController } from './presentation/admin-banners.controller.js';
import { PublicBannersController } from './presentation/public-banners.controller.js';

/** Home banners per market (T-CONTENT-001, D-070). Owns: banners. */
@Module({
  imports: [IdentityModule, GeoModule, MerchantsModule, FilesModule],
  controllers: [AdminBannersController, PublicBannersController],
  providers: [BannerAdmin, PublicBanners],
})
export class BannersModule {}
