import { TestBed } from '@angular/core/testing';
import qrcode from 'qrcode-generator';
import { drawQr, loadQrEncoder, QrCode } from './qr-code';

const ADDRESS = 'https://velista.app/join/k3Yq8ZtWn2RbV7dHxA4mPs';

async function render(text: string) {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [QrCode],
  }).compileComponents();
  const fixture = TestBed.createComponent(QrCode);
  fixture.componentRef.setInput('text', text);
  fixture.componentRef.setInput('label', 'A code to scan');
  fixture.detectChanges();
  await loadQrEncoder();
  for (let i = 0; i < 3; i++) await Promise.resolve();
  fixture.detectChanges();
  return fixture;
}

describe('QrCode', () => {
  it('draws exactly the modules the encoder makes of the text it is given', async () => {
    const fixture = await render(ADDRESS);
    const svg = (fixture.nativeElement as HTMLElement).querySelector('svg');
    const path = svg?.querySelector('path')?.getAttribute('d');

    // Encoded again here, with the library itself rather than through the
    // component's loader: the picture holds this address and nothing else.
    const expected = drawQr(qrcode, ADDRESS);
    expect(path).toBe(expected.path);
    expect(svg?.getAttribute('viewBox')).toBe(
      `0 0 ${expected.size} ${expected.size}`
    );
    expect(path).not.toBe(drawQr(qrcode, `${ADDRESS}x`).path);
  });

  it('keeps the standard quiet zone around the code', () => {
    const code = qrcode(0, 'M');
    code.addData(ADDRESS, 'Byte');
    code.make();

    expect(drawQr(qrcode, ADDRESS).size).toBe(code.getModuleCount() + 8);
    // The top left finder square starts four modules in.
    expect(drawQr(qrcode, ADDRESS).path.startsWith('M4 4h1v1h-1z')).toBe(true);
  });

  it('is a named picture, and draws nothing for no text', async () => {
    const named = await render(ADDRESS);
    const svg = (named.nativeElement as HTMLElement).querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe('A code to scan');

    const empty = await render('');
    expect(
      (empty.nativeElement as HTMLElement).querySelector('svg')
    ).toBeNull();
  });
});
