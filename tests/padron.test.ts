import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Vigilancia de los índices ciegos: la fila con datos personales y sin hash es la
 * que un import por SQL dejó fuera del backfill, y la que duplica el registro sin
 * que nada falle. La comprobación corre dentro del cron diario de salud del feed.
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
	clientes: 0,
	correos: 0,
	documentos: 0,
	consultas: [] as { clave: string; args: Obj }[],
	falla: false,
	feedOk: true,
	logs: [] as Obj[]
}));

vi.mock('#lib/server/db.js', () => {
	const contar = (clave: 'clientes' | 'correos' | 'documentos') => async (args: Obj) => {
		state.consultas.push({ clave, args });
		if (state.falla) throw new Error('la relación «customers» no existe');
		return state[clave];
	};

	return {
		db: {
			syncLog: {
				create: async (args: Obj) => {
					state.logs.push(args.data as Obj);
					return args;
				}
			},
			// La ruta registra la ejecución de la tarea (`cronEjecuciones.ts`).
			cronEjecucion: {
				upsert: async (args: Obj) => args
			}
		},
		dbSinPii: {
			customer: { count: contar('clientes') },
			// Las dos consultas de reservas se distinguen por el campo del `where`.
			reservation: {
				count: async (args: Obj) =>
					contar('customerEmail' in (args.where as Obj) ? 'correos' : 'documentos')(args)
			}
		}
	};
});

vi.mock('#lib/server/cronAuth.js', () => ({
	isCronAuthorized: () => true
}));

vi.mock('#lib/server/feedHealth.js', () => ({
	estadoFeed: async () => ({
		ok: state.feedOk,
		probeError: state.feedOk ? null : 'sin columna syncRevision',
		fallos24h: 0,
		ultimo: null
	}),
	registrarSaludFeed: async () => {}
}));

const { vigilarPadron } = await import('../src/lib/server/padron.js');
const { GET: health } = (await import(
	'../src/routes/api/cron/sync-feed-health/+server.js'
)) as unknown as {
	GET: (ctx: { request: Request; url: URL }) => Promise<Response>;
};

function run(): Promise<Response> {
	const url = new URL('http://localhost/api/cron/sync-feed-health');
	return health({ request: new Request(url), url });
}

beforeEach(() => {
	state.clientes = 0;
	state.correos = 0;
	state.documentos = 0;
	state.consultas = [];
	state.falla = false;
	state.feedOk = true;
	state.logs = [];
});

describe('vigilarPadron', () => {
	it('consulta los tres índices con sus filtros y no escribe si están completos', async () => {
		const estado = await vigilarPadron();

		expect(estado).toEqual({
			ok: true,
			clientesSinIndice: 0,
			reservasSinCorreo: 0,
			reservasSinDocumento: 0
		});
		// Los `not: ''` son obligatorios: sin ellos, el cliente sin cédula o la
		// reserva sin correo mantienen su contador por encima de 0 para siempre.
		expect(state.consultas).toEqual([
			{ clave: 'clientes', args: { where: { docNumber: { not: '' }, docNumberHash: null } } },
			{
				clave: 'correos',
				args: { where: { customerEmail: { not: '' }, customerEmailHash: null } }
			},
			{
				clave: 'documentos',
				args: { where: { customerIdNumber: { not: '' }, customerIdNumberHash: null } }
			}
		]);
		expect(state.logs).toHaveLength(0);
	});

	it('avisa en SyncLog de cada índice incompleto, con su número', async () => {
		state.clientes = 2;
		state.documentos = 1;

		const estado = await vigilarPadron();

		expect(estado).toMatchObject({ ok: true, clientesSinIndice: 2, reservasSinDocumento: 1 });
		expect(state.logs).toHaveLength(1);
		expect(state.logs[0]).toMatchObject({
			entity: 'SYSTEM',
			entityId: 'PADRON_CLIENTES',
			status: 'FAILED'
		});
		const mensaje = String(state.logs[0].message);
		expect(mensaje).toContain('2 cliente(s) sin docNumberHash');
		expect(mensaje).toContain('1 reserva(s) sin customerIdNumberHash');
		expect(mensaje).not.toContain('customerEmailHash');
		expect(mensaje).toContain('backfill');
	});

	it('no lanza si una consulta falla', async () => {
		state.falla = true;

		await expect(vigilarPadron()).resolves.toEqual({
			ok: false,
			clientesSinIndice: null,
			reservasSinCorreo: null,
			reservasSinDocumento: null
		});
	});
});

describe('GET /api/cron/sync-feed-health — padrón', () => {
	it('informa los tres conteos en la respuesta', async () => {
		state.clientes = 2;
		state.correos = 3;

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.padron).toMatchObject({
			ok: true,
			clientesSinIndice: 2,
			reservasSinCorreo: 3,
			reservasSinDocumento: 0
		});
		expect(state.logs).toHaveLength(1);
	});

	it('con el feed caído responde 503 sin perder el estado del padrón', async () => {
		state.feedOk = false;
		state.correos = 1;

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(503);
		expect(body.padron).toMatchObject({ ok: true, reservasSinCorreo: 1 });
	});
});
