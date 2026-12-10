import { describe, expect, it, vi } from 'vitest';
import { genReservationCode } from '../src/lib/server/helpers.js';
import { codigoReservaProvisional } from '../src/lib/utils/reservationCode.js';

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

  it('no usa las letras que se confunden al dictar', () => {
    for (let i = 0; i < 500; i++) {
      const sufijo = genReservationCode().slice(-8);

      expect(sufijo).not.toMatch(/[ILOU]/);
    }
  });

  it('no repite ningún código en una tanda grande', () => {
    const vistos = new Set(
      Array.from({ length: 2000 }, () => genReservationCode())
    );

    // 32^8 ≈ 1,1·10¹² combinaciones por año: una colisión en 2.000 sería un
    // fallo del azar, no mala suerte.
    expect(vistos.size).toBe(2000);
  });

  it('el código provisional del formulario usa el mismo formato', () => {
    // El servidor lo reemplaza al crear la reserva, pero el cliente no debe
    // enseñar el formato retirado de 4 dígitos mientras llena el formulario.
    for (let i = 0; i < 200; i++) {
      const provisional = codigoReservaProvisional();

      expect(provisional).toMatch(FORMATO);
      expect(provisional).toHaveLength(17);
    }
  });

  it('no usa Math.random: el azar tiene que ser criptográfico', () => {
    const espia = vi.spyOn(Math, 'random');

    genReservationCode();

    expect(espia).not.toHaveBeenCalled();
    espia.mockRestore();
  });
});
