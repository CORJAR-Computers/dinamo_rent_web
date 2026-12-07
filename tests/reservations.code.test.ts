import { describe, expect, it, vi } from 'vitest';
import { genReservationCode } from '../src/lib/server/helpers.js';

/**
 * El código `DIN-AA-XXXXXX` es la credencial de la vista pública del
 * comprobante. El formato anterior (`Math.random` + 9.000 combinaciones al año)
 * dejaba enumerar reservas ajenas, así que aquí se fija: alfabeto sin
 * caracteres ambiguos, azar criptográfico y 13 caracteres como mucho para que
 * quepa en la columna que el ERP ya usa para el código anterior
 * (`DIN-2026-4123`), sin truncamiento posible en la sync.
 */

/** Crockford base32 sin I, L, O ni U. */
const FORMATO = /^DIN-\d{2}-[0-9A-HJKMNP-TV-Z]{6}$/;

/** Alfabeto permitido en la parte aleatoria: 32 símbolos sin ambigüedad. */
const ALFABETO = /^[0-9A-HJKMNP-TV-Z]+$/;

/** Lo que ocupa el formato antiguo `DIN-2026-4123`, que es el techo de ancho. */
const LARGO_MAXIMO = 13;

describe('genReservationCode', () => {
  it('genera códigos con el alfabeto sin ambigüedades', () => {
    for (let i = 0; i < 200; i++) {
      expect(genReservationCode()).toMatch(FORMATO);
    }
  });

  it('lleva el año visible y no pasa de los 13 caracteres del formato antiguo', () => {
    const code = genReservationCode();
    const anio = String(new Date().getFullYear() % 100).padStart(2, '0');

    expect(code.startsWith(`DIN-${anio}-`)).toBe(true);
    // 13 caracteres: el mismo ancho que `DIN-2026-4123`, así que cabe en la
    // columna actual de WEB_RESERVA sin depender de confirmar su tamaño.
    expect(code).toHaveLength(LARGO_MAXIMO);
    expect(code.length).toBeLessThanOrEqual(LARGO_MAXIMO);
    expect(code.slice(7)).toMatch(ALFABETO);
    expect(code.slice(7)).not.toMatch(/[ILOU]/);
  });

  it('no repite ningún código en una tanda corta', () => {
    const vistos = new Set(
      Array.from({ length: 500 }, () => genReservationCode())
    );

    // 32^6 ≈ 1,07·10⁹ combinaciones por año: una colisión en 500 sería un fallo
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
