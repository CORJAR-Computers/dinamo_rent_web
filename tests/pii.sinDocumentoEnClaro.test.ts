import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guarda estática: ninguna ruta vuelve a buscar ni a hacer `upsert` por
 * `docNumber` en claro.
 *
 * Desde el corte de PII el documento se guarda cifrado (el cifrado es aleatorio,
 * así que dos escrituras del mismo documento dan ciphertexts distintos) y la
 * única clave que encuentra a un cliente es `docNumberHash`. Hoy la extensión de
 * `db` traduciría un `where: { docNumber }` al índice ciego, pero eso solo vale
 * mientras la consulta pase por la extensión: con `dbSinPii`, con SQL crudo o en
 * el backfill vuelve vacío y crea un duplicado. Además el `upsert` por documento
 * en claro fue exactamente lo que abrió la ventana del 1-dic-2026: Prisma lo
 * compila a `INSERT … ON CONFLICT`, y el índice que necesitaba ya no existe.
 *
 * Por eso la guarda no mira el comportamiento —que puede quedar bien por
 * casualidad— sino el código: recorre `src/` y falla si un `where` (literal o
 * asignado) menciona `docNumber`.
 *
 * Lo que sí puede seguir en claro, y no se marca:
 *  - `docNumber` como campo de escritura (`data: { docNumber }`), que es lo que
 *    la extensión cifra y rehashea;
 *  - `docNumber: true` en un `select`;
 *  - cualquier `docNumberHash`, que es justo lo que se espera encontrar;
 *  - el filtro de migración `docNumber: { not: '' }`, que no busca ningún
 *    documento: pregunta si la columna está vacía para no contar dos veces al
 *    cliente de mostrador sin cédula. Se permite esa forma exacta y ninguna
 *    otra, porque con un valor sí identifica una fila.
 */

const CAMPO = 'docNumber';

export type Hallazgo = {
	archivo: string;
	linea: number;
	fragmento: string;
};

/**
 * Deja solo el código: vacía comentarios (`//`, `/* *\/`, `<!-- -->`) y el
 * contenido de los literales de cadena, conservando los saltos de línea para que
 * el número de línea del hallazgo siga siendo el del archivo original.
 *
 * Se vacían las cadenas porque `'where: { docNumber }'` dentro de un mensaje de
 * error no es una consulta, y un `//` dentro de una URL no abre un comentario.
 */
export function soloCodigo(texto: string): string {
	let salida = '';
	let i = 0;
	const fin = texto.length;

	while (i < fin) {
		const c = texto[i];
		const siguiente = texto[i + 1];

		if (c === '/' && siguiente === '/') {
			while (i < fin && texto[i] !== '\n') {
				salida += ' ';
				i++;
			}
			continue;
		}

		if (c === '/' && siguiente === '*') {
			const cierre = texto.indexOf('*/', i + 2);
			const hasta = cierre === -1 ? fin : cierre + 2;
			while (i < hasta) {
				salida += texto[i] === '\n' ? '\n' : ' ';
				i++;
			}
			continue;
		}

		if (c === '<' && texto.startsWith('<!--', i)) {
			const cierre = texto.indexOf('-->', i + 4);
			const hasta = cierre === -1 ? fin : cierre + 3;
			while (i < hasta) {
				salida += texto[i] === '\n' ? '\n' : ' ';
				i++;
			}
			continue;
		}

		if (c === '"' || c === "'" || c === '`') {
			const comilla = c;
			salida += comilla;
			i++;
			while (i < fin) {
				const d = texto[i];
				if (d === '\\') {
					salida += '  ';
					i += 2;
					continue;
				}
				salida += d === '\n' ? '\n' : ' ';
				i++;
				if (d === comilla) break;
			}
			continue;
		}

		salida += c;
		i++;
	}

	return salida;
}

/** Bloque `{ … }` que empieza en `desde`, con las llaves equilibradas. */
function bloqueDeLlaves(texto: string, desde: number): string | null {
	let profundidad = 0;
	for (let i = desde; i < texto.length; i++) {
		if (texto[i] === '{') profundidad++;
		else if (texto[i] === '}') {
			profundidad--;
			if (profundidad === 0) return texto.slice(desde, i + 1);
		}
	}
	return null;
}

/**
 * Hallazgos de `docNumber` en un `where`, tanto en el literal
 * `where: { … }` como en la asignación `where.docNumber = …`. Recorre los
 * objetos anidados (`AND`, `OR`, `NOT`, relaciones), porque un documento en
 * claro escondido un nivel más abajo sigue siendo una búsqueda en claro.
 */
