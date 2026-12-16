import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Cron diario (`/api/cron/p2p-check-pending`): además de sondear los pagos
 * PENDIENTE, marca EXPIRADO todo token cuya `tokenValidUntil` ya pasó, con su
 * SyncLog, para que el estado no dependa de que alguien intente cobrar.
 *
 * Fase A: ambos caminos que cambian el token (expiración y resolución de un
 * pago pendiente) mueven `syncRevision` en la MISMA transacción, para que el
 * ERP se entere sin intentar cobrar.
 *
 * `isTokenExpired` es la implementación real; solo se sustituyen la base de
 * datos y la llamada HTTP a la pasarela.
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
	candidates: [] as Obj[],
	pending: [] as Obj[],
	findManyArgs: [] as Obj[],
	paymentUpdates: [] as Obj[],
	reservationUpdates: [] as Obj[],
	syncLogs: [] as Obj[],
	cronEjecuciones: [] as Obj[],
	findManyFalla: false,
	queryCalls: [] as string[],
	queryTimeouts: [] as Array<number | null>,
	firstQueryFails: false,
	txnRuns: 0,
	// Reloj y coste por consulta: permiten ejercitar el corte por presupuesto
	// sin esperar 45 s reales.
	clock: 0,
	queryCostMs: 0,
	query: { ok: true, status: 'PENDING', message: 'Sin veredicto' } as Obj
}));

vi.mock('#lib/server/placetopay.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/placetopay.js')>();
	return {
		...actual,
		queryPaymentSession: async (requestId: string, timeoutMs?: number) => {
			state.queryCalls.push(requestId);
			state.queryTimeouts.push(timeoutMs ?? null);
			if (state.firstQueryFails && state.queryCalls.length === 1) {
				// Lo que devuelve la función real cuando `fetch` aborta por timeout:
				// no lanza, se queda en PENDING con el motivo.
				return { ok: false, status: 'PENDING', message: 'The operation was aborted due to timeout' };
			}
			state.clock += state.queryCostMs;
			return { ...state.query, requestId };
		}
	};
});

vi.mock('#lib/server/db.js', () => {
	const db = {
		payment: {
			findMany: async (args: Obj) => {
				if (state.findManyFalla) throw new Error('base caída');
				state.findManyArgs.push(args);
				// La primera consulta del cron es la de vigencia de tokens; la
				// segunda, los pagos PENDIENTE.
				const where = args.where as Obj;
				return where.tokenValidUntil ? state.candidates : state.pending;
			},
			update: async (args: Obj) => {
				state.paymentUpdates.push(args);
				return { id: 'pay_1', ...(args.data as Obj) };
			}
		},
		reservation: {
			update: async (args: Obj) => {
				state.reservationUpdates.push(args);
				return { id: 'res_1', ...(args.data as Obj) };
			}
		},
		syncLog: {
			create: async (args: Obj) => {
				state.syncLogs.push(args);
				return { id: 'log_1', ...(args.data as Obj) };
			}
		},
		// Registro de la última ejecución de la tarea (`cronEjecuciones.ts`).
		cronEjecucion: {
			upsert: async (args: Obj) => {
				const datos = { ...(args.create as Obj), ...(args.update as Obj) };
				const existente = state.cronEjecuciones.find((fila) => fila.tarea === datos.tarea);
				if (existente) Object.assign(existente, datos);
				else state.cronEjecuciones.push(datos);
				return datos;
			}
		},
		// `nextSyncRevision` pide la secuencia global dentro de la transacción.
		$queryRaw: async () => [{ revision: 7 }],
		$transaction: async (arg: unknown) => {
			if (typeof arg === 'function') {
				state.txnRuns += 1;
				return (arg as (txn: unknown) => Promise<unknown>)(db);
			}
			return Promise.all(arg as Array<Promise<unknown>>);
		}
	};
	return { db };
});

const { GET: cron } = (await import(
	'../src/routes/api/cron/p2p-check-pending/+server.js'
)) as unknown as {
	GET: (ctx: { request: Request; url: URL }) => Promise<Response>;
};

function run(query = '?test=true', init?: RequestInit): Promise<Response> {
	const url = new URL(`http://localhost/api/cron/p2p-check-pending${query}`);
	return cron({ request: new Request(url, init), url });
}

