import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Copy the owner approved, read from the shipped files: the Spanish sentence said
 * when a line hides at 0 carries no gender, whatever the name is (velista `0192`,
 * 2026-11-17), the words of the view picker (velista `0202`, 2026-11-22), and
 * the heading of the section that buys for another list (velista `0210`,
 * 2026-11-30), and the words of a refusal (velista `0228`, 2026-12-22 and
 * 2026-12-23).
 */
interface Refused {
  readonly error: { readonly refused: string };
}

describe('copy the owner ruled on', () => {
  const copy = (locale: 'en' | 'es') =>
    JSON.parse(
      readFileSync(join(__dirname, `../../assets/i18n/${locale}.json`), 'utf8')
    ) as {
      account: Record<string, unknown> & Refused;
      auth: { error: { badCredentials: string } };
      basket: {
        entries: { otherHeading: string; buyChanged: string };
      } & Refused;
      entry: { error: { signedOut: string; createClash: string } } & Refused;
      list: { line: { hiddenAtZero: string; failed: string } } & Refused;
      zone: Refused;
      view: Record<string, string>;
    };

  it('heads the section that buys for another list as the owner renamed it (velista 0210, spec 8)', () => {
    expect(copy('es').basket.entries.otherHeading).toBe(
      'Comprar para otra lista'
    );
    expect(copy('en').basket.entries.otherHeading).toBe('Buy for another list');
  });

  it('names the view picker and its two views as the mock draws them', () => {
    expect(copy('en').view).toEqual({
      title: 'View',
      default: 'Default',
      compact: 'Compact',
      compactHint: 'More rows on the screen',
    });
    expect(copy('es').view).toEqual({
      title: 'Vista',
      default: 'Normal',
      compact: 'Compacta',
      compactHint: 'Más filas en la pantalla',
    });
  });

  it('keeps no words for the rows switch the account page had', () => {
    expect(copy('en').account['listRows']).toBeUndefined();
    expect(copy('es').account['listRows']).toBeUndefined();
  });

  it('says a change was not accepted, with no word about trying again (velista 0228)', () => {
    const refusedOf = (locale: 'en' | 'es') => {
      const { list, basket, zone, entry, account } = copy(locale);
      return [list, basket, zone, entry, account].map(
        (words) => words.error.refused
      );
    };

    expect(refusedOf('es')).toEqual([
      'No se ha guardado porque el cambio no se puede hacer.',
      'No se ha guardado porque el cambio no se puede hacer.',
      'No se ha podido hacer.',
      'No se ha podido enviar.',
      'No se pudo completar.',
    ]);
    expect(refusedOf('en')).toEqual([
      'That was not saved, because the change cannot be made.',
      'That was not saved, because the change cannot be made.',
      'That could not be done.',
      'That could not be sent.',
      'That could not be completed.',
    ]);
  });

  it('says what to do about a refusal, and never to try again (velista 0228)', () => {
    const ownOf = (locale: 'en' | 'es') => {
      const { auth, basket, entry } = copy(locale);
      return [
        basket.entries.buyChanged,
        auth.error.badCredentials,
        entry.error.signedOut,
        entry.error.createClash,
      ];
    };

    expect(ownOf('es')).toEqual([
      'Alguien acaba de cambiar este producto. Revísalo antes de guardar.',
      'Ese correo y esa contraseña no coinciden. Revisa los dos',
      'Se ha cerrado tu sesión. Entra otra vez para seguir',
      'No se ha creado el grupo. Algo ha chocado por nuestra parte',
    ]);
    expect(ownOf('en')).toEqual([
      'Somebody changed this product just now. Check it before you save.',
      'That email and password do not match. Check both',
      'You have been signed out. Sign in to carry on',
      'The group was not created. Something clashed on our side',
    ]);
  });

  it('says what a tap on a row that did not save does: it opens the line (velista 0228)', () => {
    expect(copy('es').list.line.failed).toBe(
      'No se ha guardado. Toca para abrirla'
    );
    expect(copy('en').list.line.failed).toBe(
      'That did not save. Tap to open it'
    );
  });

  it('says a line at 0 is hidden with no word that agrees with the name', () => {
    const es = copy('es').list.line.hiddenAtZero;
    expect(es).toBe(
      '{{name}} está a 0 y se oculta. Busca la línea para recuperarla.'
    );
    expect(copy('en').list.line.hiddenAtZero).toBe(
      '{{name}} is at 0 and hidden. Search for it to bring it back.'
    );
  });
});
