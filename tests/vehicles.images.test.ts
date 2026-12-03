import { describe, expect, it } from 'vitest';

/**
 * Regresión de la validación de `vehicle.image` en la API de flota.
 *
 * El modal de Flota guarda la foto como data URL (WebP de 800 px) o como URL,
 * y los vehículos del seed usan una ruta local. Los endpoints
 * `POST /api/vehicles` y `PUT /api/vehicles/[id]` aceptaban cualquier cadena:
 * `http://`, otros esquemas o una imagen de megabytes acababan en la base.
 */

import { validarImagenVehiculo } from '../src/lib/server/imageData.js';

/** Data URL mínima y válida, del tipo que produce `imageCompression.ts`. */
const WEBP_VALIDA =
	'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJQBOgCHwAP7+4AAAAA==';

describe('validarImagenVehiculo — foto de la flota', () => {
	it('acepta una URL https y la devuelve tal cual', () => {
		const resultado = validarImagenVehiculo('https://images.unsplash.com/photo-1?w=800');

		expect(resultado.error).toBeUndefined();
		expect(resultado.valor).toBe('https://images.unsplash.com/photo-1?w=800');
	});

	it('acepta el data URL WebP que produce el panel', () => {
		const resultado = validarImagenVehiculo(WEBP_VALIDA);

		expect(resultado.error).toBeUndefined();
		expect(resultado.valor).toBe(WEBP_VALIDA);
	});

	it('acepta la ruta local que usan los vehículos del seed', () => {
		const resultado = validarImagenVehiculo('/images/flota/onix.jpg');

		expect(resultado.error).toBeUndefined();
		expect(resultado.valor).toBe('/images/flota/onix.jpg');
	});

	it('trata vacío, null y undefined como «sin imagen»', () => {
		expect(validarImagenVehiculo('').valor).toBeNull();
		expect(validarImagenVehiculo(null).valor).toBeNull();
		expect(validarImagenVehiculo(undefined).valor).toBeNull();

		expect(validarImagenVehiculo('').error).toBeUndefined();
		expect(validarImagenVehiculo(undefined).error).toBeUndefined();
	});

	it('rechaza una URL http aunque apunte a una imagen', () => {
		const resultado = validarImagenVehiculo('http://dinamorentacar.co/foto.jpg');

		expect(resultado.valor).toBeNull();
		expect(String(resultado.error)).toContain('https');
	});

	it('rechaza un esquema javascript:', () => {
		const resultado = validarImagenVehiculo('javascript:alert(1)');

		expect(resultado.valor).toBeNull();
		expect(resultado.error).toBeTruthy();
	});

	it('rechaza un data URL que no es imagen o no es base64', () => {
		expect(validarImagenVehiculo('data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==').error).toContain(
			'JPEG, PNG o WebP'
		);
		expect(validarImagenVehiculo('data:image/png;base64,<script>alert(1)</script>').error).toBeTruthy();
	});

	it('rechaza una imagen por encima del tope de tamaño', () => {
		const resultado = validarImagenVehiculo(`data:image/png;base64,${'A'.repeat(2_000_000)}`);

		expect(resultado.valor).toBeNull();
		expect(String(resultado.error)).toContain('1,5 MB');
	});

	it('rechaza rutas que no son una imagen local de la app', () => {
		expect(validarImagenVehiculo('images/flota/onix.jpg').error).toBeTruthy();
		expect(validarImagenVehiculo('/images/../privado.jpg').error).toBeTruthy();
		expect(validarImagenVehiculo('/images/flota/onix.gif').error).toBeTruthy();
	});

	it('rechaza valores que no son texto', () => {
		const resultado = validarImagenVehiculo(123);

		expect(resultado.valor).toBeNull();
		expect(String(resultado.error)).toContain('URL https');
	});
});
