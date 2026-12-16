import { describe, expect, it, vi } from 'vitest';

/**
 * `POST /api/payments/create-session` con un cuerpo que no es JSON: responde 400
 * (error del cliente), no 500, y no toca la base.
 */

vi.mock('#lib/server/rateLimit.js', () => ({
	checkRateLimit: async () => ({ allowed: true, remaining: 8, retryAfterSeconds: 0 }),
	resetRateLimit: async () => {}
}));

const dbLlamadas = vi.hoisted(() => ({ total: 0 }));

vi.mock('#lib/server/db.js', () => ({
	db: {
		reservation: {
			findUnique: async () => {
				dbLlamadas.total += 1;
				return null;
			}
		}
	}
}));

const { POST } = (await import(
	'../src/routes/api/payments/create-session/+server.js'
)) as unknown as {
	POST: (ctx: { request: Request; url: URL; getClientAddress: () => string }) => Promise<Response>;
};

describe('POST /api/payments/create-session — JSON inválido', () => {
	it('responde 400 sin consultar la base', async () => {
		const res = await POST({
			request: new Request('http://localhost/api/payments/create-session', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{no es json'
			}),
			url: new URL('http://localhost/api/payments/create-session'),
			getClientAddress: () => '10.0.0.1'
		});

		expect(res.status).toBe(400);
		expect(dbLlamadas.total).toBe(0);
	});
});
