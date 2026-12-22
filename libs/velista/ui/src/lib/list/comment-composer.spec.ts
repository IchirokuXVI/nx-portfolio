import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { RokuTranslatorTestingModule } from '@portfolio/localization/rokutranslator-angular';
import type { RecordedAudio } from '@portfolio/velista/models';
import {
  AUDIO_CAPTURE,
  AudioRecorder,
  RECORDING_LIMITS,
  type AudioCaptureI,
  type AudioCaptureSession,
} from '@portfolio/velista/platform';
import { CommentComposer } from './comment-composer';

/**
 * Plan 0041: the comment composer records the way the assistant does.
 *
 * The thresholds are injected and tiny here, which is the whole reason
 * `RECORDING_LIMITS` is a token: the warning and the cap both have to be reachable
 * without waiting a real minute, and the arithmetic is the same at six seconds as
 * it is at sixty.
 */
const WARN_AT = 6;
const MAX = 10;

const RECORDING = new Blob(['audio'], { type: 'audio/webm' });

function fakeCapture(overrides: Partial<AudioCaptureI> = {}): AudioCaptureI {
  const session: AudioCaptureSession = {
    pause: jest.fn(),
    resume: jest.fn(),
    stop: jest.fn().mockResolvedValue(RECORDING),
    close: jest.fn(),
  };

  return {
    supported: () => true,
    open: () => Promise.resolve(session),
    ...overrides,
  };
}

