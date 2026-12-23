import {
  LINE_UNIT_DIFFERS_ADD_VARIANT,
  resolveErrorMessage,
} from './error-catalog';
import { ERROR_CODES } from './error-codes';

describe('resolveErrorMessage', () => {
  it('returns the message in the requested locale', () => {
    expect(resolveErrorMessage(ERROR_CODES.NOT_FOUND, 'es')).toBe(
      'No se encontró el recurso solicitado.'
    );
    expect(resolveErrorMessage(ERROR_CODES.NOT_FOUND, 'en')).toBe(
      'The requested resource was not found.'
    );
  });

  it('defaults to English when no locale is given', () => {
    expect(resolveErrorMessage(ERROR_CODES.FORBIDDEN)).toBe(
      'You do not have permission to do that.'
    );
  });

  it('interpolates message arguments', () => {
    expect(
      resolveErrorMessage(ERROR_CODES.CONFLICT, 'en', { name: 'zone' })
    ).toContain('conflicts');
  });
});

describe('the allowance sentences (plan 0234, section 8.1)', () => {
  it('picks the variant the assistant names and fills in the time', () => {
    expect(
      resolveErrorMessage(ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED, 'en', {
        variant: 'user.day',
        time: '00:00',
      })
    ).toBe("You have used today's assistant allowance. It is back at 00:00.");
    expect(
      resolveErrorMessage(ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED, 'es', {
        variant: 'deployment.month',
        time: '1 de noviembre',
      })
    ).toBe(
      'El asistente está descansando. Vuelve a estar disponible el 1 de noviembre.'
    );
  });

  it('never names money for the deployment', () => {
    for (const locale of ['en', 'es'] as const) {
      for (const variant of ['deployment.day', 'deployment.month']) {
        const sentence = resolveErrorMessage(
          ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED,
          locale,
          { variant, time: 'x' }
        );
        expect(sentence).not.toMatch(/budget|money|cost|presupuesto|dinero/i);
      }
    }
  });

  it('falls back to the code sentence for an unknown variant', () => {
    expect(
      resolveErrorMessage(ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED, 'en', {
        variant: 'nonsense',
      })
    ).toBe('The assistant is not available for now. It will be back later.');
  });
});

describe('the two sentences of line_unit_differs (plan 0260)', () => {
  it('gives an add its own sentence, naming the line', () => {
    expect(
      resolveErrorMessage(ERROR_CODES.LINE_UNIT_DIFFERS, 'en', {
        content: 'Leche',
        variant: LINE_UNIT_DIFFERS_ADD_VARIANT,
      })
    ).toBe(
      '"Leche" is already on this list in another unit. Change the amount on that line.'
    );
    expect(
      resolveErrorMessage(ERROR_CODES.LINE_UNIT_DIFFERS, 'es', {
        content: 'Leche',
        variant: LINE_UNIT_DIFFERS_ADD_VARIANT,
      })
    ).toBe(
      '"Leche" ya está en esta lista en otra unidad. Cambia la cantidad en esa línea.'
    );
  });

  it('keeps the merge sentence when no variant is named', () => {
    expect(resolveErrorMessage(ERROR_CODES.LINE_UNIT_DIFFERS, 'en')).toBe(
      'These two lines count in different units, so they cannot be merged.'
    );
  });
});

describe('the two sentences of an add of a typed name (plan 0300, rule 14)', () => {
  it.each([
    [
      ERROR_CODES.LINE_ADD_NEEDS_CHOICE,
      'This list already has a line called "Sopa". Choose the line to add to, or add a new line.',
      'Esta lista ya tiene una línea llamada "Sopa". Elige la línea a la que sumar, o añade una línea nueva.',
    ],
    [
      ERROR_CODES.LINE_CATEGORY_TAKEN,
      'This list already has a line called "Sopa" in that category.',
      'Esta lista ya tiene una línea llamada "Sopa" en esa categoría.',
    ],
  ])('says what is true of %s in both languages', (code, en, es) => {
    expect(resolveErrorMessage(code, 'en', { content: 'Sopa' })).toBe(en);
    expect(resolveErrorMessage(code, 'es', { content: 'Sopa' })).toBe(es);
  });
});
