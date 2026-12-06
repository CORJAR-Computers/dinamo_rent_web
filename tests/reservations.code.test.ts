import { describe, expect, it, vi } from 'vitest';
import { genReservationCode } from '../src/lib/server/helpers.js';

/**
 * El código `DIN-AAAA-XXXXXXXX` es la credencial de la vista pública del
 * comprobante. El formato anterior (`Math.random` + 9.000 combinaciones al año)
 * dejaba enumerar reservas ajenas, así que aquí se fija: alfabeto sin
 * caracteres ambiguos, azar criptográfico y longitud que la columna del ERP ya
 * aguanta.
 */

/** Crockford base32 sin I, L, O ni U. */
const FORMATO = /^DIN-\d{4}-[0-9A-HJKMNP-TV-Z]{8}$/;

describe('genReservationCode', () => {
  it('genera códigos con el alfabeto sin ambigüedades', () => {
    for (let i = 0; i < 200; i++) {
      expect(genReservationCode()).toMatch(FORMATO);
    }
  });

  it('lleva el año y no crece más de lo que el ERP admite', () => {
    const code = genReservationCode();

    expect(code).toContain(`-${new Date().getFullYear()}-`);
    // 17 caracteres: la columna del ERP es VARCHAR(32) en caracteres
    // (WEB_RESERVA_PAGO.CODIGO y WEB_SYNC_ACK_PENDIENTE.CODIGO), así que el
    // formato nuevo entra con margen.
    expect(code).toHaveLength(17);
  });

  it('no repite ningún código en una tanda corta', () => {
    const vistos = new Set(
      Array.from({ length: 500 }, () => genReservationCode())
    );

    // 32^8 ≈ 1,1·10¹² combinaciones por año: una colisión en 500 sería un fallo
    // del azar, no mala suerte.
    expect(vistos.size).toBe(500);
  });

  it('no usa Math.random: el azar tiene que ser criptográfico', () => {
    const espia = vi.spyOn(Math, 'random');

    genReservationCode();

    expect(espia).not.toHaveBeenCalled();
    espia.mockRestore();
  });
});
