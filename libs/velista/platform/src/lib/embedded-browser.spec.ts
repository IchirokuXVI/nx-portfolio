import { TestBed } from '@angular/core/testing';
import { APP_RUNTIME } from './app-runtime';
import { BrowserFacade } from './browser-facade';
import { EmbeddedBrowser, isEmbeddedBrowserAgent } from './embedded-browser';

const INSTAGRAM =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 Instagram 312.0.0.32.112 Android';
const FACEBOOK =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/445.0.0.35.117;FBBV/1]';
const LINE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/13.21.0';
const WECHAT =
  'Mozilla/5.0 (Linux; Android 13; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0 Mobile Safari/537.36 MicroMessenger/8.0.42';
const CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
/** Velista's own Android shell: a WebView, and not one of the embedding apps. */
const VELISTA_SHELL =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36';

describe('isEmbeddedBrowserAgent', () => {
  it.each([
    ['Instagram', INSTAGRAM],
    ['Facebook', FACEBOOK],
    ['Line', LINE],
    ['WeChat', WECHAT],
  ])('knows the browser %s embeds', (_name, agent) => {
    expect(isEmbeddedBrowserAgent(agent)).toBe(true);
  });

  it.each([
    ['Chrome', CHROME],
    ['Safari', SAFARI],
    ['a plain WebView', VELISTA_SHELL],
    ['nothing', ''],
  ])('reads %s as a browser Google signs in on', (_name, agent) => {
    expect(isEmbeddedBrowserAgent(agent)).toBe(false);
  });
});

describe('EmbeddedBrowser', () => {
  function activeWith(agent: string, runtime: 'web' | 'native'): boolean {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: APP_RUNTIME, useValue: runtime },
        {
          provide: BrowserFacade,
          useValue: { window: { navigator: { userAgent: agent } } },
        },
      ],
    });
    return TestBed.inject(EmbeddedBrowser).active;
  }

  it('is true on the web inside a chat app', () => {
    expect(activeWith(INSTAGRAM, 'web')).toBe(true);
  });

  it('is never true in the native shell, whatever the agent says', () => {
    expect(activeWith(INSTAGRAM, 'native')).toBe(false);
    expect(activeWith(VELISTA_SHELL, 'native')).toBe(false);
  });

  it('is false with no window, as under a server render', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: BrowserFacade, useValue: { window: null } }],
    });
    expect(TestBed.inject(EmbeddedBrowser).active).toBe(false);
  });
});