function bearer(secret: string): RequestInit {
	return { headers: { authorization: `Bearer ${secret}` } };
}

function payment(overrides: Obj): Obj {
	return {
		id: 'pay_1',
		token: 'tok_real_9f8e7d6c',
		tokenStatus: 'ACTIVO',
		tokenValidUntil: '2999-12-31',
		reservationId: 'res_1',
		reservation: { code: 'DIN-2026-0001' },
		...overrides
	};
}

function pendingPayment(overrides: Obj = {}): Obj {
	return {
		id: 'pay_9',
		status: 'PENDIENTE',
		p2pRequestId: '999',
		p2pStatusMessage: null,
		cardBrand: null,
		cardLast4: null,
		transactionId: null,
		token: 'tok_viejo_1234',
		tokenStatus: 'ACTIVO',
		tokenValidUntil: '2999-12-31',
		tokenFranchise: null,
		reservationId: 'res_9',
		reservation: { code: 'DIN-2026-0002' },
		...overrides
	};
}

beforeEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	// Entorno no productivo: `?test=true` es el atajo de prueba local.
	vi.stubEnv('NODE_ENV', 'test');
	state.candidates = [];
	state.pending = [];
	state.findManyArgs = [];
	state.paymentUpdates = [];
	state.reservationUpdates = [];
	state.syncLogs = [];
	state.cronEjecuciones = [];
	state.findManyFalla = false;
	state.queryCalls = [];
	state.queryTimeouts = [];
	state.firstQueryFails = false;
	state.txnRuns = 0;
	state.clock = 0;
	state.queryCostMs = 0;
	state.query = { ok: true, status: 'PENDING', message: 'Sin veredicto' };
});

describe('cron diario — vigencia de tokens de garantía', () => {
	it('marca EXPIRADO un token vencido y registra el SyncLog sin llamar a la pasarela', async () => {
		state.candidates = [
			payment({ tokenValidUntil: '2020-01-31' }),
			payment({ id: 'pay_2', tokenValidUntil: '2999-12-31' })
		];

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.expiredTokenCount).toBe(1);
		expect(body.expiredTokens).toEqual([
			{ code: 'DIN-2026-0001', tokenValidUntil: '2020-01-31' }
		]);

		// Solo el vencido cambia; el vigente se queda como está.
		expect(state.paymentUpdates).toHaveLength(1);
		expect(state.paymentUpdates[0]).toMatchObject({
			where: { id: 'pay_1' },
			data: { tokenStatus: 'EXPIRADO' }
		});

		const log = state.syncLogs[0].data as Obj;
		expect(log).toMatchObject({ entity: 'PAYMENT', action: 'UPDATE', status: 'PENDING' });
		expect(String(log.message)).toContain('EXPIRADO');
		expect(String(log.message)).toContain('DIN-2026-0001');
		expect(log.payload).toMatchObject({
			purpose: 'EXPIRACION',
			source: 'CRON',
			gatewayCalled: false,
			tokenValidUntil: '2020-01-31'
		});

		// Nada sale hacia PlacetoPay: la vigencia no es un veredicto del emisor.
		expect(state.queryCalls).toHaveLength(0);

		// Y el ERP se entera: la reserva entra al feed con revisión nueva.
		expect(state.reservationUpdates).toHaveLength(1);
		expect(state.reservationUpdates[0]).toMatchObject({
			where: { id: 'res_1' },
			data: { syncRevision: 7 }
		});
	});

	it('escribe el estado del token y el evento en la MISMA transacción', async () => {
		state.candidates = [payment({ tokenValidUntil: '2020-01-31' })];

		await run();

		// Un único callback transaccional: token, SyncLog y revisión juntos.
		expect(state.txnRuns).toBe(1);
		expect(state.paymentUpdates).toHaveLength(1);
		expect(state.syncLogs).toHaveLength(1);
		expect(state.reservationUpdates).toHaveLength(1);
	});

	it('un token todavía vigente no mueve el cursor del feed', async () => {
		state.candidates = [payment({ tokenValidUntil: '2999-12-31' })];

		await run();

		expect(state.txnRuns).toBe(0);
		expect(state.paymentUpdates).toHaveLength(0);
		expect(state.reservationUpdates).toHaveLength(0);
	});

	it('no toca tokens ya EXPIRADO o CANCELADO (quedan fuera de la consulta)', async () => {
		state.candidates = [];

		const res = await run();

		expect(res.status).toBe(200);
		const where = state.findManyArgs[0].where as Obj;
		expect(where.NOT).toEqual({ tokenStatus: { in: ['EXPIRADO', 'CANCELADO'] } });
		expect(where.token).toEqual({ not: null });
		expect(where.tokenValidUntil).toEqual({ not: null });
		// Mismo lote ancho que los pagos PENDIENTE.
		expect(state.findManyArgs[0].take).toBe(500);
		expect(state.paymentUpdates).toHaveLength(0);
		expect(state.syncLogs).toHaveLength(0);
	});

	it('una fecha ausente o ilegible no marca el token (fallo abierto)', async () => {
		state.candidates = [
			payment({ id: 'pay_1', tokenValidUntil: 'sin fecha' }),
			payment({ id: 'pay_2', tokenValidUntil: null })
		];

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.expiredTokenCount).toBe(0);
		expect(state.paymentUpdates).toHaveLength(0);
	});
});

