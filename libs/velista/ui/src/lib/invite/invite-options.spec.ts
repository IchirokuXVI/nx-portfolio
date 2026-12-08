import { TestBed } from '@angular/core/testing';
import { RokuTranslatorTestingModule } from '@portfolio/localization/rokutranslator-angular';
import type { InviteLinkOptions } from '@portfolio/velista/models';
import { InviteOptions } from './invite-options';

const USUAL: InviteLinkOptions = {
  ttlSeconds: 604800,
  maxUses: null,
  requiresApproval: false,
};

async function render(options: InviteLinkOptions = USUAL, busy = false) {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [InviteOptions, RokuTranslatorTestingModule.forTesting()],
  }).compileComponents();
  const fixture = TestBed.createComponent(InviteOptions);
  fixture.componentRef.setInput('options', options);
  fixture.componentRef.setInput('busy', busy);
  fixture.detectChanges();
  const changes: Partial<InviteLinkOptions>[] = [];
  fixture.componentInstance.changed.subscribe((change) => changes.push(change));
  return { fixture, changes, host: fixture.nativeElement as HTMLElement };
}

function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

describe('InviteOptions', () => {
  it('offers the five ends and the five limits as two native selects', async () => {
    const { host } = await render();
    const ttl = host.querySelector<HTMLSelectElement>('#invite-ttl');
    const limit = host.querySelector<HTMLSelectElement>('#invite-limit');

    expect(
      Array.from(ttl?.options ?? []).map((option) => option.value)
    ).toEqual(['1800', '43200', '604800', '2592000', 'never']);
    expect(
      Array.from(limit?.options ?? []).map((option) => option.value)
    ).toEqual(['none', '1', '5', '10', '25']);
    expect(ttl?.value).toBe('604800');
    expect(limit?.value).toBe('none');
  });

  it('reports one change with only what changed', async () => {
    const { host, changes } = await render();

    choose(host.querySelector<HTMLSelectElement>('#invite-ttl')!, '1800');
    choose(host.querySelector<HTMLSelectElement>('#invite-limit')!, '5');
    const box = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    choose(host.querySelector<HTMLSelectElement>('#invite-ttl')!, 'never');

    expect(changes).toEqual([
      { ttlSeconds: 1800 },
      { maxUses: 5 },
      { requiresApproval: true },
      { ttlSeconds: null },
    ]);
  });

  it('puts a choice back and reports nothing while a change is out', async () => {
    const { host, changes } = await render(USUAL, true);
    const ttl = host.querySelector<HTMLSelectElement>('#invite-ttl')!;

    choose(ttl, '1800');
    const box = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));

    expect(changes).toEqual([]);
    expect(ttl.value).toBe('604800');
    expect(box.checked).toBe(false);
  });

  it('follows the value it is handed, which is how a refusal puts the old one back', async () => {
    const { fixture, host } = await render({ ...USUAL, ttlSeconds: 1800 });
    const ttl = host.querySelector<HTMLSelectElement>('#invite-ttl')!;
    expect(ttl.value).toBe('1800');

    fixture.componentRef.setInput('options', USUAL);
    fixture.detectChanges();

    expect(ttl.value).toBe('604800');
  });

  it('shows the link’s own end when it is none of the five', async () => {
    const { host } = await render({ ...USUAL, ttlSeconds: 3 * 86400 });
    const ttl = host.querySelector<HTMLSelectElement>('#invite-ttl');

    expect(ttl?.value).toBe(String(3 * 86400));
    expect(ttl?.options).toHaveLength(6);
  });
});
