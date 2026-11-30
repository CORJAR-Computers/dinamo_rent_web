/**
 * imageData.ts — Validación de las imágenes que llegan en data URL.
 *
 * La web comprime cédula, licencia y firma a WebP/JPEG en el navegador
 * (`utils/imageCompression.ts`) y el servidor guardaba la cadena tal cual: cabía
 * cualquier cosa, incluido contenido que no es una imagen o una imagen de
 * megabytes. Aquí se acota el tipo y el tamaño antes de escribir en la base.
 */

/** Tipos que produce el compresor del navegador, más PNG por compatibilidad. */
const MIME_PERMITIDOS = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

/**
 * Tope del data URL completo (~1,5 MB de base64). El compresor deja las fotos
 * muy por debajo (1280 px, calidad 0,75), así que no rechaza nada legítimo y
 * evita que una petición infle la base.
 */
export const MAX_DATA_URL_CHARS = 2_000_000;

export interface ImagenValidada {
  /** Data URL normalizado, o `null` si el campo venía vacío. */
  valor: string | null;
  /** Motivo del rechazo; solo cuando la imagen no es válida. */
  error?: string;
}

/**
 * Valida el data URL de un campo de imagen opcional.
 *
 * Acepta lo que produce el navegador (`data:image/(webp|jpeg|png);base64,…`) y
 * rechaza el resto: otro MIME, texto que no es base64 o un tamaño desmedido.
 */
export function validarImagenDataUrl(valor: unknown, campo: string): ImagenValidada {
  if (valor === undefined || valor === null) return { valor: null };
  if (typeof valor !== 'string') {
    return { valor: null, error: `${campo} debe ser una imagen en formato data URL.` };
  }

  const limpio = valor.trim();
  if (limpio === '') return { valor: null };

  const partes = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(limpio);
  if (!partes || !MIME_PERMITIDOS.includes(partes[1].toLowerCase())) {
    return { valor: null, error: `${campo} debe ser una imagen JPEG, PNG o WebP.` };
  }

  if (limpio.length > MAX_DATA_URL_CHARS) {
    return { valor: null, error: `${campo} supera el tamaño máximo permitido (1,5 MB).` };
  }

  return { valor: limpio };
}