describe('cron diario — resolución de pagos PENDIENTE', () => {
	it('al resolver un pago con token, la reserva entra al feed con revisión nueva', async () => {
		state.pending = [pendingPayment()];
		state.query = {
			ok: true,
			status: 'APPROVED',
			message: 'Aprobada',
			token: 'tok_nuevo_1234'
		};

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.results).toEqual([
			{
				code: 'DIN-2026-0002',
				requestId: '999',
				previousStatus: 'PENDIENTE',
				newStatus: 'APROBADO'
			}
		]);

		// Estado y evento, ambos dentro de la misma transacción.
		expect(state.txnRuns).toBe(1);
		expect(state.reservationUpdates).toEqual([
			expect.objectContaining({ where: { id: 'res_9' }, data: { syncRevision: 7 } }),
			expect.objectContaining({ where: { id: 'res_9' }, data: { status: 'PAGADA' } })
		]);
	});

	it('un pago resuelto sin token no mueve el cursor del feed', async () => {
		state.pending = [pendingPayment({ token: null })];
		state.query = { ok: true, status: 'REJECTED', message: 'Rechazada' };

		const res = await run();

		expect(res.status).toBe(200);
		expect(state.paymentUpdates).toHaveLength(1);
		expect(state.reservationUpdates).toHaveLength(0);
		expect(state.txnRuns).toBe(1);
	});

	it('una consulta colgada se corta y el barrido sigue con las demás', async () => {
		state.pending = [
			pendingPayment({ id: 'pay_a', p2pRequestId: '3001', reservation: { code: 'DIN-2026-0011' } }),
			pendingPayment({ id: 'pay_b', p2pRequestId: '3002', reservation: { code: 'DIN-2026-0012' } })
		];
		state.firstQueryFails = true;
		state.query = { ok: true, status: 'APPROVED', message: 'Aprobada' };

		const res = await run();
		const body = (await res.json()) as Obj;
		const results = body.results as Obj[];

		expect(res.status).toBe(200);
		// Cada consulta lleva el tope acotado: sin él, la colgada esperaría al 504.
		expect(state.queryTimeouts).toEqual([10_000, 10_000]);
		expect(body.processedCount).toBe(2);
		expect(body.deferredCount).toBe(0);
		// La que no respondió se reporta como error, no como «sigue pendiente».
		expect(results[0]).toMatchObject({ requestId: '3001' });
		expect(String(results[0].error)).toContain('timeout');
		// La siguiente se concilia igual: el pago colgado no gastó la corrida.
		expect(results[1]).toMatchObject({ requestId: '3002', newStatus: 'APROBADO' });
		expect(state.paymentUpdates).toHaveLength(1);
	});

	it('consulta de pendientes: lote amplio y orden determinista', async () => {
		state.pending = [pendingPayment()];

		await run();

		const pendingArgs = state.findManyArgs.find(
			(args) => !(args.where as Obj).tokenValidUntil
		) as Obj | undefined;
		// Un barrido diario tiene que caber un backlog real, no los 20 de antes.
		expect(pendingArgs?.take).toBe(500);
		// Más viejo primero, `id` como desempate: al cortar por presupuesto el
		// diferido no cambia de una corrida a otra.
		expect(pendingArgs?.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
		// Y la consulta a la pasarela siempre con reloj propio.
		expect(state.queryTimeouts).toEqual([10_000]);
	});

	it('al agotarse el presupuesto corta, avisa y deferredCount refleja lo no procesado', async () => {
		const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
		// 25 pendientes y 10 s por consulta: entran cinco y los otros veinte
		// esperan a la corrida siguiente. El reloj es simulado porque el tope
		// real son 45 s.
		state.pending = Array.from({ length: 25 }, (_, i) =>
			pendingPayment({
				id: `pay_${i}`,
				p2pRequestId: String(2000 + i),
				reservation: { code: `DIN-2026-00${10 + i}` }
			})
		);
		state.query = { ok: true, status: 'PENDING', message: 'Sin veredicto' };
		state.queryCostMs = 10_000;
		vi.spyOn(Date, 'now').mockImplementation(() => state.clock);

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		// 0 s, 10 s, 20 s, 30 s y 40 s caben; en 50 s se corta.
		expect(state.queryCalls).toEqual(['2000', '2001', '2002', '2003', '2004']);
		expect(body.processedCount).toBe(5);
		expect(body.deferredCount).toBe(20);
		// El aviso existe para que el barrido incompleto no dependa de leer el
		// JSON: 20 de 25 se quedaron fuera por el presupuesto.
		expect(avisos).toHaveBeenCalledTimes(1);
		const [linea] = avisos.mock.calls[0] as [string];
		expect(linea).toContain('20 de 25');
		expect(linea).toContain('PENDIENTE');
		// Con 25 de un lote de 500 no hay nada que avisar fuera del lote.
		expect(linea).not.toContain('lote vino lleno');
		// Lo diferido no se consulta ni se escribe: simplemente espera.
		expect(body.results).toHaveLength(5);
		expect(state.paymentUpdates).toHaveLength(0);
	});

	it('una corrida que cabe no deja aviso en el log', async () => {
		const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
		state.pending = [pendingPayment()];

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.deferredCount).toBe(0);
		expect(avisos).not.toHaveBeenCalled();
	});

	it('avisa de que el lote vino lleno cuando puede haber pagos sin mirar', async () => {
		const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
		// 500 es el lote máximo de la consulta: `deferredCount` solo alcanza a
		// contar lo que sobró DENTRO del lote, así que la cola real puede ser
		// mayor y el aviso no debe presentar el número como el total.
		state.pending = Array.from({ length: 500 }, (_, i) =>
			pendingPayment({
				id: `pay_${i}`,
				p2pRequestId: String(5000 + i),
				reservation: { code: `DIN-2026-${1000 + i}` }
			})
		);
		state.queryCostMs = 10_000;
		vi.spyOn(Date, 'now').mockImplementation(() => state.clock);

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(state.queryCalls).toHaveLength(5);
		expect(body.deferredCount).toBe(495);
		expect(avisos).toHaveBeenCalledTimes(1);
		const [linea] = avisos.mock.calls[0] as [string];
		expect(linea).toContain('495 de 500');
		expect(linea).toContain('El lote vino lleno (500)');
		expect(linea).toContain('sin mirar');
	});

	it('avisa del lote lleno aunque no quede nada diferido', async () => {
		const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
		// 500 pagos y consultas instantáneas: caben todos en el presupuesto, así
		// que `deferredCount` es 0. El lote lleno sigue sin decir nada del total.
		state.pending = Array.from({ length: 500 }, (_, i) =>
			pendingPayment({ id: `pay_${i}`, p2pRequestId: String(6000 + i) })
		);

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.processedCount).toBe(500);
		expect(body.deferredCount).toBe(0);
		expect(avisos).toHaveBeenCalledTimes(1);
		const [linea] = avisos.mock.calls[0] as [string];
		// Frase propia: no hay diferidos que contar, solo la cola que no se ve.
		expect(linea).toContain('Lote lleno (500)');
		expect(linea).toContain('sin diferidos');
		expect(linea).toContain('sin mirar');
		expect(linea).not.toContain('Barrido incompleto');
	});
});

