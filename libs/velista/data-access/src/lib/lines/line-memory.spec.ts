import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import { ApiUrl } from '../api-url';
import { TokenStore } from '../auth/token-store';
import { ListMemory } from '../lists/list-memory';
import { MembershipMemory } from '../memberships/membership-memory';
import { ZoneMemory } from '../zones/zone-memory';
import { LineMemory } from './line-memory';
import {
  describeLineOrderContract,
  describeLineSameNameContract,
} from './line-service.shared-spec';

async function harness() {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideHttpClient(),
      ApiUrl,
      TokenStore,
      ZoneMemory,
      MembershipMemory,
      ListMemory,
      LineMemory,
    ],
  }).compileComponents();

  // The seeded caller owns this list, so it writes, decides and settles there.
  return { service: TestBed.inject(LineMemory), listId: 'list-weekly' };
}

describeLineOrderContract('LineMemory', harness);
describeLineSameNameContract('LineMemory', harness);
