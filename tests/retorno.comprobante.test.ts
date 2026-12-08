import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * `src/routes/pago/retorno/+page.svelte` — comprobante público de la reserva.
 *
 * La vista que sirve `/api/reservations/[id]` ya no incluye `customerName` ni
 * `customerLastname` (está fijado en `reservations.api.test.ts`), pero eso solo
 * protege el dato hasta la respuesta: si la plantilla volviera a pintar el
 * titular con un select propio, o el mensaje de WhatsApp volviera a saludar por
 * su nombre, el filtrado del servidor no lo notaría y ninguna otra prueba lo
 * mira. El código de reserva sí viaja y es lo que identifica la operación en el
 * mostrador.
 *
 * La comprobación es sobre la fuente porque el repo no tiene DOM de pruebas
 * (`jsdom`, `@testing-library/svelte`): montar la página obligaría a añadir esas
 * dependencias y a simular `$app/state`, `$app/paths` y el `fetch` de la carga.
 * Lo que se vigila son dos textos concretos, no la maquetación.
 */
const fuente = readFileSync(new URL('../src/routes/pago/retorno/+page.svelte', import.meta.url), 'utf8');

/** Trozo de la fuente que ocupa una función, contando llaves desde su firma. */
function cuerpoDeFuncion(firma: string): string {
	const inicio = fuente.indexOf(firma);
	expect(inicio, `no encuentro \`${firma}\` en el comprobante`).toBeGreaterThan(-1);

	const abre = fuente.indexOf('{', inicio);
	let profundidad = 0;
	for (let i = abre; i < fuente.length; i += 1) {
		if (fuente[i] === '{') profundidad += 1;
		else if (fuente[i] === '}') {
			profundidad -= 1;
			if (profundidad === 0) return fuente.slice(abre, i + 1);
		}
	}

	throw new Error(`llaves sin cerrar en \`${firma}\``);
}

/** Trozo de la fuente que ocupa un `{#snippet …}{/snippet}`. */
function cuerpoDeSnippet(nombre: string): string {
	const inicio = fuente.indexOf(`{#snippet ${nombre}`);
	expect(inicio, `no encuentro el snippet \`${nombre}\``).toBeGreaterThan(-1);

	const fin = fuente.indexOf('{/snippet}', inicio);
	expect(fin, `el snippet \`${nombre}\` no cierra`).toBeGreaterThan(inicio);

	return fuente.slice(inicio, fin);
}

describe('comprobante público — la reserva se identifica por su código', () => {
	it('el mensaje de WhatsApp cita el código de reserva', () => {
		const mensaje = cuerpoDeFuncion('function getWhatsAppUrl(): string');

		// Etiqueta y valor en la misma línea del texto que se envía: si alguien
		// cambia el código por otro dato, la prueba cae.
		expect(mensaje).toMatch(/\*Código:\*\s*\$\{reservation\.code\}/);
	});

	it('el mensaje de WhatsApp no lleva el nombre del titular', () => {
		const mensaje = cuerpoDeFuncion('function getWhatsAppUrl(): string');

		expect(mensaje).not.toMatch(/customer(Name|Lastname)|customer\.|titular/i);
	});

	it('la ficha del comprobante muestra el código', () => {
		const ficha = cuerpoDeSnippet('receiptTrip(r: ReservationData)');

		// «Código:» seguido del valor, aunque el markup cambie de línea o de clase.
		expect(ficha).toMatch(/Código:<\/span>\s*<span[^>]*>\{r\.code\}/);
	});

	it('la ficha del comprobante no interpola datos del titular', () => {
		const ficha = cuerpoDeSnippet('receiptTrip(r: ReservationData)');

		expect(ficha).not.toMatch(/\{r\.(customer|driver|customerName|customerLastname)/);
	});

	it('la página no vuelve a pedir los campos retirados de la vista pública', () => {
		// Un `ReservationData` con `customerName` obligaría a que el select
		// público lo devolviera: el filtro del servidor y el de aquí caerían
		// juntos, que es justo lo que hay que impedir.
		expect(fuente).not.toMatch(/customerName|customerLastname/);
	});
});
