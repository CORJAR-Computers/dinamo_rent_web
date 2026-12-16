import { describe, expect, it } from 'vitest';
import { LANDLINE_LITERAL, TEL_LITERAL } from '../scripts/lib/contactPatterns.mjs';

/**
 * Regla 10 de la guardia de contacto: teléfonos fijos con indicativo y enlaces
 * `tel:` literales. Antes el patrón excluía el abonado que empieza por 1 (sus
 * propios ejemplos no se detectaban) y marcaba móviles como fijos.
 */

function coincidencias(re: RegExp, texto: string): string[] {
  re.lastIndex = 0;
  return [...texto.matchAll(re)].map((m) => m[0]);
}

describe('guardia de contacto — teléfonos fijos', () => {
  it('detecta los formatos fijos del comentario y otras formas habituales', () => {
    const casos = [
      '+57 605 123 4567',
      '(605) 123-4567',
      '6012345678',
      '+57 (601) 234 5678',
      '601 234 5678',
      '+57 6051234567',
      '(1) 234 5678',
      '1-234-5678'
    ];

    for (const caso of casos) {
      expect(coincidencias(LANDLINE_LITERAL, caso), caso).not.toHaveLength(0);
    }
  });

  it('no marca móviles colombianos, aunque terminen en 1 y tengan 7 dígitos detrás', () => {
    const moviles = [
      			'301 234 5678',
			'321 555 0101',
			'300 123 4567',
			'320 555 1234',
			'+57 301 234 5678',
			'+57 321 555 0101'
    ];

    for (const movil of moviles) {
      expect(coincidencias(LANDLINE_LITERAL, movil), movil).toEqual([]);
    }
  });
});

describe('guardia de contacto — enlaces tel:', () => {
  it('detecta el enlace literal y no confunde palabras que terminan en tel', () => {
    expect(coincidencias(TEL_LITERAL, 'href="tel:+573001234567"')).toEqual(['tel:']);
    expect(coincidencias(TEL_LITERAL, '`tel:${phone}`')).toEqual(['tel:']);
    expect(coincidencias(TEL_LITERAL, 'hotel: Recepción')).toEqual([]);
    expect(coincidencias(TEL_LITERAL, 'data-tel: 123')).toEqual([]);
  });
});