describe('cron diario — autorización de la sonda', () => {
	it('en producción exige autorización aunque llegue ?test=true', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CRON_SECRET', 'secreto-real');

		const res = await run('?test=true');

		expect(res.status).toBe(401);
		// No se tocó la base: la petición muere antes de la sonda.
		expect(state.findManyArgs).toHaveLength(0);
	});

	it('no acepta el token por defecto ni ?token= en la URL', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CRON_SECRET', 'secreto-real');

		const porQuery = await run('?token=dinamo-cert-2026');
		expect(porQuery.status).toBe(401);

		const porHeader = await run('', bearer('dinamo-cert-2026'));
		expect(porHeader.status).toBe(401);
	});

	it('no acepta el token del mostrador: el alcance está separado', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CRON_SECRET', 'secreto-real');

		// Un token que lee reservas con datos de tarjeta no debe además disparar
		// tareas que mueven pagos.
		const res = await run('', { headers: { 'x-sync-token': 'dinamo-cert-2026' } });

		expect(res.status).toBe(401);
	});

	it('no autoriza por el User-Agent de Vercel Cron', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CRON_SECRET', 'secreto-real');

		const res = await run('', { headers: { 'user-agent': 'vercel-cron/1.0' } });

		expect(res.status).toBe(401);
	});

	it('sin CRON_SECRET en producción no autoriza ningún bearer', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CRON_SECRET', '');

		const res = await run('', bearer('dinamo-cert-2026'));

		expect(res.status).toBe(401);
	});

	it('autoriza con el bearer correcto', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CRON_SECRET', 'secreto-real');

		const res = await run('', bearer('secreto-real'));

		expect(res.status).toBe(200);
	});

	it('acepta ?test=true fuera de producción', async () => {
		vi.stubEnv('NODE_ENV', 'test');
		vi.stubEnv('CRON_SECRET', '');

		const res = await run('?test=true');

		expect(res.status).toBe(200);
	});

	it('fuera de producción, sin atajo, también exige autorización', async () => {
		vi.stubEnv('NODE_ENV', 'development');
		vi.stubEnv('CRON_SECRET', '');

		const res = await run('');

		expect(res.status).toBe(401);
	});
});

