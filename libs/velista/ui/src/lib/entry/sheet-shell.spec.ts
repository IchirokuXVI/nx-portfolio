import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { Component, inject, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ActivatedRoute,
  provideRouter,
  Router,
  RouterOutlet,
} from '@angular/router';
import {
  AppHistory,
  BackStack,
  sheetFallGuard,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { SheetShell } from './sheet-shell';

/**
 * A host, because everything worth asserting about a sheet is about the content it
 * projects: where focus goes, where Tab stops, and what a dismissal does.
 */
@Component({
  selector: 'lib-sheet-host',
  imports: [SheetShell],
  template: `
    <lib-sheet-shell
      (dismiss)="dismissals.set(dismissals() + 1)"
      (stepBack)="stepsBack.set(stepsBack() + 1)"
      [dismissible]="dismissible()"
      [stepsBack]="onInnerStep()"
      labelledBy="host-title"
    >
      <h2 id="host-title">Name your group</h2>
      <input class="first" />
      <button class="last" type="button">Cancel</button>
    </lib-sheet-shell>
  `,
})
class SheetHost {
  readonly dismissible = signal(true);
  readonly dismissals = signal(0);
  readonly onInnerStep = signal(false);
  readonly stepsBack = signal(0);
}

/**
 * The same sheet, opted in to focusing its first control (plan 0081), which is what a
 * sheet whose whole job is to type one value asks for.
 */
@Component({
  selector: 'lib-first-control-sheet-host',
  imports: [SheetShell],
  template: `
    <lib-sheet-shell
      (dismiss)="dismissals.set(dismissals() + 1)"
      [dismissible]="dismissible()"
      initialFocus="first"
      labelledBy="first-host-title"
    >
      <h2 id="first-host-title">Name your group</h2>
      <input class="first" />
      <button class="last" type="button">Cancel</button>
    </lib-sheet-shell>
  `,
})
class FirstControlSheetHost extends SheetHost {}

/**
 * A second host, because the footer is the one thing about the shell that only exists
 * when a caller asks for it, and the assertion that matters is where the two halves
 * end up relative to the scroll (plan 0040, section 5).
 */
@Component({
  selector: 'lib-sheet-footer-host',
  imports: [SheetShell],
  template: `
    <lib-sheet-shell [hasFooter]="true" labelledBy="footer-host-title">
      <h2 id="footer-host-title">List settings</h2>
      <p class="row">Somebody on the list</p>

      <div class="actions" sheetFooter>
        <button class="save" type="button">Save</button>
      </div>
    </lib-sheet-shell>
  `,
})
class FooterSheetHost {}

async function render(
  host: typeof SheetHost = SheetHost
): Promise<ComponentFixture<SheetHost>> {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [host],
  }).compileComponents();

  const fixture = TestBed.createComponent(host);
  fixture.detectChanges();
  // `afterNextRender` is what moves focus, and it runs after the render rather than
  // during it, so the fixture has to be allowed to settle before focus is asserted.
  await fixture.whenStable();

  return fixture;
}

async function renderWithFooter(): Promise<ComponentFixture<FooterSheetHost>> {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [FooterSheetHost],
  }).compileComponents();

  const fixture = TestBed.createComponent(FooterSheetHost);
  fixture.detectChanges();
  await fixture.whenStable();

  return fixture;
}

function query(fixture: ComponentFixture<unknown>, selector: string) {
  return (fixture.nativeElement as HTMLElement).querySelector(selector);
}

