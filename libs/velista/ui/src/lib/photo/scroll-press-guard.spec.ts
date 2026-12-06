import {
  SETTLE_MS,
  SLOP_PX,
  ScrollPressGuard,
  scrollClock,
  type ScrollClock,
} from './scroll-press-guard';

/**
 * A tap opens; a touch that was meant to scroll does not. The time is the
 * `performance.now()` the guard reads, set by hand.
 */
describe('ScrollPressGuard', () => {
  let time = 0;
  let lastScroll = Number.NEGATIVE_INFINITY;
  const clock: ScrollClock = { last: () => lastScroll };

  beforeEach(() => {
    time = 1000;
    lastScroll = Number.NEGATIVE_INFINITY;
    jest.spyOn(performance, 'now').mockImplementation(() => time);
  });

  afterEach(() => jest.restoreAllMocks());

  /** A jsdom with no `PointerEvent`: a mouse event carrying its pointer type. */
  function pointer(pointerType: string, x = 20, y = 20): PointerEvent {
    const event = new MouseEvent('pointerdown', { clientX: x, clientY: y });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    return event as PointerEvent;
  }

  function click(x = 20, y = 20, detail = 1): MouseEvent {
    return new MouseEvent('click', { clientX: x, clientY: y, detail });
  }

  it('lets a tap through', () => {
    const guard = new ScrollPressGuard(clock);

    guard.down(pointer('touch'));
    time += 80;

    expect(guard.allows(click())).toBe(true);
  });

  it('refuses a tap that stops a fling', () => {
    const guard = new ScrollPressGuard(clock);

    lastScroll = time - 16;
    guard.down(pointer('touch'));
    time += 80;

    expect(guard.allows(click())).toBe(false);
  });

  it('lets a tap through once the page has settled', () => {
    const guard = new ScrollPressGuard(clock);

    lastScroll = time - SETTLE_MS - 1;
    guard.down(pointer('touch'));

    expect(guard.allows(click())).toBe(true);
  });

  it('refuses a press during which the page scrolled', () => {
    const guard = new ScrollPressGuard(clock);

    guard.down(pointer('touch'));
    time += 40;
    lastScroll = time;
    time += 40;

    expect(guard.allows(click())).toBe(false);
  });

  it('refuses a finger that travelled past the slop, and not one inside it', () => {
    const guard = new ScrollPressGuard(clock);

    guard.down(pointer('pen', 20, 20));
    expect(guard.allows(click(20, 20 + SLOP_PX + 1))).toBe(false);

    guard.down(pointer('touch', 20, 20));
    expect(guard.allows(click(20 + SLOP_PX, 20))).toBe(true);
  });

  it('never checks a mouse or a keyboard', () => {
    const guard = new ScrollPressGuard(clock);

    lastScroll = time;
    guard.down(pointer('mouse'));
    expect(guard.allows(click(200, 200))).toBe(true);

    guard.down(pointer('touch'));
    expect(guard.allows(click(0, 0, 0))).toBe(true);

    expect(guard.allows(click(0, 0, 0))).toBe(true);
  });

  it('forgets a press the browser took for a scroll', () => {
    const guard = new ScrollPressGuard(clock);

    lastScroll = time;
    guard.down(pointer('touch'));
    guard.cancel();

    expect(guard.allows(click(0, 0, 0))).toBe(true);
  });

  it('hears a scroll from any container, with one listener per document', () => {
    const doc = document.implementation.createHTMLDocument();
    const listen = jest.spyOn(doc, 'addEventListener');

    const first = scrollClock(doc);
    expect(scrollClock(doc)).toBe(first);
    expect(listen).toHaveBeenCalledTimes(1);
    expect(first.last()).toBe(Number.NEGATIVE_INFINITY);

    const list = doc.createElement('div');
    doc.body.append(list);
    time = 4321;
    list.dispatchEvent(new Event('scroll'));

    expect(first.last()).toBe(4321);
  });
});