export function buscarDocumentoEnClaro(texto: string, archivo = 'memoria.ts'): Hallazgo[] {
	const codigo = soloCodigo(texto);
	const hallazgos: Hallazgo[] = [];
	const lineaDe = (posicion: number) => codigo.slice(0, posicion).split('\n').length;

	const literales = /(?<![\w$.])where\s*:\s*\{/g;
	let literal: RegExpExecArray | null;
	while ((literal = literales.exec(codigo))) {
		const abre = codigo.indexOf('{', literal.index);
		const bloque = bloqueDeLlaves(codigo, abre);
		if (!bloque) continue;

		const campos = new RegExp(`(?<![\\w$.])${CAMPO}\\s*:`, 'g');
		let campo: RegExpExecArray | null;
		while ((campo = campos.exec(bloque))) {
			const inicio = abre + campo.index;
			// `docNumber: { not: '' }` cuenta como filtro de migración, no como
			// búsqueda: el desenmascarado es 1:1, así que el offset vale en `texto`.
			if (/^docNumber\s*:\s*\{\s*not\s*:\s*(['"`])\1\s*\}/.test(texto.slice(inicio))) {
				continue;
			}
			hallazgos.push({
				archivo,
				linea: lineaDe(inicio),
				fragmento: bloque.replace(/\s+/g, ' ').trim().slice(0, 140)
			});
		}
	}

	const asignaciones = new RegExp(`(?<![\\w$.])where\\s*\\.\\s*${CAMPO}\\s*=`, 'g');
	let asignacion: RegExpExecArray | null;
	while ((asignacion = asignaciones.exec(codigo))) {
		hallazgos.push({
			archivo,
			linea: lineaDe(asignacion.index),
			fragmento: codigo.slice(asignacion.index, asignacion.index + 140).replace(/\s+/g, ' ')
		});
	}

	return hallazgos;
}

/** Archivos de la aplicación (sin `src/generated`, que es código de Prisma). */
function archivosFuente(): string[] {
	const raiz = path.resolve(process.cwd(), 'src');
	const salida: string[] = [];
	const pila = [raiz];

	while (pila.length > 0) {
		const dir = pila.pop() as string;
		for (const entrada of readdirSync(dir, { withFileTypes: true })) {
			const ruta = path.join(dir, entrada.name);
			if (entrada.isDirectory()) {
				if (entrada.name === 'generated' || entrada.name === 'node_modules') continue;
				pila.push(ruta);
				continue;
			}
			if (!/\.(ts|js|svelte)$/.test(entrada.name) || entrada.name.endsWith('.d.ts')) continue;
			salida.push(ruta);
		}
	}

	return salida.sort();
}

describe('el detector de documento en claro', () => {
	it('marca un `findUnique` por `docNumber`', () => {
		const hallazgos = buscarDocumentoEnClaro(
			"db.customer.findUnique({ where: { docNumber: cleanDoc } });"
		);

		expect(hallazgos).toHaveLength(1);
		expect(hallazgos[0].linea).toBe(1);
	});

	it('marca un `upsert` por `docNumber`', () => {
		const hallazgos = buscarDocumentoEnClaro(
			[
				'db.customer.upsert({',
				'  where: { docNumber: cleanDoc },',
				"  create: { docNumber: cleanDoc },",
				'  update: {}',
				'});'
			].join('\n')
		);

		expect(hallazgos).toHaveLength(1);
		expect(hallazgos[0].linea).toBe(2);
	});

	it('marca el documento escondido en un `AND`', () => {
		const hallazgos = buscarDocumentoEnClaro(
			'db.customer.findMany({ where: { AND: [{ email: x }, { docNumber: y }] } });'
		);

		expect(hallazgos).toHaveLength(1);
	});

	it('marca la asignación a un `where` construido por partes', () => {
		const hallazgos = buscarDocumentoEnClaro('where.docNumber = doc;');

		expect(hallazgos).toHaveLength(1);
	});

	it('deja pasar el filtro de migración «no está vacío»', () => {
		expect(
			buscarDocumentoEnClaro(
				"dbSinPii.customer.count({ where: { docNumber: { not: '' }, docNumberHash: null } });"
			)
		).toEqual([]);
		// Con un valor ya no es un filtro de estado: identifica una fila.
		expect(
			buscarDocumentoEnClaro("db.customer.findFirst({ where: { docNumber: { not: '1020' } } });")
		).toHaveLength(1);
	});

	it('no marca el índice ciego ni el documento de escritura', () => {
		expect(
			buscarDocumentoEnClaro(
				[
					'db.customer.findUnique({ where: { docNumberHash: hashDocumento(doc) } });',
					'db.customer.create({ data: { docNumber: cleanDoc } });',
					'db.customer.findMany({ select: { docNumber: true } });',
					'const where = {}; where.customerIdNumber = doc;'
				].join('\n')
			)
		).toEqual([]);
	});

	it('no marca lo que solo aparece en un comentario o en un mensaje', () => {
		expect(
			buscarDocumentoEnClaro(
				[
					'// antes: where: { docNumber: cleanDoc }',
					"const aviso = 'where: { docNumber } no se usa';",
					'/* where: { docNumber } */'
				].join('\n')
			)
		).toEqual([]);
	});
});

describe('rutas — sin búsquedas por documento en claro', () => {
	it('ninguna consulta filtra ni hace upsert por `docNumber`', () => {
		const archivos = archivosFuente();
		// Si el recorrido dejara de encontrar archivos, la guarda pasaría en vacío.
		expect(archivos.length).toBeGreaterThan(50);

		const hallazgos = archivos.flatMap((archivo) =>
			buscarDocumentoEnClaro(
				readFileSync(archivo, 'utf8'),
				path.relative(process.cwd(), archivo)
			)
		);

		expect(
			hallazgos,
			`Hay consultas por documento en claro; usa docNumberHash + hashDocumento:\n${JSON.stringify(hallazgos, null, 2)}`
		).toEqual([]);
	});
});
