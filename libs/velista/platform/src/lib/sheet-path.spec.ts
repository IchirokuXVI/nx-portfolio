import { pageUnderSheet } from './sheet-path';

describe('pageUnderSheet', () => {
  it.each([
    ['/en/lists/a/sheet/lines/l1/category', '/en/lists/a'],
    ['/en/lists/a/lines/l1/sheet/category?from=x', '/en/lists/a/lines/l1'],
    ['/en/lists/a?search=1#top', '/en/lists/a'],
    ['/en/sheets/a', '/en/sheets/a'],
    ['/', '/'],
  ])('reads the page of %s', (url, page) => {
    expect(pageUnderSheet(url)).toBe(page);
  });
});
