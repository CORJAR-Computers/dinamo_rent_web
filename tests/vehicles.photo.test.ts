import { describe, expect, it } from 'vitest';

/**
 * Regresión del guardado de la foto de flota en `vehicle_photos`.
 *
 * La foto ya no viaja como data URL dentro de `vehicles.image`: los bytes se
 * decodifican, se comprueba el tipo real por la firma del archivo (el MIME del
 * data URL lo escribe el cliente) y se sirven desde `/api/vehicles/[id]/imagen`
 * con una URL que incluye el hash, para que la caché inmutable no quede vieja.
 */

import {
	decodificarImagenDataUrl,
	esUrlFotoVehiculo,
	hashFoto,
	MAX_BYTES_FOTO_VEHICULO,
	tipoImagenPorBytes,
	urlFotoVehiculo,
	validarImagenVehiculo
} from '../src/lib/server/imageData.js';

/** WebP mínimo válido (cabecera RIFF…WEBP), del tipo que produce el panel. */
const WEBP_VALIDA =
	'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJQBOgCHwAP7+4AAAAA==';

const bytesDeDataUrl = (dataUrl: string) =>
	Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');

describe('decodificarImagenDataUrl — bytes de la foto', () => {
	it('devuelve los bytes y el tipo real de un WebP', () => {
		const resultado = decodificarImagenDataUrl(WEBP_VALIDA, MAX_BYTES_FOTO_VEHICULO, 'image');

		expect(resultado.error).toBeUndefined();
		expect(resultado.foto?.contentType).toBe('image/webp');
		expect(resultado.foto?.bytes.length).toBe(bytesDeDataUrl(WEBP_VALIDA).length);
	});

	it('se fija en la firma del archivo, no en el MIME declarado', () => {
		const comoJpeg = WEBP_VALIDA.replace('data:image/webp', 'data:image/jpeg');
		const resultado = decodificarImagenDataUrl(comoJpeg, MAX_BYTES_FOTO_VEHICULO, 'image');

		expect(resultado.foto?.contentType).toBe('image/webp');
	});

	it('rechaza base64 válido que no es una imagen', () => {
		const texto = `data:image/webp;base64,${Buffer.from('no soy una imagen').toString('base64')}`;
		const resultado = decodificarImagenDataUrl(texto, MAX_BYTES_FOTO_VEHICULO, 'image');

		expect(resultado.foto).toBeNull();
		expect(String(resultado.error)).toContain('no contiene una imagen');
	});

	it('rechaza una foto por encima del tope de la flota', () => {
		const grande = new Uint8Array(MAX_BYTES_FOTO_VEHICULO + 1);
		grande.set([0xff, 0xd8, 0xff], 0); // firma JPEG, para llegar al tope de tamaño
		const dataUrl = `data:image/jpeg;base64,${Buffer.from(grande).toString('base64')}`;

		const resultado = decodificarImagenDataUrl(dataUrl, MAX_BYTES_FOTO_VEHICULO, 'image');

		expect(resultado.foto).toBeNull();
		expect(String(resultado.error)).toContain('400 KB');
	});
});

describe('validarImagenVehiculo — foto que se guarda en la base', () => {
	it('acepta el data URL del panel y entrega la foto decodificada', () => {
		const resultado = validarImagenVehiculo(WEBP_VALIDA);

		expect(resultado.error).toBeUndefined();
		expect(resultado.valor).toBe(WEBP_VALIDA);
		expect(resultado.foto?.contentType).toBe('image/webp');
	});

	it('no entrega foto cuando el valor es una URL o una ruta del repo', () => {
		expect(validarImagenVehiculo('/images/flota/onix.jpg').foto).toBeUndefined();
		expect(validarImagenVehiculo('https://images.unsplash.com/photo-1').foto).toBeUndefined();
	});

	it('acepta la URL del propio endpoint para editar sin cambiar la foto', () => {
		const url = urlFotoVehiculo('cm3vehiculo123', 'a1b2c3d4e5f60718');
		const resultado = validarImagenVehiculo(url);

		expect(resultado.error).toBeUndefined();
		expect(resultado.valor).toBe(url);
		expect(resultado.foto).toBeUndefined();
	});
});

describe('URL y hash de la foto', () => {
	it('la URL lleva el hash recortado y el patrón la reconoce', () => {
		const url = urlFotoVehiculo('cm3vehiculo123', 'a1b2c3d4e5f60718293a4b5c6d7e8f90');

		expect(url).toBe('/api/vehicles/cm3vehiculo123/imagen?v=a1b2c3d4e5f60718');
		expect(esUrlFotoVehiculo(url)).toBe(true);
		expect(esUrlFotoVehiculo('/api/vehicles/cm3vehiculo123/imagen')).toBe(true);
	});

	it('no confunde con una foto propia otras rutas de la API', () => {
		expect(esUrlFotoVehiculo('/api/vehicles/cm3vehiculo123')).toBe(false);
		expect(esUrlFotoVehiculo('/api/vehicles/../imagen')).toBe(false);
		expect(esUrlFotoVehiculo('https://dinamorentacar.co/api/vehicles/x/imagen')).toBe(false);
	});

	it('el hash es estable y corto', () => {
		const bytes = bytesDeDataUrl(WEBP_VALIDA);

		expect(hashFoto(bytes)).toHaveLength(16);
		expect(hashFoto(bytes)).toBe(hashFoto(bytes));
		expect(tipoImagenPorBytes(new Uint8Array([0x00, 0x01]))).toBeNull();
	});
});
