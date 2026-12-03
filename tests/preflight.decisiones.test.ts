import { describe, expect, it } from 'vitest';
import {
  decidirAviso,
  decidirHost,
  decidirNotificacion,
  hace,
  hostEsperado,
  MAX_EDAD_NOTIFICACION_H,
  MAX_EDAD_NOTIFICACION_MS,
  SIN_EVIDENCIA_WEBHOOK,
  VENTANA_POR_DEFECTO,
} from '../scripts/lib/preflight-decisiones.mjs';

/**
 * Las decisiones del preflight (host del checkout, aviso de pruebas y antigüedad de la
 * notificación) se comprobaban a mano contra producción. Aquí se fijan los casos que
 * importan —sobre todo los que antes daban un verde falso— sin red ni relojes reales.
 */

const PROD = 'checkout.placetopay.com';
const TEST = 'checkout-test.placetopay.com';

describe('decidirHost', () => {
  it('en test, el host de sandbox es el esperado', () => {
    expect(decidirHost({ host: TEST, modo: 'test' })).toEqual({
      estado: 'VERDE',
      detalle: `processUrl en ${TEST}`,
    });
  });

  it('en prod, el host de producción es el esperado', () => {
    expect(decidirHost({ host: PROD, modo: 'prod' }).estado).toBe('VERDE');
  });

  it('en prod, seguir en sandbox es un rojo que lo dice', () => {
    const { estado, detalle } = decidirHost({ host: TEST, modo: 'prod' });
    expect(estado).toBe('ROJO');
    expect(detalle).toContain('P2P_ENV sigue en test');
    expect(detalle).toContain('NO es una sesión de producción');
  });

  it('en test, un checkout de producción es un rojo que lo dice', () => {
    const { estado, detalle } = decidirHost({ host: PROD, modo: 'test' });
    expect(estado).toBe('ROJO');
    expect(detalle).toContain('P2P_ENV=prod');
    expect(detalle).toContain('NO es una sesión de pruebas');
  });

  it('un host desconocido es rojo en los dos modos', () => {
    expect(decidirHost({ host: 'checkout.otro.com', modo: 'test' }).detalle).toContain('host inesperado');
    expect(decidirHost({ host: '', modo: 'prod', url: 'https://x/y' }).detalle).toBe(
      'host inesperado: https://x/y'
    );
  });

  it('el host esperado depende del modo', () => {
    expect(hostEsperado('test')).toBe(TEST);
    expect(hostEsperado('prod')).toBe(PROD);
  });
});

describe('decidirAviso', () => {
  const aviso = 'Modo de pruebas. No habrá afectación monetaria a los medios de pago';
  const sinAviso = '<html><body><div id="app"></div></body></html>';

  it('en test, el aviso presente es verde', () => {
    const d = decidirAviso({ status: 200, html: aviso, modo: 'test', host: TEST, hostEnProduccion: false });
    expect(d.estado).toBe('VERDE');
    expect(d.detalle).toContain('sandbox');
  });

  it('en test, su ausencia es omitido: lo pinta la SPA', () => {
    const d = decidirAviso({ status: 200, html: sinAviso, modo: 'test', host: TEST, hostEnProduccion: false });
    expect(d.estado).toBe('OMITIDO');
    expect(d.detalle).toContain('SPA');
  });

  it('en prod con el host correcto, la ausencia del aviso es verde', () => {
    const d = decidirAviso({ status: 200, html: sinAviso, modo: 'prod', host: PROD, hostEnProduccion: true });
    expect(d).toEqual({ estado: 'VERDE', detalle: 'el HTML no trae el aviso de pruebas' });
  });

  it('en prod, el aviso presente es rojo aunque el host sea el bueno', () => {
    const d = decidirAviso({ status: 200, html: aviso, modo: 'prod', host: PROD, hostEnProduccion: true });
    expect(d.estado).toBe('ROJO');
    expect(d.detalle).toContain('no es de producción');
  });

  it('en prod con host de sandbox, la ausencia no da verde: queda omitido', () => {
    const d = decidirAviso({ status: 200, html: sinAviso, modo: 'prod', host: TEST, hostEnProduccion: false });
    expect(d.estado).toBe('OMITIDO');
    expect(d.detalle).toContain(TEST);
    expect(d.detalle).toContain('su ausencia no prueba nada');
  });

  it('un checkout que no responde se omite con el código', () => {
    const d = decidirAviso({ status: 500, html: '', modo: 'test', host: TEST, hostEnProduccion: false });
    expect(d.estado).toBe('OMITIDO');
    expect(d.detalle).toContain('500');
  });

  it('reconoce el aviso por cualquiera de sus dos textos y sin distinguir mayúsculas', () => {
    for (const texto of ['MODO DE PRUEBAS', 'no habrá afectación monetaria', 'Afectacion monetaria']) {
      const d = decidirAviso({ status: 200, html: texto, modo: 'prod', host: PROD, hostEnProduccion: true });
      expect(d.estado).toBe('ROJO');
    }
  });
});

