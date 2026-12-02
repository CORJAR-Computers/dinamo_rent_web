import js from '@eslint/js';
import globals from 'globals';
import ts from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';

export default ts.config(
	{
		// mejoras/ son páginas borradoras fuera de src/routes: no se compilan ni se sirven.
		ignores: ['.svelte-kit/**', 'build/**', 'dist/**', '.vercel/**', 'node_modules/**', 'mejoras/**', 'src/generated/**']
	},
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs.recommended,
	{
		languageOptions: {
			globals: {
				...globals.browser,
				...globals.node
			}
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				parser: ts.parser
			}
		}
	},
	{
		// Ninguna ruta busca ni hace upsert por el documento en claro: desde el corte
		// de PII el cifrado es aleatorio, así que la única clave que encuentra a un
		// cliente es `docNumberHash`. Un `where: { docNumber }` solo acierta si la
		// consulta pasa por la extensión de `db`; con `dbSinPii`, con SQL crudo o en
		// el backfill vuelve vacío y crea un duplicado, que es como se parte el padrón
		// en dos sin que nada falle. Y el `upsert` por documento fue lo que abrió la
		// ventana del 1-dic-2026: Prisma lo compila a `INSERT … ON CONFLICT` sobre un
		// índice que la migración ya había retirado.
		//
		// La única forma permitida es el filtro de migración `docNumber: { not: '' }`
		// —pregunta si la columna está vacía, no identifica ninguna fila por su
		// valor— y lleva su `eslint-disable-next-line` con la razón al lado.
		files: ['src/**/*.ts'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector:
						"Property[key.name='where'] ObjectExpression > Property[key.name='docNumber']",
					message:
						'El documento se busca por docNumberHash: `where: { docNumber }` en claro solo funciona si la consulta pasa por la extensión de db.'
				},
				{
					selector:
						"AssignmentExpression > MemberExpression.left[object.name='where'][property.name='docNumber']",
					message:
						'El documento se busca por docNumberHash, también al construir el where por partes (`where.docNumber = …`).'
				}
			]
		}
	}
);