async function render(
  capture: AudioCaptureI = fakeCapture()
): Promise<ComponentFixture<CommentComposer>> {
  TestBed.resetTestingModule();

  await TestBed.configureTestingModule({
    imports: [CommentComposer, RokuTranslatorTestingModule.forTesting()],
    providers: [
      AudioRecorder,
      { provide: AUDIO_CAPTURE, useValue: capture },
      {
        provide: RECORDING_LIMITS,
        useValue: { warnAtSeconds: WARN_AT, maxSeconds: MAX },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(CommentComposer);
  fixture.detectChanges();

  return fixture;
}

function host(fixture: ComponentFixture<CommentComposer>): HTMLElement {
  return fixture.nativeElement as HTMLElement;
}

/** The button in the bottom right, whichever component is drawing it. */
function action(fixture: ComponentFixture<CommentComposer>): HTMLButtonElement {
  const button = host(fixture).querySelector<HTMLButtonElement>('.send, .stop');
  if (button === null) {
    throw new Error('the one button is not rendered');
  }
  return button;
}

function field(
  fixture: ComponentFixture<CommentComposer>
): HTMLTextAreaElement | null {
  return host(fixture).querySelector<HTMLTextAreaElement>('textarea.field');
}

function type(fixture: ComponentFixture<CommentComposer>, text: string): void {
  const box = field(fixture);
  if (box === null) {
    throw new Error('there is no field to type into');
  }
  box.value = text;
  box.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

/**
 * Press the one button and let its promises settle.
 *
 * Microtasks rather than `whenStable`, because half of these run under fake timers
 * and `whenStable` waits on a real one, which never fires.
 */
async function press(
  fixture: ComponentFixture<CommentComposer>
): Promise<void> {
  action(fixture).click();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  fixture.detectChanges();
}

function glyph(fixture: ComponentFixture<CommentComposer>): string {
  const icons = ['lib-mic-icon', 'lib-send-icon', 'lib-stop-icon'];

  return (
    icons.find((icon) => action(fixture).querySelector(icon) !== null) ??
    'nothing'
  );
}

describe('CommentComposer', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('one button, two jobs', () => {
    it('is a microphone on an empty field', async () => {
      const fixture = await render();

      expect(glyph(fixture)).toBe('lib-mic-icon');
    });

    it('becomes send the moment anything is typed, and back again', async () => {
      const fixture = await render();

      type(fixture, 'Get the big one');
      expect(glyph(fixture)).toBe('lib-send-icon');

      type(fixture, '');
      expect(glyph(fixture)).toBe('lib-mic-icon');
    });

    it('draws the recording row over the field while recording', async () => {
      const fixture = await render();

      await press(fixture);

      expect(host(fixture).querySelector('lib-recording-row')).not.toBeNull();
      expect(field(fixture)).toBeNull();
      expect(glyph(fixture)).toBe('lib-stop-icon');
    });
  });

  describe('stop sends', () => {
    it('emits the recording on one press, with no second press', async () => {
      // Plan 0039 held it for a second press; that rule is about the cap, not the
      // button (plan 0041, section 3).
      const fixture = await render();
      const recorded: RecordedAudio[] = [];
      fixture.componentInstance.recorded.subscribe((one) => recorded.push(one));

      await press(fixture);
      await press(fixture);

      expect(recorded).toHaveLength(1);
      expect(recorded[0].blob).toBe(RECORDING);
      expect(recorded[0].mimeType).toBe('audio/webm');
    });

    it('says so rather than sending when the recording came out empty', async () => {
      const fixture = await render(
        fakeCapture({
          open: () =>
            Promise.resolve({
              pause: jest.fn(),
              resume: jest.fn(),
              stop: jest.fn().mockResolvedValue(new Blob([])),
              close: jest.fn(),
            }),
        })
      );
      const recorded: RecordedAudio[] = [];
      fixture.componentInstance.recorded.subscribe((one) => recorded.push(one));

      await press(fixture);
      await press(fixture);

      expect(recorded).toHaveLength(0);
      expect(host(fixture).querySelector('.error')?.textContent).toContain(
        'recordingEmpty'
      );
    });
  });

  describe('the cap', () => {
    it('warns before it, and keeps recording', async () => {
      jest.useFakeTimers();
      const fixture = await render();

      await press(fixture);
      jest.advanceTimersByTime(WARN_AT * 1000);
      fixture.detectChanges();

      expect(host(fixture).querySelector('.notice')?.textContent).toContain(
        'left'
      );
      expect(host(fixture).querySelector('.dot.live')).not.toBeNull();
    });

    it('holds at it rather than sending, and both ways out stay live', async () => {
      // The cap stops the recording; the person stops the message. A recording that
      // ends because a timer ran out was never agreed to (plan 0041, section 3).
      jest.useFakeTimers();
      const fixture = await render();
      const recorded: RecordedAudio[] = [];
      fixture.componentInstance.recorded.subscribe((one) => recorded.push(one));

      await press(fixture);
      jest.advanceTimersByTime(MAX * 1000);
      fixture.detectChanges();

      expect(recorded).toHaveLength(0);
      expect(host(fixture).querySelector('.notice')?.textContent).toContain(
        'pressStop'
      );
      expect(
        host(fixture).querySelector<HTMLButtonElement>('.discard')?.disabled
      ).toBe(false);
      expect(glyph(fixture)).toBe('lib-stop-icon');
    });
  });

  describe('the trash', () => {
    it('throws the recording away and emits nothing', async () => {
      const fixture = await render();
      const recorded: RecordedAudio[] = [];
      fixture.componentInstance.recorded.subscribe((one) => recorded.push(one));

      await press(fixture);
      host(fixture).querySelector<HTMLButtonElement>('.discard')?.click();
      fixture.detectChanges();

      expect(recorded).toHaveLength(0);
      expect(host(fixture).querySelector('lib-recording-row')).toBeNull();
    });

    it('gives the composer back, ready to use', async () => {
      // Not "keeps what was typed": with one button doing both jobs, a field with
      // anything in it draws a send, so there is no way to start a recording without
      // an empty field in the first place. Asserting the text survived would be
      // asserting something about a state nobody can reach.
      const fixture = await render();

      await press(fixture);
      host(fixture).querySelector<HTMLButtonElement>('.discard')?.click();
      fixture.detectChanges();

      expect(field(fixture)).not.toBeNull();
      expect(glyph(fixture)).toBe('lib-mic-icon');
      expect(host(fixture).querySelector('.error')).toBeNull();
    });
  });

  describe('a failed send keeps the recording', () => {
    it('offers a retry that sends the same bytes', async () => {
      // The assertion that matters most in plan 0039, and it has to keep passing
      // across the change that removed the state it used to be held in.
      const fixture = await render();
      const recorded: RecordedAudio[] = [];
      fixture.componentInstance.recorded.subscribe((one) => recorded.push(one));

      await press(fixture);
      await press(fixture);
      expect(recorded).toHaveLength(1);

      // What the container does on failure: say what went wrong, and clear nothing.
      fixture.componentInstance.reportError({
        key: 'list.error.failed',
        text: null,
        kind: 'retry',
      });
      fixture.detectChanges();

      const retry = host(fixture).querySelector<HTMLButtonElement>('.retry');
      expect(retry).not.toBeNull();
      // With no hint, as it always was (velista 0212): nothing added.
      expect(retry?.hasAttribute('aria-disabled')).toBe(false);
      expect(retry?.hasAttribute('aria-describedby')).toBe(false);
      expect(retry?.disabled).toBe(false);

      retry?.click();
      fixture.detectChanges();

      expect(recorded).toHaveLength(2);
      expect(recorded[1]).toBe(recorded[0]);
    });

    it('offers no retry when there is no recording to retry with', async () => {
      const fixture = await render();

      fixture.componentInstance.reportError({
        key: 'list.error.failed',
        text: null,
        kind: 'retry',
      });
      fixture.detectChanges();

      expect(host(fixture).querySelector('.retry')).toBeNull();
    });

    it('drops the held recording once the container confirms a send', async () => {
      const fixture = await render();

      await press(fixture);
      await press(fixture);
      fixture.componentInstance.clear();
      fixture.componentInstance.reportError({
        key: 'list.error.failed',
        text: null,
        kind: 'retry',
      });
      fixture.detectChanges();

      expect(host(fixture).querySelector('.retry')).toBeNull();
    });
  });

  describe('with no microphone (velista 0174)', () => {
    async function withoutVoice(capture: AudioCaptureI = fakeCapture()) {
      const fixture = await render(capture);
      fixture.componentRef.setInput('voice', false);
      fixture.detectChanges();
      return fixture;
    }

    it('draws send on an empty field, held until something is typed', async () => {
      const fixture = await withoutVoice();

      expect(glyph(fixture)).toBe('lib-send-icon');
      expect(action(fixture).disabled).toBe(true);
      expect(action(fixture).getAttribute('aria-label')).toBe(
        'list.comments.send'
      );
      expect(host(fixture).querySelector('lib-mic-icon')).toBeNull();
    });

    it('never reaches the recorder on a press', async () => {
      const open = jest.fn();
      const fixture = await withoutVoice(fakeCapture({ open }));
      const recorder = TestBed.inject(AudioRecorder);
      const start = jest.spyOn(recorder, 'start');

      await press(fixture);
      fixture.componentInstance.press();
      await Promise.resolve();

      expect(start).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(recorder.state()).toBe('idle');
      expect(host(fixture).querySelector('.error')).toBeNull();
    });

    it('sends what was typed, as before', async () => {
      const fixture = await withoutVoice();
      const sent: string[] = [];
      fixture.componentInstance.submitted.subscribe((body) => sent.push(body));

      type(fixture, 'The green one, not the red');
      expect(action(fixture).disabled).toBe(false);
      await press(fixture);

      expect(sent).toEqual(['The green one, not the red']);
    });

    it('works with no recorder provided at all', async () => {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [CommentComposer, RokuTranslatorTestingModule.forTesting()],
      }).compileComponents();

      const fixture = TestBed.createComponent(CommentComposer);
      fixture.componentRef.setInput('voice', false);
      fixture.detectChanges();
      const sent: string[] = [];
      fixture.componentInstance.submitted.subscribe((body) => sent.push(body));

      type(fixture, 'Two of these');
      await press(fixture);

      expect(sent).toEqual(['Two of these']);
    });
  });

  describe('when the microphone is not available', () => {
    it('says so and leaves the field working', async () => {
      const fixture = await render(
        fakeCapture({ open: () => Promise.reject(new Error('denied')) })
      );

      await press(fixture);

      expect(host(fixture).querySelector('.error')?.textContent).toContain(
        'micRefused'
      );
      expect(field(fixture)).not.toBeNull();
    });
  });

  describe('a blocked button (velista 0212)', () => {
    it('with no hint draws and behaves as it always did', async () => {
      const fixture = await render();

      expect(action(fixture).hasAttribute('aria-disabled')).toBe(false);
      expect(action(fixture).hasAttribute('aria-describedby')).toBe(false);
      expect(action(fixture).disabled).toBe(false);
      expect(host(fixture).querySelector('.hint')).toBeNull();

      const sent: string[] = [];
      fixture.componentInstance.submitted.subscribe((body) => sent.push(body));
      type(fixture, 'Get the big one');
      await press(fixture);

      expect(sent).toEqual(['Get the big one']);
    });

    it('with no hint keeps the native disabled of an empty field without voice', async () => {
      const fixture = await render();
      fixture.componentRef.setInput('voice', false);
      fixture.detectChanges();

      expect(action(fixture).disabled).toBe(true);
      expect(action(fixture).hasAttribute('aria-disabled')).toBe(false);
    });

    it('is off with aria-disabled and names the hint drawn under the field', async () => {
      const fixture = await render();
      fixture.componentRef.setInput('blockedHint', 'Choose a list first');
      fixture.detectChanges();

      const hint = host(fixture).querySelector<HTMLElement>('.hint');
      expect(hint?.textContent?.trim()).toBe('Choose a list first');
      expect(action(fixture).getAttribute('aria-disabled')).toBe('true');
      expect(action(fixture).getAttribute('aria-describedby')).toBe(hint?.id);
      expect(hint?.id).not.toBe('');
      // In the tab order still, so the hint is heard on the button.
      expect(action(fixture).disabled).toBe(false);
    });

    it('says a hint that appears in a polite region that was there, empty, before it', async () => {
      const fixture = await render();

      // Drawn with no hint, so a composer that never gets one announces nothing.
      const region =
        host(fixture).querySelector<HTMLElement>('[role="status"]');
      expect(region).not.toBeNull();
      expect(region?.getAttribute('aria-live')).toBe('polite');
      expect(region?.textContent?.trim()).toBe('');

      fixture.componentRef.setInput('blockedHint', 'Choose a list first');
      fixture.detectChanges();

      expect(host(fixture).querySelector('[role="status"]')).toBe(region);
      expect(region?.querySelector('.hint')?.textContent?.trim()).toBe(
        'Choose a list first'
      );
    });

    it('keeps the region through a recording, empty while it runs, so the hint after it is said', async () => {
      const fixture = await render();
      const region =
        host(fixture).querySelector<HTMLElement>('[role="status"]');
      expect(region).not.toBeNull();

      await press(fixture);
      expect(host(fixture).querySelector('lib-recording-row')).not.toBeNull();
      expect(host(fixture).querySelector('[role="status"]')).toBe(region);

      // A hint that comes while the recording runs is held back until it ends.
      fixture.componentRef.setInput('blockedHint', 'Choose a list first');
      fixture.detectChanges();
      expect(region?.textContent?.trim()).toBe('');

      fixture.componentInstance.discard();
      fixture.detectChanges();

      expect(host(fixture).querySelector('[role="status"]')).toBe(region);
      expect(region?.isConnected).toBe(true);
      expect(region?.querySelector('.hint')?.textContent?.trim()).toBe(
        'Choose a list first'
      );
      expect(action(fixture).getAttribute('aria-describedby')).toBe(
        region?.querySelector('.hint')?.id
      );
    });

    it('keeps a recording unsent with no error, and its Send again sends it once unblocked', async () => {
      const fixture = await render();
      const recorded: RecordedAudio[] = [];
      fixture.componentInstance.recorded.subscribe((one) => recorded.push(one));

      await press(fixture);
      fixture.componentRef.setInput('blockedHint', 'Choose a list first');
      await press(fixture);
      fixture.componentInstance.keepUnsent();
      fixture.detectChanges();

      expect(host(fixture).querySelector('.error')).toBeNull();
      expect(
        host(fixture).textContent?.split('Choose a list first')
      ).toHaveLength(2);
      const again = host(fixture).querySelector<HTMLButtonElement>('.retry');
      expect(again?.textContent).toContain('list.comments.sendAgain');
      expect(again?.getAttribute('aria-disabled')).toBe('true');
      // The line says what is held, and the button names it and the hint.
      const said = host(fixture).querySelector<HTMLElement>('.held span');
      expect(said?.textContent?.trim()).toBe('list.comments.notSent');
      const hintId = host(fixture).querySelector<HTMLElement>('.hint')?.id;
      expect(again?.getAttribute('aria-describedby')).toBe(
        `${said?.id} ${hintId}`
      );
      again?.click();
      expect(recorded).toHaveLength(1);

      fixture.componentRef.setInput('blockedHint', null);
      fixture.detectChanges();
      expect(again?.hasAttribute('aria-disabled')).toBe(false);
      expect(again?.getAttribute('aria-describedby')).toBe(said?.id);
      again?.click();
      fixture.detectChanges();

      expect(recorded).toHaveLength(2);
      expect(recorded[1]).toBe(recorded[0]);
      // On its way: no second Send again while it uploads.
      expect(host(fixture).querySelector('.retry')).toBeNull();
    });

    it('ignores a press on an empty field, and starts no recording', async () => {
      const open = jest.fn(fakeCapture().open);
      const fixture = await render(fakeCapture({ open }));
      fixture.componentRef.setInput('blockedHint', 'Choose a list first');
      fixture.detectChanges();

      await press(fixture);

      expect(open).not.toHaveBeenCalled();
      expect(TestBed.inject(AudioRecorder).state()).toBe('idle');
      expect(field(fixture)).not.toBeNull();
    });

    it('ignores a press with text typed, keeps the text, and sends it once unblocked', async () => {
      const fixture = await render();
      fixture.componentRef.setInput('blockedHint', 'Choose a list first');
      fixture.detectChanges();
      const sent: string[] = [];
      fixture.componentInstance.submitted.subscribe((body) => sent.push(body));

      type(fixture, 'Two packs');
      await press(fixture);

      expect(sent).toEqual([]);
      expect(field(fixture)?.value).toBe('Two packs');

      fixture.componentRef.setInput('blockedHint', null);
      fixture.detectChanges();
      expect(action(fixture).hasAttribute('aria-disabled')).toBe(false);
      expect(host(fixture).querySelector('.hint')).toBeNull();
      await press(fixture);

      expect(sent).toEqual(['Two packs']);
    });

    it('takes an empty hint as no hint: no attribute names a line that is not drawn', async () => {
      const fixture = await render();
      fixture.componentRef.setInput('blockedHint', '');
      fixture.detectChanges();
      const sent: string[] = [];
      fixture.componentInstance.submitted.subscribe((body) => sent.push(body));

      expect(host(fixture).querySelector('.hint')).toBeNull();
      expect(action(fixture).hasAttribute('aria-disabled')).toBe(false);
      expect(action(fixture).hasAttribute('aria-describedby')).toBe(false);

      type(fixture, 'Get the big one');
      await press(fixture);

      expect(sent).toEqual(['Get the big one']);
    });

    it('sends nothing on a retry while blocked, and sends the held bytes once unblocked', async () => {
      const fixture = await render();
      const recorded: RecordedAudio[] = [];
      fixture.componentInstance.recorded.subscribe((one) => recorded.push(one));

      await press(fixture);
      await press(fixture);
      expect(recorded).toHaveLength(1);
      fixture.componentInstance.reportError({
        key: 'list.error.failed',
        text: null,
        kind: 'retry',
      });
      fixture.componentRef.setInput('blockedHint', 'Choose a list first');
      fixture.detectChanges();

      // Off as the held line's Send again is, naming the hint, still focusable.
      const retry = host(fixture).querySelector<HTMLButtonElement>('.retry');
      const hint = host(fixture).querySelector<HTMLElement>('.hint');
      expect(retry?.getAttribute('aria-disabled')).toBe('true');
      expect(retry?.getAttribute('aria-describedby')).toBe(hint?.id);
      expect(retry?.disabled).toBe(false);

      retry?.click();
      fixture.componentInstance.retry();
      fixture.detectChanges();
      expect(recorded).toHaveLength(1);

      fixture.componentRef.setInput('blockedHint', null);
      fixture.detectChanges();
      expect(retry?.hasAttribute('aria-disabled')).toBe(false);
      expect(retry?.hasAttribute('aria-describedby')).toBe(false);
      fixture.componentInstance.retry();

      expect(recorded).toHaveLength(2);
      expect(recorded[1]).toBe(recorded[0]);
    });
  });
});