describe('decidirNotificacion', () => {
  const AHORA = Date.parse('2026-12-03T12:00:00.000Z');

  /** Fila de `SyncLog` como la devuelve `/api/sync`, con la edad pedida. */
  const fila = (edadMs: number, extra: Record<string, unknown> = {}) => ({
    message: '[Webhook Evertec] Pago APROBADO para reserva DIN-2026-0001',
    createdAt: new Date(AHORA - edadMs).toISOString(),
    payload: { requestId: '3976345' },
    ...extra,
  });

  it('una línea reciente es verde y muestra la edad', () => {
    const d = decidirNotificacion({ recientes: [fila(8 * 60_000)], ahora: AHORA });
    expect(d.estado).toBe('VERDE');
    expect(d.detalle).toContain('llegó hace 8 min');
    expect(d.detalle).toContain('3976345');
  });

  it('sin ninguna línea de webhook es omitido, no verde', () => {
    const d = decidirNotificacion({ recientes: [], ahora: AHORA });
    expect(d.estado).toBe('OMITIDO');
    expect(d.detalle).toContain(`ninguna entre ${VENTANA_POR_DEFECTO}`);
    expect(d.detalle).toContain(SIN_EVIDENCIA_WEBHOOK);
  });

  it('dice qué ventana se miró cuando el preflight pide solo notificaciones', () => {
    const d = decidirNotificacion({
      recientes: [],
      ahora: AHORA,
      ventana: 'las 10 últimas notificaciones de Evertec',
    });
    expect(d.estado).toBe('OMITIDO');
    expect(d.detalle).toContain('las 10 últimas notificaciones de Evertec');
    expect(d.detalle).not.toContain('SyncLog');
  });

  it('la ventana no cambia el veredicto cuando la notificación es fresca', () => {
    const d = decidirNotificacion({
      recientes: [fila(2 * 60_000)],
      ahora: AHORA,
      ventana: 'las 10 últimas notificaciones de Evertec',
    });
    expect(d.estado).toBe('VERDE');
    expect(d.detalle).toContain('llegó hace 2 min');
  });

  it('ignora las líneas de otro tipo', () => {
    const otras = [
      { message: '[Reserva] Cancelada', createdAt: new Date(AHORA).toISOString() },
      { message: '[Token] Tarjeta de garantía actualizada', createdAt: new Date(AHORA).toISOString() },
    ];
    expect(decidirNotificacion({ recientes: otras, ahora: AHORA }).estado).toBe('OMITIDO');
  });

  it(`a las ${MAX_EDAD_NOTIFICACION_H} h exactas todavía vale`, () => {
    const d = decidirNotificacion({ recientes: [fila(MAX_EDAD_NOTIFICACION_MS)], ahora: AHORA });
    expect(d.estado).toBe('VERDE');
  });

  it('pasado el límite es omitido y dice cuánto ha pasado', () => {
    const d = decidirNotificacion({ recientes: [fila(MAX_EDAD_NOTIFICACION_MS + 5 * 60_000)], ahora: AHORA });
    expect(d.estado).toBe('OMITIDO');
    expect(d.detalle).toContain(`supera el límite de ${MAX_EDAD_NOTIFICACION_H} h`);
    expect(d.detalle).toContain('24 h 5 min');
    expect(d.detalle).toContain(SIN_EVIDENCIA_WEBHOOK);
  });

  it('una notificación de hace días no se da por buena', () => {
    const d = decidirNotificacion({ recientes: [fila(15 * 24 * 3600_000)], ahora: AHORA });
    expect(d.estado).toBe('OMITIDO');
    expect(d.detalle).toContain('hace 15 días');
  });

  it('una multa notificada tarde cuenta si la línea es nueva', () => {
    // La reserva es de hace 20 días, pero la notificación llegó hace 2 minutos:
    // el límite se mide sobre `createdAt`, no sobre la fecha de la sesión.
    const d = decidirNotificacion({ recientes: [fila(2 * 60_000)], ahora: AHORA });
    expect(d.estado).toBe('VERDE');
  });

  it('mira la línea más nueva, no cualquiera de la lista', () => {
    const recientes = [fila(2 * 60_000, { payload: { requestId: 'nueva' } }), fila(30 * 3600_000)];
    const d = decidirNotificacion({ recientes, ahora: AHORA });
    expect(d.estado).toBe('VERDE');
    expect(d.detalle).toContain('nueva');
  });

  it('una fecha ilegible se omite en vez de dar «hace NaN días»', () => {
    const d = decidirNotificacion({ recientes: [fila(0, { createdAt: 'no es una fecha' })], ahora: AHORA });
    expect(d.estado).toBe('OMITIDO');
    expect(d.detalle).toContain('sin fecha legible');
    expect(d.detalle).not.toContain('NaN');
  });

  it('una fecha futura (reloj adelantado) no rompe ni da una edad negativa', () => {
    const d = decidirNotificacion({ recientes: [fila(-5 * 60_000)], ahora: AHORA });
    expect(d.estado).toBe('VERDE');
    expect(d.detalle).toContain('hace menos de 1 min');
    expect(d.detalle).not.toContain('hace -');
  });

  it('sin requestId lo dice en vez de dejarlo vacío', () => {
    const d = decidirNotificacion({ recientes: [fila(0, { payload: {} })], ahora: AHORA });
    expect(d.detalle).toContain('sin requestId');
  });
});

describe('hace', () => {
  const min = 60_000;
  const hora = 60 * min;

  it.each([
    [0, 'hace menos de 1 min'],
    [30_000, 'hace menos de 1 min'],
    [59_900, 'hace menos de 1 min'],
    [min, 'hace 1 min'],
    [90_000, 'hace 1 min'],
    [60 * min, 'hace 1 h'],
    [3 * hora + 12 * min, 'hace 3 h 12 min'],
    [3 * hora, 'hace 3 h'],
    [23 * hora + 50 * min, 'hace 23 h 50 min'],
    [24 * hora, 'hace 24 h'],
    [47 * hora + 59 * min, 'hace 47 h 59 min'],
    [48 * hora, 'hace 2 días'],
    [50 * hora, 'hace 2 días'],
    [15 * 24 * hora, 'hace 15 días'],
  ])('con %i ms dice «%s»', (ms, esperado) => {
    expect(hace(ms)).toBe(esperado);
  });

  it('nunca dice «hace 24 h» de algo que tiene 23 h 40 min', () => {
    expect(hace(23 * hora + 40 * min)).toBe('hace 23 h 40 min');
  });
});