describe('cron diario — registro de la ejecución', () => {
	it('registra la ejecución correcta en cron_ejecuciones', async () => {
		const res = await run();

		expect(res.status).toBe(200);
		expect(state.cronEjecuciones).toHaveLength(1);
		expect(state.cronEjecuciones[0]).toMatchObject({
			tarea: 'p2p-check-pending',
			ok: true,
			error: null
		});
		expect(state.cronEjecuciones[0].ultimaEn).toBeInstanceOf(Date);
	});

	it('registra el fallo cuando la corrida termina en 500', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		state.findManyFalla = true;

		const res = await run();

		expect(res.status).toBe(500);
		expect(state.cronEjecuciones).toHaveLength(1);
		expect(state.cronEjecuciones[0]).toMatchObject({
			tarea: 'p2p-check-pending',
			ok: false,
			error: 'base caída'
		});
	});

	it('registra ok:false si la pasarela responde con error, aunque la ruta devuelva 200', async () => {
		state.pending = [pendingPayment()];
		state.query = { ok: false, status: 'PENDING', message: 'timeout de la pasarela' };

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.ok).toBe(true);
		// El detalle del error sigue en la respuesta.
		expect(JSON.stringify(body.results)).toContain('timeout de la pasarela');
		expect(state.cronEjecuciones).toHaveLength(1);
		expect(state.cronEjecuciones[0]).toMatchObject({
			tarea: 'p2p-check-pending',
			ok: false
		});
		expect(String(state.cronEjecuciones[0].error)).toContain('timeout de la pasarela');
	});

	it('un pago que sigue PENDIENTE sin error deja la ejecución como correcta', async () => {
		state.pending = [pendingPayment()];
		state.query = { ok: true, status: 'PENDING', message: 'Sin veredicto' };

		const res = await run();

		expect(res.status).toBe(200);
		expect(state.cronEjecuciones).toHaveLength(1);
		expect(state.cronEjecuciones[0]).toMatchObject({
			tarea: 'p2p-check-pending',
			ok: true,
			error: null
		});
	});

	it('una petición no autorizada no registra ejecución', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CRON_SECRET', 'secreto-real');

		const res = await run('?test=true');

		expect(res.status).toBe(401);
		expect(state.cronEjecuciones).toHaveLength(0);
	});
});
