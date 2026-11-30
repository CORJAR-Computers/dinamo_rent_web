import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTRATO_SYNC } from '../src/lib/server/syncContract.js';
import { OPERATIONAL_STATUSES, SYNC_EVENT_STATUSES } from '../src/lib/server/syncEvents.js';
import { ReservationStatus } from '#generated/client.js';

/**
 * El contrato de `POST /api/sync` vive en `src/lib/server/syncContract.ts` y su
 * copia distribuible en `docs/contrato-sync.json`, que es la que consume el ERP.
 *
 * Estos tests son el trinquete: si alguien cambia el contrato sin regenerar el
 * JSON (o cambia los estados del feed sin tocar el contrato), fallan aquí en vez
 * de aparecer como un 409 que el mostrador no sabe leer.
 */

const ARTEFACTO = new URL('../docs/contrato-sync.json', import.meta.url);

describe('contrato de /api/sync', () => {
	it('el JSON distribuible es exactamente el contrato del código', () => {
		const publicado = JSON.parse(readFileSync(ARTEFACTO, 'utf8'));

		expect(publicado).toEqual(CONTRATO_SYNC);
	});

	it('los estados del feed son los que declara el contrato', () => {
		expect([...OPERATIONAL_STATUSES]).toEqual(CONTRATO_SYNC.estadosOperativos);
		expect([...SYNC_EVENT_STATUSES]).toEqual(CONTRATO_SYNC.estadosFeed);
	});

	it('los estados del contrato son los del enum de Prisma', () => {
		expect([...CONTRATO_SYNC.estadosReserva].sort()).toEqual(Object.keys(ReservationStatus).sort());
	});

	it('el feed solo añade CANCELADA a los estados operativos', () => {
		expect(CONTRATO_SYNC.estadosFeed).toEqual([
			...CONTRATO_SYNC.estadosOperativos,
			'CANCELADA'
		]);
	});
});