describe('SheetShell', () => {
  describe('what it announces', () => {
    it('is a modal dialog named by the title the caller rendered', async () => {
      const fixture = await render();
      const panel = query(fixture, '.panel') as HTMLElement;

      expect(panel.getAttribute('role')).toBe('dialog');
      expect(panel.getAttribute('aria-modal')).toBe('true');
      expect(panel.getAttribute('aria-labelledby')).toBe('host-title');
    });
  });

  describe('focus', () => {
    /** Tab, or Shift+Tab, pressed on whatever has focus now. */
    function tab(shiftKey = false): void {
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true })
      );
    }

    it('moves to the panel by default, so no field raises a keyboard (plan 0081)', async () => {
      // The labelled dialog taking focus is also what makes a screen reader say the
      // sheet's name on open.
      const fixture = await render();
      const panel = query(fixture, '.panel') as HTMLElement;

      expect(document.activeElement).toBe(panel);
      expect(panel.getAttribute('tabindex')).toBe('-1');
    });

    it('moves to the first control when the sheet asks for it', async () => {
      const fixture = await render(FirstControlSheetHost);

      expect(document.activeElement).toBe(query(fixture, '.first'));
    });

    it('enters the controls on Tab from the panel', async () => {
      const fixture = await render();

      tab();

      expect(document.activeElement).toBe(query(fixture, '.first'));
    });

    it('reaches the last control on Shift+Tab from the panel', async () => {
      // The browser's own previous stop from the panel is the page behind the scrim.
      const fixture = await render();

      tab(true);

      expect(document.activeElement).toBe(query(fixture, '.last'));
    });

    for (const [mode, host] of [
      ['panel', SheetHost],
      ['first', FirstControlSheetHost],
    ] as const) {
      it(`hands focus back to the opener on dismiss, with initialFocus ${mode}`, async () => {
        const opener = document.createElement('button');
        document.body.appendChild(opener);
        opener.focus();
        try {
          const fixture = await render(host);
          expect(document.activeElement).not.toBe(opener);

          (document.activeElement as HTMLElement).dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
          );

          expect(fixture.componentInstance.dismissals()).toBe(1);
          expect(document.activeElement).toBe(opener);
        } finally {
          opener.remove();
        }
      });
    }

    it('leaves a control with a negative tabindex out of the trap', async () => {
      const fixture = await render();
      (query(fixture, '.first') as HTMLElement).tabIndex = -1;

      tab();

      expect(document.activeElement).toBe(query(fixture, '.last'));
    });

    it('wraps from the last control back to the first', async () => {
      // Without this the next Tab lands on the page behind the scrim, which is
      // visible, focusable and covered.
      const fixture = await render();
      (query(fixture, '.last') as HTMLElement).focus();

      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })
      );

      expect(document.activeElement).toBe(query(fixture, '.first'));
    });

    it('wraps backwards from the first control to the last', async () => {
      const fixture = await render();
      (query(fixture, '.first') as HTMLElement).focus();

      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
        })
      );

      expect(document.activeElement).toBe(query(fixture, '.last'));
    });
  });

  describe('dismissal', () => {
    it('asks to close on a native back press, which goes through BackStack', async () => {
      // Velista `0166`: the hardware button has no target, so the sheet answers it
      // from the stack, ahead of the page header registered before it.
      const fixture = await render();

      expect(TestBed.inject(BackStack).handle()).toBe(true);
      expect(fixture.componentInstance.dismissals()).toBe(1);
    });

    it('walks one step down on a native back press from an inner step, and stays', async () => {
      const fixture = await render();
      fixture.componentInstance.onInnerStep.set(true);
      fixture.detectChanges();

      expect(TestBed.inject(BackStack).handle()).toBe(true);
      expect(fixture.componentInstance.stepsBack()).toBe(1);
      expect(fixture.componentInstance.dismissals()).toBe(0);
    });

    it('takes a native back press while it may not close, and stays', async () => {
      const fixture = await render();
      fixture.componentInstance.dismissible.set(false);
      fixture.detectChanges();

      expect(TestBed.inject(BackStack).handle()).toBe(true);
      expect(fixture.componentInstance.dismissals()).toBe(0);
    });

    it('asks to close when the scrim is tapped', async () => {
      const fixture = await render();

      (query(fixture, '.scrim') as HTMLButtonElement).click();

      expect(fixture.componentInstance.dismissals()).toBe(1);
    });

    it('asks to close on Escape, which is the back button on a phone', async () => {
      const fixture = await render();

      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );

      expect(fixture.componentInstance.dismissals()).toBe(1);
    });

    it('closes at once when there is no motion to wait for', async () => {
      // Which is jsdom, where no stylesheet is loaded, and equally a real browser
      // under `prefers-reduced-motion`, where the token is `0ms`. One code path.
      const fixture = await render();

      (query(fixture, '.scrim') as HTMLButtonElement).click();

      expect(query(fixture, '.panel')?.classList.contains('closing')).toBe(
        false
      );
      expect(fixture.componentInstance.dismissals()).toBe(1);
    });

    it('lets the panel fall before it asks to close', async () => {
      jest.useFakeTimers();
      try {
        const fixture = await render();
        const shell = fixture.debugElement.children[0]
          .componentInstance as SheetShell;

        // The token is what the shell times itself by, and jsdom resolves it to
        // nothing, so the duration is handed over directly instead.
        jest
          .spyOn(
            shell as unknown as { _motionDuration(): number },
            '_motionDuration'
          )
          .mockReturnValue(200);

        (query(fixture, '.scrim') as HTMLButtonElement).click();
        fixture.detectChanges();

        expect(query(fixture, '.panel')?.classList.contains('closing')).toBe(
          true
        );
        expect(fixture.componentInstance.dismissals()).toBe(0);

        jest.advanceTimersByTime(200);

        expect(fixture.componentInstance.dismissals()).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('cannot be closed twice while it is falling', async () => {
      // The scrim is disabled for the same reason, so this covers the keyboard path
      // that the disabled attribute does not.
      jest.useFakeTimers();
      try {
        const fixture = await render();
        const shell = fixture.debugElement.children[0]
          .componentInstance as SheetShell;
        jest
          .spyOn(
            shell as unknown as { _motionDuration(): number },
            '_motionDuration'
          )
          .mockReturnValue(200);

        shell.requestDismiss();
        shell.requestDismiss();
        fixture.detectChanges();

        expect((query(fixture, '.scrim') as HTMLButtonElement).disabled).toBe(
          true
        );

        jest.advanceTimersByTime(200);

        expect(fixture.componentInstance.dismissals()).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('refuses both while a mutation is in flight', async () => {
      // The request has already gone. Closing would leave the person unable to see
      // what happened to a group that may well now exist (plan 0008, section 3.1).
      const fixture = await render();
      fixture.componentInstance.dismissible.set(false);
      fixture.detectChanges();

      (query(fixture, '.scrim') as HTMLButtonElement).click();
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );

      expect(fixture.componentInstance.dismissals()).toBe(0);
    });
  });

  /**
   * The handle has advertised a downward drag since the sheet existed and answered
   * none of them: it was decorative, so the gesture went to the browser, which reads a
   * pull at the top of the document as a request to reload. The sheet lost its own
   * gesture and the page came back from the network.
   *
   * jsdom has no layout, so the panel measures zero and `MIN_DISMISS_DISTANCE` is the
   * whole threshold here, and no motion token resolves so a dismissal is synchronous.
   * Both are what make the distances in these tests readable rather than incidental.
   */
  describe('the drag handle', () => {
    /** A pointer event jsdom will construct, since it has no `PointerEvent`. */
    function pointer(
      type: string,
      clientY: number,
      timeStamp: number
    ): PointerEvent {
      const event = new MouseEvent(type, {
        clientY,
        bubbles: true,
      }) as unknown as { pointerId: number; timeStamp: number };
      event.pointerId = 1;
      // `timeStamp` is read only on a real event, and the speed of a drag is the one
      // thing these tests have to be able to state exactly.
      Object.defineProperty(event, 'timeStamp', { value: timeStamp });

      return event as unknown as PointerEvent;
    }

    /**
     * Drag the handle down `distance` px over `overMs`, in five steps, and let go.
     *
     * Five, so the trail has something to measure a speed across; the count itself is
     * not meaningful and no assertion depends on it.
     */
    function drag(
      fixture: ComponentFixture<SheetHost>,
      distance: number,
      overMs: number
    ): void {
      const grabber = query(fixture, '.grabber') as HTMLElement;
      // jsdom has no pointer capture, and the shell asks for it unconditionally.
      grabber.setPointerCapture = () => undefined;

      grabber.dispatchEvent(pointer('pointerdown', 0, 0));
      for (let step = 1; step <= 5; step++) {
        grabber.dispatchEvent(
          pointer('pointermove', (distance * step) / 5, (overMs * step) / 5)
        );
      }
      grabber.dispatchEvent(pointer('pointerup', distance, overMs));
      fixture.detectChanges();
    }

    it('follows the finger down while the drag is in progress', async () => {
      const fixture = await render();
      const grabber = query(fixture, '.grabber') as HTMLElement;
      grabber.setPointerCapture = () => undefined;

      grabber.dispatchEvent(pointer('pointerdown', 0, 0));
      grabber.dispatchEvent(pointer('pointermove', 40, 16));
      fixture.detectChanges();

      const panel = query(fixture, '.panel') as HTMLElement;
      expect(panel.style.transform).toBe('translateY(40px)');
      expect(panel.classList.contains('dragging')).toBe(true);
    });

    it('does not follow it up, because there is nothing above a bottom sheet', async () => {
      const fixture = await render();
      const grabber = query(fixture, '.grabber') as HTMLElement;
      grabber.setPointerCapture = () => undefined;

      grabber.dispatchEvent(pointer('pointerdown', 0, 0));
      grabber.dispatchEvent(pointer('pointermove', -80, 16));
      fixture.detectChanges();

      expect((query(fixture, '.panel') as HTMLElement).style.transform).toBe(
        'translateY(0px)'
      );
    });

    it('closes when the pull goes far enough', async () => {
      const fixture = await render();

      drag(fixture, 120, 400);

      expect(fixture.componentInstance.dismissals()).toBe(1);
    });

    it('closes on a flick, which barely moves', async () => {
      // The fast gesture is the short one. Distance alone would spring this back,
      // which reads as the sheet refusing the most natural way to throw it away.
      const fixture = await render();

      drag(fixture, 40, 40);

      expect(fixture.componentInstance.dismissals()).toBe(1);
    });

    it('springs back from a short, slow pull', async () => {
      // A thumb resting on the handle while reading is not a dismissal.
      const fixture = await render();

      drag(fixture, 20, 400);

      expect(fixture.componentInstance.dismissals()).toBe(0);
      expect((query(fixture, '.panel') as HTMLElement).style.transform).toBe(
        'translateY(0px)'
      );
    });

    it('springs back when the browser takes the gesture over', async () => {
      // `pointercancel`, which is the browser saying it has claimed the pointer. A
      // drag that did not happen must not close anything, however far it had gone.
      const fixture = await render();
      const grabber = query(fixture, '.grabber') as HTMLElement;
      grabber.setPointerCapture = () => undefined;

      grabber.dispatchEvent(pointer('pointerdown', 0, 0));
      grabber.dispatchEvent(pointer('pointermove', 300, 100));
      grabber.dispatchEvent(pointer('pointercancel', 300, 120));
      fixture.detectChanges();

      expect(fixture.componentInstance.dismissals()).toBe(0);
    });

    it('cannot be dragged away while a mutation is in flight', async () => {
      const fixture = await render();
      fixture.componentInstance.dismissible.set(false);
      fixture.detectChanges();

      drag(fixture, 300, 200);

      expect(fixture.componentInstance.dismissals()).toBe(0);
      expect((query(fixture, '.panel') as HTMLElement).style.transform).toBe(
        ''
      );
    });

    it('stays out of the focus trap', async () => {
      // Dragging is a convenience on top of Escape, Cancel and the back button. A
      // fourth control, first in document order, would take the field's focus.
      const fixture = await render(FirstControlSheetHost);
      const grabber = query(fixture, '.grabber') as HTMLElement;

      expect(grabber.getAttribute('aria-hidden')).toBe('true');
      expect(grabber.hasAttribute('tabindex')).toBe(false);
      expect(document.activeElement).toBe(query(fixture, '.first'));
    });
  });

  /**
   * The overlap this plan fixes is a layout fact, and jsdom has neither layout nor the
   * component's stylesheet: nothing here can see a bar painted over a row, and asking
   * for the body's `overflow-y` answers the empty string. What it can see is the
   * structure that makes the overlap impossible, which is that the footer is not inside
   * the element that scrolls. That is the property, and the pixels follow from it.
   */
  describe('the body and the footer (plan 0040)', () => {
    it('projects into the body, and draws no footer when none was asked for', async () => {
      // The cheapest evidence that the nine sheets not touched by this plan were not
      // touched: a regression in them is a layout change nothing else would catch.
      const fixture = await render();
      const body = query(fixture, '.sheet-body') as HTMLElement;

      expect(query(fixture, '.sheet-footer')).toBeNull();
      expect(body).not.toBeNull();
      expect(body.contains(query(fixture, '.first'))).toBe(true);
      expect(body.contains(query(fixture, '.last'))).toBe(true);
    });

    it('answers with the element that scrolls', async () => {
      // What a sheet measures when it follows the scrollbar. The comments sheet reads
      // it to decide whether to stick to the newest comment, and pointing that at the
      // wrong element fails silently rather than loudly.
      const fixture = await render();
      const shell = fixture.debugElement.query(By.directive(SheetShell))
        .componentInstance as SheetShell;

      expect(shell.body().nativeElement).toBe(query(fixture, '.sheet-body'));
    });

    it('keeps a projected footer outside the scrollport', async () => {
      const fixture = await renderWithFooter();
      const body = query(fixture, '.sheet-body') as HTMLElement;
      const footer = query(fixture, '.sheet-footer') as HTMLElement;

      expect(footer).not.toBeNull();
      expect(footer.querySelector('.save')).not.toBeNull();
      // The whole point: what the footer covers is nothing, because what scrolls under
      // it is not under it.
      expect(body.contains(footer)).toBe(false);
      expect(body.contains(query(fixture, '.row'))).toBe(true);
    });

    it('leaves the body projecting everything the footer did not claim', async () => {
      // A selective slot takes its node from wherever it appears in the caller's
      // template, so a footer written last still reads in the order it is drawn.
      const fixture = await renderWithFooter();
      const body = query(fixture, '.sheet-body') as HTMLElement;

      expect(body.querySelector('.actions')).toBeNull();
      expect(body.querySelector('#footer-host-title')).not.toBeNull();
    });
  });
});

/** What the list page of the specs below draws, held outside it so a sheet can change it. */
const listPage = { row: signal(true), taken: signal(false) };

/** The bar every page has, which stays when the page beneath a sheet changes. */
@Component({
  selector: 'lib-sheet-focus-app',
  imports: [RouterOutlet],
  template: `<button class="bar" type="button">Menu</button><router-outlet />`,
})
class FocusApp {}

@Component({
  selector: 'lib-sheet-focus-list',
  imports: [RouterOutlet],
  template: `
    @if (row()) {
      <button class="row" type="button">Milk</button>
    }
    <button class="other" type="button">Filter</button>
    <router-outlet />
  `,
})
class FocusList {
  protected readonly row = listPage.row;
}

/** A sheet that leaves in each of the ways a sheet of the app leaves. */
@Component({
  selector: 'lib-sheet-focus-sheet',
  imports: [SheetShell],
  template: `
    @if (taken()) {
      <p class="instead">Something else</p>
    } @else {
      <lib-sheet-shell (dismiss)="save()" labelledBy="focus-title">
        <h2 id="focus-title">{{ name }}</h2>
        <button (click)="save()" class="save" type="button">Save</button>
      </lib-sheet-shell>
    }
  `,
})
class FocusSheet {
  private readonly _sheets = inject(SheetNavigation);
  protected readonly name = inject(ActivatedRoute).snapshot.url.join('/');
  protected readonly taken = listPage.taken;

  protected save(): void {
    void this._sheets.dismiss('/lists/a');
  }
}

/** Velista `0225`: focus goes back to the opener however the sheet leaves. */
describe('SheetShell: focus once the sheet has gone', () => {
  let fixture: ComponentFixture<FocusApp>;
  let router: Router;

  const at = (selector: string) => query(fixture, selector) as HTMLElement;
  const focused = () => document.activeElement;

  /** A pop hands back no promise, so the navigation it starts gets a macrotask. */
  async function settle(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  }

  async function go(url: string): Promise<void> {
    await router.navigateByUrl(url);
    await settle();
  }

  /** Open a sheet with a press on `opener`, which a browser focuses first. */
  async function openFrom(
    opener: string,
    url = '/lists/a/sheet/line'
  ): Promise<void> {
    at(opener).focus();
    await go(url);
    expect(focused()).toBe(at('.panel'));
  }

  beforeEach(async () => {
    listPage.row.set(true);
    listPage.taken.set(false);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideLocationMocks(),
        provideRouter([
          {
            path: 'lists/:id',
            component: FocusList,
            children: ['line', 'category'].map((name) => ({
              path: `sheet/${name}`,
              component: FocusSheet,
              canDeactivate: [sheetFallGuard],
            })),
          },
          { path: 'home', component: FocusList },
        ]),
      ],
    });
    TestBed.inject(AppHistory).watch();
    router = TestBed.inject(Router);
    router.initialNavigation();
    fixture = TestBed.createComponent(FocusApp);
    await go('/home');
    await go('/lists/a');
  });

  afterEach(() => fixture.destroy());

  it('returns to the opener after a save that pops the sheet', async () => {
    await openFrom('.row');
    at('.save').focus();
    at('.save').click();
    await settle();

    expect(at('.panel')).toBeNull();
    expect(focused()).toBe(at('.row'));
  });

  it('returns to the opener when the save replaces the sheet with its page', async () => {
    await openFrom('.row');
    await TestBed.inject(SheetNavigation).leaveTo('/lists/a?done=1');
    await settle();

    expect(at('.panel')).toBeNull();
    expect(focused()).toBe(at('.row'));
  });

  it('returns to the opener when the sheet closes itself with nothing pressed', async () => {
    await openFrom('.other');
    // The line gained a product, say: the row went, and the opener did not.
    listPage.row.set(false);
    await TestBed.inject(SheetNavigation).dismiss('/lists/a');
    await settle();

    expect(focused()).toBe(at('.other'));
  });

  it('returns to the opener on the back button of the browser', async () => {
    await openFrom('.row');
    TestBed.inject(Location).back();
    await settle();

    expect(at('.panel')).toBeNull();
    expect(focused()).toBe(at('.row'));
  });

  it('returns to the opener on Escape, as before', async () => {
    await openFrom('.row');
    at('.panel').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(focused()).toBe(at('.row'));
    await settle();

    expect(at('.panel')).toBeNull();
    expect(focused()).toBe(at('.row'));
  });

  it('gives nothing back when the opener has gone, as a dismiss does', async () => {
    await openFrom('.row');
    listPage.row.set(false);
    at('.save').click();
    await settle();

    expect(at('.panel')).toBeNull();
    expect(focused()).toBe(document.body);
  });

  it.each([
    ['another page', '/home'],
    // The router keeps the page component here, so its button is still there.
    ['the same page about another list', '/lists/b'],
  ])('takes no focus when the sheet leaves to %s', async (_where, url) => {
    for (const opener of ['.bar', '.row']) {
      await go('/lists/a');
      await openFrom(opener);
      await TestBed.inject(SheetNavigation).leaveTo(url);
      await settle();

      expect(at('.panel')).toBeNull();
      expect(focused()).toBe(document.body);
    }
  });

  it('leaves focus where the page put it', async () => {
    await openFrom('.row');
    const moved = router.events.subscribe(() => {
      if (at('.panel') === null) {
        at('.other').focus();
      }
    });
    at('.save').click();
    await settle();
    moved.unsubscribe();

    expect(focused()).toBe(at('.other'));
  });

  it('takes no focus while the route of the sheet draws something else', async () => {
    await openFrom('.row');
    listPage.taken.set(true);
    await settle();

    expect(at('.instead')).not.toBeNull();
    expect(focused()).toBe(document.body);
  });

  it('returns into the sheet beneath, and from there to the first opener', async () => {
    await openFrom('.row');
    at('.save').focus();
    await go('/lists/a/sheet/category');
    expect(at('h2').textContent).toContain('category');
    expect(focused()).toBe(at('.panel'));

    at('.save').click();
    await settle();
    expect(at('h2').textContent).toContain('line');
    expect(focused()).toBe(at('.panel'));

    at('.save').click();
    await settle();
    expect(at('.panel')).toBeNull();
    expect(focused()).toBe(at('.row'));
  });
});
