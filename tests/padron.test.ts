import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Vigilancia del padrón: los clientes con documento y sin índice ciego son los
 * que un import por SQL dejó fuera del backfill, y son los que parten el padrón
 * en dos sin que nada falle. La comprobación corre dentro del cron diario de
 * salud del feed.
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
	sinIndice: 0,
	consulta: null as Obj | null,
	consultaFalla: false,
	feedOk: true,
	reciente: null as Obj | null,
	logs: [] as Obj[]
}));

vi.mock('#lib/server/db.js', () => ({
	db: {
		syncLog: {
			findFirst: async () => state.reciente,
			create: async (args: Obj) => {
				state.logs.push(args.data as Obj);
				return args;
			}
		}
	},
	dbSinPii: {
		customer: {
			count: async (args: Obj) => {
				state.consulta = args;
				if (state.consultaFalla) throw new Error('relation "customers" does not exist');
				return state.sinIndice;
			}
		}
	}
}));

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

const { clientesSinIndice, registrarClientesSinIndice } = await import(
	'../src/lib/server/padron.js'
);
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
	state.sinIndice = 0;
	state.consulta = null;
	state.consultaFalla = false;
	state.feedOk = true;
	state.reciente = null;
	state.logs = [];
});

describe('clientesSinIndice', () => {
	it('cuenta por `dbSinPii` con el filtro que evita el falso positivo del cliente sin cédula', async () => {
		state.sinIndice = 4;

		await expect(clientesSinIndice()).resolves.toBe(4);
		// El `docNumber <> ''` es obligatorio: un cliente sin documento nunca
		// tendrá hash, y sin el filtro el contador jamás bajaría a 0.
		expect(state.consulta).toEqual({
			where: { docNumber: { not: '' }, docNumberHash: null }
		});
	});
});

describe('registrarClientesSinIndice', () => {
	it('deja una fila FAILED con el número y la reparación', async () => {
		await expect(registrarClientesSinIndice(3)).resolves.toBe(true);

		expect(state.logs).toHaveLength(1);
		expect(state.logs[0]).toMatchObject({
			entity: 'SYSTEM',
			entityId: 'PADRON_CLIENTES',
			status: 'FAILED'
		});
		expect(String(state.logs[0].message)).toContain('3');
		expect(String(state.logs[0].message)).toContain('backfill');
		expect(state.logs[0].payload).toMatchObject({ clientesSinIndice: 3 });
	});

	it('no repite la fila si ya avisó en las últimas 24 h', async () => {
		state.reciente = { id: 'log_1' };

		await expect(registrarClientesSinIndice(3)).resolves.toBe(false);
		expect(state.logs).toHaveLength(0);
	});
});

describe('GET /api/cron/sync-feed-health — padrón', () => {
	it('con el padrón completo responde 200, informa 0 y no escribe nada', async () => {
		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.padron).toMatchObject({ ok: true, clientesSinIndice: 0 });
		expect(state.logs).toHaveLength(0);
	});

	it('con clientes sin índice avisa en la respuesta y en SyncLog', async () => {
		state.sinIndice = 2;

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.padron).toMatchObject({ ok: true, clientesSinIndice: 2 });
		expect(state.logs).toHaveLength(1);
	});

	it('si la consulta del padrón falla, el feed sigue mandando en el código de estado', async () => {
		state.consultaFalla = true;

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.padron).toMatchObject({ ok: false, clientesSinIndice: null });
	});

	it('cuando el feed falla responde 503 pero igual deja el estado del padrón', async () => {
		state.feedOk = false;
		state.sinIndice = 1;

		const res = await run();
		const body = (await res.json()) as Obj;

		expect(res.status).toBe(503);
		expect(body.padron).toMatchObject({ ok: true, clientesSinIndice: 1 });
		expect(state.logs).toHaveLength(1);
	});
});
