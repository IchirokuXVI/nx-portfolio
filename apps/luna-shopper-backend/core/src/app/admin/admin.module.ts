import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountModule } from '../account/account.module';
import { BasketsModule } from '../baskets/baskets.module';
import {
  Basket,
  BasketSource,
  ListLine,
  ProfilePostalCode,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import { ListsModule } from '../lists/lists.module';
import { ZonesModule } from '../zones/zones.module';
import { AdminCategoryUsageController } from './admin-category-usage.controller';
import { AdminCategoryUsageService } from './admin-category-usage.service';
import { AdminInviteLinkService } from './admin-invite-link.service';
import { AdminItemUsageController } from './admin-item-usage.controller';
import { AdminItemUsageService } from './admin-item-usage.service';
import { AdminListService } from './admin-list.service';
import { AdminPostalCodeService } from './admin-postal-code.service';
import { AdminZoneService } from './admin-zone.service';
import { CoreAdminController } from './admin.controller';
import { CoreDashboardService } from './dashboard.service';
import { CorePlatformAdminService } from './platform-admin.service';

/**
 * The back office's half of core (plan 0074).
 *
 * A module of its own, and it imports the three slices whose services it
 * delegates to rather than reaching into their repositories: `ZonesModule` for
 * every zone and membership write, `ListsModule` for the list and line writes
 * plan 0077 adds, and `AccountModule` for the reaper that defines what deleting a
 * zone means. That is section 1 expressed as a dependency graph. If a write here
 * could be performed without one of these imports, it would be a row write, which
 * is exactly what both plans forbid.
 *
 * `JwtModule.register({})` for the same reason auth and catalog register it:
 * `JwtService` verifies with a key passed per call, so no global secret is
 * configured and the key comes from `core.adminJwtPublicKey`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Zone,
      ZoneMembership,
      ShoppingList,
      ListLine,
      Basket,
      // What a basket was asked to draw from (plan 0133), which is what puts a
      // basket in a zone now that it holds no lines of its own (plan 0136).
      BasketSource,
      // Read only, and for counts alone: the demand behind a postal code (plan
      // 0097, section 5).
      ProfilePostalCode,
    ]),
    JwtModule.register({}),
    ZonesModule,
    ListsModule,
    AccountModule,
    // For the two reads a basket's numbers now come from (plan 0136, section
    // 7.5): `BasketService.countsFor` and `BasketReadService.unredactedRows`.
    // A basket is a view of its lists, so the back office cannot count one by
    // reading rows of its own any more.
    BasketsModule,
  ],
  controllers: [
    CoreAdminController,
    // Plan 0239: what names a catalog product, before catalog deletes it.
    AdminItemUsageController,
    // Plan 0297, D8: how many lines draw a category, before its root goes.
    AdminCategoryUsageController,
  ],
  providers: [
    CorePlatformAdminService,
    AdminItemUsageService,
    AdminCategoryUsageService,
    AdminZoneService,
    // A zone's invite links (plan 0287, section 12).
    AdminInviteLinkService,
    AdminListService,
    AdminPostalCodeService,
    // The dashboard's core block (plan 0088), behind the same gate.
    CoreDashboardService,
  ],
})
export class CoreAdminModule {}
