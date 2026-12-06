import { TestBed } from '@angular/core/testing';
import { RokuTranslatorTestingModule } from '@portfolio/localization/rokutranslator-angular';
import type { InviteLink, InviteLinkHistory } from '@portfolio/velista/models';
import { InviteHistory } from './invite-history';

const NOW = new Date(2026, 11, 6, 12, 0);

function link(id: string, overrides: Partial<InviteLink> = {}): InviteLink {
  return {
    id,
    zoneId: 'zone-1',
    token: `token-${id}`,
    ttlSeconds: 604800,
    expiresAt: new Date(2026, 11, 13, 12, 0),
    maxUses: null,
    requiresApproval: false,
    useCount: 0,
    joinedCount: 0,
    waitingCount: 0,
    state: 'WORKING',
    endedAt: null,
    createdAt: new Date(2026, 11, 4, 9, 0),
    createdByUsername: 'Marta',
    createdByMe: false,
    people: [],
    ...overrides,
  };
}

const HISTORY: InviteLinkHistory = {
  working: [
    link('w1', {
      joinedCount: 1,
      waitingCount: 1,
      people: [
        {
          username: 'Pablo',
          outcome: 'JOINED',
          joinedAt: new Date(2026, 11, 4, 18, 52),
        },
        { username: 'Guest 4821', outcome: 'WAITING', joinedAt: null },
        { username: 'Rubén', outcome: 'REJECTED', joinedAt: null },
        { username: 'Sofía', outcome: 'KICKED', joinedAt: null },
      ],
    }),
    link('w2'),
  ],
  ended: [
    link('e1', {
      state: 'EXPIRED',
      token: null,
      endedAt: new Date(2026, 10, 19, 9, 0),
      createdByMe: true,
      joinedCount: 2,
      people: [
        {
          username: 'Iker',
          outcome: 'JOINED',
          joinedAt: new Date(2026, 10, 15, 20, 40),
        },
      ],
    }),
  ],
};

async function render(history: InviteLinkHistory = HISTORY) {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [InviteHistory, RokuTranslatorTestingModule.forTesting()],
  }).compileComponents();
  const fixture = TestBed.createComponent(InviteHistory);
  fixture.componentRef.setInput('history', history);
  fixture.componentRef.setInput('locale', 'en');
  fixture.componentRef.setInput('now', NOW);
  fixture.detectChanges();
  return fixture;
}

const rows = (host: HTMLElement) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('.row-button'));

describe('InviteHistory (spec 6)', () => {
  it('lists the links that work, and starts with the ended ones folded', async () => {
    const fixture = await render();
    const host = fixture.nativeElement as HTMLElement;

    expect(rows(host)).toHaveLength(2);
    const fold = host.querySelector<HTMLButtonElement>('button.second');
    expect(fold?.getAttribute('aria-expanded')).toBe('false');

    fold?.click();
    fixture.detectChanges();

    expect(rows(host)).toHaveLength(3);
    expect(fold?.getAttribute('aria-expanded')).toBe('true');
  });

  it('opens a row in place, with who made it and each outcome', async () => {
    const fixture = await render();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('.more')).toBeNull();
    rows(host)[0]?.click();
    fixture.detectChanges();

    const more = host.querySelector('.more');
    expect(rows(host)[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(more?.querySelector('.by')?.textContent).toContain(
      'invite.history.madeBy'
    );
    const states = Array.from(
      more?.querySelectorAll('.person-state') ?? []
    ).map((state) => [
      ['date', 'attention', 'muted'].find((tone) =>
        state.classList.contains(tone)
      ),
      state.textContent?.trim(),
    ]);
    expect(states[0]?.[0]).toBe('date');
    expect(states[0]?.[1]).toMatch(/Dec 4/);
    expect(states.slice(1)).toEqual([
      ['attention', 'invite.history.waitingApproval'],
      ['muted', 'invite.history.rejected'],
      ['muted', 'invite.history.kicked'],
    ]);
  });

  it('draws "Revoke this link" on a working link only, and reports the press', async () => {
    const fixture = await render();
    const host = fixture.nativeElement as HTMLElement;
    const revoked: InviteLink[] = [];
    fixture.componentInstance.revoke.subscribe((link) => revoked.push(link));

    rows(host)[0]?.click();
    fixture.detectChanges();
    host.querySelector<HTMLButtonElement>('.revoke')?.click();
    expect(revoked.map((link) => link.id)).toEqual(['w1']);

    host.querySelector<HTMLButtonElement>('button.second')?.click();
    fixture.detectChanges();
    rows(host)[2]?.click();
    fixture.detectChanges();

    expect(host.querySelector('.more .by')?.textContent).toContain(
      'invite.history.madeByYou'
    );
    expect(host.querySelector('.revoke')).toBeNull();
  });

  it('says so when no link works', async () => {
    const fixture = await render({ working: [], ended: HISTORY.ended });
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('.empty')?.textContent).toContain(
      'invite.history.none'
    );
  });
});
