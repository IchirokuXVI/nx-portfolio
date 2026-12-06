import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  fakeZoneStore,
  provideFakeZoneStore,
  type FakeZoneStore,
} from '@portfolio/velista/data-access';
import type { MyZone } from '@portfolio/velista/models';
import {
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { of } from 'rxjs';
import { GroupSettingsSheet } from './group-settings-sheet';

/**
 * The group's settings: rename and delete. The join code and its "Make a new join
 * code" left this sheet with velista `0215`.
 */
const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';

function zone(): MyZone {
  return {
    id: ZONE_ID,
    name: 'Flat 3B',
    joinCode: 'HK7M2QPD',
    status: 'ACTIVE',
    ownerUserId: 'u1',
    myRole: 'OWNER',
    myStatus: 'APPROVED',
    counts: {
      memberCount: 3,
      listCount: 2,
      pendingRequestCount: 0,
      firstPendingRequesterName: null,
    },
    lists: [],
  };
}

async function render(
  respondToWrite?: Parameters<typeof fakeZoneStore>[0]['respondToWrite']
): Promise<{
  fixture: ComponentFixture<GroupSettingsSheet>;
  zones: FakeZoneStore;
  sheets: { dismiss: jest.Mock; leaveTo: jest.Mock };
}> {
  TestBed.resetTestingModule();

  const zones = fakeZoneStore({ zones: [zone()], respondToWrite });
  const sheets = {
    dismiss: jest.fn().mockResolvedValue(undefined),
    leaveTo: jest.fn().mockResolvedValue(undefined),
  };
  const map = convertToParamMap({ zoneId: ZONE_ID });

  await TestBed.configureTestingModule({
    imports: [GroupSettingsSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideFakeZoneStore(zones),
      { provide: SheetNavigation, useValue: sheets },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(map),
          snapshot: { paramMap: map, parent: null, data: {} },
          parent: null,
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(GroupSettingsSheet);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();

  return { fixture, zones, sheets };
}

describe('GroupSettingsSheet', () => {
  it('opens with focus on the sheet and not on a field, so no keyboard rises (plan 0081)', async () => {
    const { fixture } = await render();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('input')).not.toBeNull();
    expect(document.activeElement).toBe(host.querySelector('.panel'));
    expect(document.activeElement?.tagName).not.toBe('INPUT');
  });

  it('shows no join code and no way to make a new one (velista 0215)', async () => {
    const { fixture } = await render();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.textContent).not.toContain('zone.settings.regenerate');
    expect(host.textContent).not.toContain('HK7M2QPD');
    expect(
      Array.from(host.querySelectorAll('.panel button')).map((button) =>
        button.textContent?.trim()
      )
    ).toEqual(['zone.settings.save', 'zone.settings.delete', 'entry.cancel']);
  });
});
