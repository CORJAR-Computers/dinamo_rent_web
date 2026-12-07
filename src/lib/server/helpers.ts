// Helpers compartidos del backend: formato COP, fechas, códigos, tarjetas,
// planes de seguro y extras. Sincronizados con el bookingStore del frontend.

import { randomInt } from 'node:crypto';
import type { InsurancePlan } from '#generated/client.js';
import { calcRentalDays, rentalWindow } from '#lib/utils/rentalDays.js';

export function formatCOP(value: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(value);
}

export function formatUSD(value: number, usdRate = 4000): string {
  const usd = Math.round(value / usdRate);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(usd);
}

export function formatDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return new Intl.DateTimeFormat('es-CO', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

/**
 * Días de alquiler en periodos de 24 horas desde la hora de entrega.
 * Sin horas se mantiene el cálculo por fecha (mínimo 1 día); con horas, la
 * duración real manda: 10:00 → 18:00 tres días después son 4 periodos.
 */
export function daysBetween(
  start: Date | string,
  end: Date | string,
  pickupTime?: string,
  returnTime?: string
): number {
  const s = typeof start === 'string' ? start : start.toISOString();
  const e = typeof end === 'string' ? end : end.toISOString();
  if (Number.isNaN(new Date(s).getTime()) || Number.isNaN(new Date(e).getTime())) return 0;

  const toDate = (value: string) => value.slice(0, 10);
  if (!rentalWindow(toDate(s), pickupTime, toDate(e), returnTime)) return 0;
  return calcRentalDays(toDate(s), pickupTime, toDate(e), returnTime);
}

/**
 * Alfabeto de los códigos: base32 de Crockford sin `I`, `L`, `O` ni `U`, que son
 * los que se confunden al dictar por teléfono o al copiar a mano.
 */
const ALFABETO_CODIGO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Longitud de la parte aleatoria del código. Seis caracteres dan 32^6 ≈ 1,07·10⁹
 * combinaciones por año (frente a las 9.000 del formato antiguo) y el código
 * completo mide 13, exactamente lo mismo que el formato anterior `DIN-2026-4123`.
 * Así cabe en la columna que el ERP ya usa para el código sin depender de que
 * sea más ancha: no hay truncamiento posible en la sync. Si el formato tuviera
 * que crecer, este es el número a tocar (y entonces habría que confirmar el
 * ancho de `WEB_RESERVA_PAGO.CODIGO` en Firebird).
 */
const LARGO_CODIGO = 6;

/**
 * Genera un código `DIN-26-7Q4M2X`.
 *
 * El código es la credencial de la vista pública del comprobante, así que el
 * azar tiene que ser criptográfico: `Math.random()` es predecible y el formato
 * anterior solo ofrecía 9.000 combinaciones al año, lo que permitía enumerar
 * reservas ajenas. `randomInt` es uniforme y no depende de la semilla del motor.
 * El año va con dos dígitos para que el largo total no pase de 13; los códigos
 * antiguos (`DIN-2026-4123`) se siguen resolviendo por igualdad exacta.
 */
export function genReservationCode(): string {
  const year = String(new Date().getFullYear() % 100).padStart(2, '0');
  let azar = '';
  for (let i = 0; i < LARGO_CODIGO; i++) {
    azar += ALFABETO_CODIGO[randomInt(ALFABETO_CODIGO.length)];
  }
  return `DIN-${year}-${azar}`;
}

export function genBlockCode(): string {
  const n = Math.floor(100000 + Math.random() * 900000);
  return `BLK-${n}`;
}

export function genTxId(): string {
  return `TX-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

export function detectCardBrand(cardNumber: string): string {
  const n = cardNumber.replace(/\s/g, '');
  if (/^4/.test(n)) return 'VISA';
  if (/^(5[1-5]|2[2-7])/.test(n)) return 'MASTERCARD';
  if (/^3[47]/.test(n)) return 'AMEX';
  if (/^6/.test(n)) return 'CODENSA';
  return 'OTRO';
}

export function maskCard(cardNumber: string): string {
  const n = cardNumber.replace(/\s/g, '');
  return n.length < 4 ? '****' : n.slice(-4);
}

export const INSURANCE_CONFIG: Record<
  InsurancePlan,
  { name: string; perDay: number; depositFactor: number; description: string }
> = {
  BASICO: {
    name: 'Seguro Básico Legal',
    perDay: 0,
    depositFactor: 1.0,
    description: 'Deducible del 20%. Depósito/garantía completo requerido.',
  },
  TOTAL: {
    name: 'Cobertura Total Cero Deducible',
    perDay: 35000,
    depositFactor: 0.7,
    description: 'Sin deducible. Depósito/garantía reducido al 70%.',
  },
};

export const EXTRA_PRICES = {
  babySeat: 20000, // COP/día
  secondDriver: 15000, // COP/día
  fullTank: 140000, // COP pago único
} as const;

export interface ExtrasSelection {
  babySeat?: boolean;
  secondDriver?: boolean;
  fullTank?: boolean;
}

export function calcExtrasAmount(extras: ExtrasSelection, days: number): number {
  let total = 0;
  if (extras.babySeat) total += EXTRA_PRICES.babySeat * days;
  if (extras.secondDriver) total += EXTRA_PRICES.secondDriver * days;
  if (extras.fullTank) total += EXTRA_PRICES.fullTank;
  return total;
}

export const BLOCK_PERCENT = 0.25;

export function calcBlockingAmount(base: number, extras: number, insurance: number): number {
  return Math.round((base + extras + insurance) * BLOCK_PERCENT);
}

// Única fuente de verdad de los lugares de recogida: src/lib/data/fleet.ts.
// Se reexporta para no duplicar la lista (evita desincronizaciones).
export { PICKUP_LOCATIONS } from '#lib/data/fleet.js';
