# 🚗 Dinamo Rent a Car — Plataforma Web de Reservas

[![Organization](https://img.shields.io/badge/Org-CORJAR--Computers-orange.svg)](https://github.com/CORJAR-Computers)
[![Framework](https://img.shields.io/badge/SvelteKit-2.x-FF3E00.svg)](https://kit.svelte.dev/)
[![Svelte](https://img.shields.io/badge/Svelte-5.x_(Runes)-FF3E00.svg)](https://svelte.dev/)
[![CSS](https://img.shields.io/badge/Tailwind_CSS-v4.0-38B2AC.svg)](https://tailwindcss.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6.svg)](https://www.typescriptlang.org/)

Plataforma web oficial de reservas en línea para **Dinamo Rent a Car** en Cartagena de Indias, Colombia. Diseñada como el canal comercial de cara al cliente y turistas, sincronizada con la aplicación de escritorio **[Dinamo Rent ERP](https://github.com/CORJAR-Computers/dinamo_rent_tr)** que opera como mostrador operativo.

---

## 🌟 Características Principales

- 📍 **Punto Único de Entrega y Devolución**: La entrega y la devolución se realizan únicamente en la oficina principal de Crespo; las devoluciones en otra ciudad se coordinan en la oficina o por WhatsApp.
- ⏱️ **Cotizador en Tiempo Real**: Cálculo preciso de tarifas por días de 24 horas y desglose transparente.
- 💵 **Moneda Dual (COP / USD)**: Conversión instantánea de tarifas y depósitos para turistas internacionales y clientes locales.
- 🚙 **Catálogo de Flota por Categorías**: Filtros para vehículos Económicos, Sedanes familiares, SUVs / Camionetas de turismo y Gama Alta 4x4.
- 📝 **Flujo de Check-in y Reserva en 4 Pasos**:
  1. **Coberturas y Adicionales**: Elección entre Seguro Básico Legal y *Cobertura Total Cero Deducible* (con reducción de garantía), más adicionales (sillas de bebé, segundo conductor, tanque lleno).
  2. **Registro del Conductor**: Captura validada de nombres, documento de identidad (CC, CE, Pasaporte), WhatsApp, email y licencia.
  3. **Canvas de Firma Digital Táctil**: Lienzo interactivo para que el usuario firme con su dedo desde cualquier teléfono inteligente o mouse en PC (conforme a la Ley 527 de 1999 de comercio electrónico en Colombia).
  4. **Voucher Digital & WhatsApp Directo**: Generación de código único de pre-reserva (`DIN-AAAA-XXXXXXXX`, 8 caracteres Crockford con azar criptográfico) con botón de enlace directo que envía todos los datos formateados al asesor de mostrador.
- 🛡️ **Políticas Claras de Garantía**: Explicación de la tarjeta vinculada por tokenización como respaldo del contrato, sin retención de cupo ni cobro anticipado del depósito.

---

## 🏗️ Arquitectura del Ecosistema

El proyecto forma parte del ecosistema integral de Dinamo Rent a Car:

```text
┌─────────────────────────────────────────────────────────────┐
│                        NUBE (WEB)                           │
│  Dinamo Rent Web (SvelteKit 2 + Svelte 5 + Tailwind CSS v4) │
│  - Catálogo online, cotizador y firma digital               │
│  - Checkout, vouchers y pasarela de pagos                   │
└──────────────────────────────┬──────────────────────────────┘
                               │ Sincronización Segura
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                    MOSTRADOR (DESKTOP)                      │
│  Dinamo Rent ERP (Tauri V2 + Rust + SvelteKit + Firebird)   │
│  - Recepción de reservas web                                │
│  - Botón: [Convertir Reserva en Renta]                      │
│  - Inspección física, bloqueo con datáfono y contrato       │
└─────────────────────────────────────────────────────────────┘
```

---

## 🛠️ Stack Tecnológico

| Capa | Tecnología |
| :--- | :--- |
| **Framework Web** | [SvelteKit 2](https://kit.svelte.dev/) |
| **Librería de Componentes** | [Svelte 5](https://svelte.dev/) (con sistema de *Runes*: `$state`, `$derived`, `$props`) |
| **Estilos y Diseño** | [Tailwind CSS v4](https://tailwindcss.com/) + `@tailwindcss/vite` |
| **Lenguaje** | [TypeScript](https://www.typescriptlang.org/) |
| **Tipografía e Íconos** | Google Fonts (*Outfit* & *Plus Jakarta Sans*) + FontAwesome 6 |
| **Despliegue** | Vercel / Cloudflare Pages con soporte SSR |

---

## 📂 Estructura del Proyecto

```text
dinamo_rent_web/
├── Assets/                 # Recursos gráficos originales de alta resolución
│   ├── LogoDinamo.png      # Logo original
│   └── LogoDinamo_clean.png# Logo procesado con transparencia
├── static/                 # Archivos estáticos servidos públicamente
│   ├── favicon.png         # Escudo Dinamo como favicon
│   └── images/             # Logotipos y fotos optimizadas
├── src/
│   ├── app.css             # Estilos globales y tokens corporativos Tailwind v4
│   ├── app.html            # Plantilla HTML base con fuentes y metadatos SEO
│   ├── lib/
│   │   ├── components/     # Componentes modulares Svelte 5
│   │   │   ├── Navbar.svelte         # Barra de navegación con logo y moneda
│   │   │   ├── HeroSearch.svelte     # Hero y buscador de fechas/horas
│   │   │   ├── FleetCatalog.svelte   # Catálogo y pestañas de categorías
│   │   │   ├── CarCard.svelte        # Tarjeta individual con precio dinámico
│   │   │   ├── BookingModal.svelte   # Modal de reserva en 4 pasos
│   │   │   ├── SignatureCanvas.svelte# Lienzo táctil para firma digital
│   │   │   ├── ProcessSteps.svelte   # Cómo funciona el alquiler
│   │   │   ├── TrustBadges.svelte    # Garantías y requisitos
│   │   │   └── Footer.svelte         # Ubicaciones y datos de contacto
│   │   ├── data/
│   │   │   └── fleet.ts              # Catálogo de vehículos, categorías y tarifas
│   │   ├── stores/
│   │   │   └── bookingStore.svelte.ts# Store reactivo global con Svelte 5 runes
│   │   └── utils/
│   │       └── formatters.ts         # Formateadores de moneda (COP/USD) y fechas
│   └── routes/
│       ├── +layout.svelte  # Layout principal de la aplicación
│       └── +page.svelte    # Página de inicio con todas las secciones integradas
├── package.json
├── svelte.config.js
├── tsconfig.json
└── vite.config.ts
```

---

## 🚀 Instalación y Desarrollo Local

### 1. Prerrequisitos

- [Node.js](https://nodejs.org/) **24.x** — fijada en `.nvmrc` y en `engines`
- [npm](https://www.npmjs.com/) v10 o superior

> ⚠️ **Node 24 es obligatorio.** `@sveltejs/adapter-vercel` rechaza otras versiones al
> compilar (`Unsupported Node.js version`) y el build falla al final. Por eso el CI
> compila con 24 y la versión está fijada en `.nvmrc` + `engines`. Con `nvm` o `fnm`,
> `nvm use` / `fnm use` en la raíz del proyecto lee `.nvmrc`; sin gestor de versiones,
> npm avisa con `EBADENGINE` al instalar.

> 🪟 **En Windows, activa además el Modo para desarrolladores** (Configuración → Sistema →
> Para desarrolladores). `adapter-vercel` crea symlinks en `.vercel/output` y Windows solo lo
> permite a un administrador o con esa opción activa: sin ella, `VERCEL=1 npm run build` falla
> con `EPERM: operation not permitted, symlink`. El CI corre en Ubuntu y no lo necesita.

### 2. Clonar el Repositorio

```bash
git clone https://github.com/CORJAR-Computers/dinamo_rent_web.git
cd dinamo_rent_web
```

### 3. Instalar Dependencias

```bash
npm install
```

### 4. Iniciar Servidor de Desarrollo

```bash
npm run dev
```

La aplicación estará disponible de inmediato en `http://localhost:5174/`.

### 5. Verificación de Tipos y Sintaxis

```bash
npm run check
```

### 6. Compilar para Producción

```bash
npm run build
```

> 🪟 En Windows, `VERCEL=1 npm run build` falla con `EPERM: symlink` si no está
> activo el Modo desarrollador; el adaptador real se valida en el CI, no en local.

---

## 🤝 Cómo contribuir a `main`

`main` está protegida: **no se puede hacer push directo**. Todo cambio entra por rama + pull request. Esto no es una convención del equipo, es lo que GitHub aplica en el servidor:

| Regla | Qué significa para ti |
| --- | --- |
| Check requerido **`svelte-check + guardia de contacto`** | El PR no se mergea hasta que ese check esté en verde sobre su último commit. El nombre es literal (sale de `check.yml`), no se renombra: si cambia, la protección se queda esperando un check que ya no existe y bloquea todos los merges. |
| **`enforce_admins: true`** | La regla la cumple **todo el mundo**, incluido el owner de la organización. No hay bypass de admin: si el check no está en verde, `git push` a `main` falla con `GH006` aunque tengas permisos de administrador. |
| **`Automerge`** (`.github/workflows/automerge.yml`) | Cuando el check del PR termina en verde, el workflow mergea el PR por **squash** (un commit con el título del PR) con el `GITHUB_TOKEN` del repo, sin aprobaciones (no hay revisiones obligatorias). Luego relanza el check sobre `main`. |
| Etiqueta **`no-automerge`** | Deja el PR abierto aunque el CI esté verde. Para publicarlo: quitar la etiqueta y lanzar `gh workflow run check.yml --ref <rama>`. |

Flujo normal:

```bash
git switch -c <tipo>/<asunto>      # rama desde main
# ... commits ...
git push -u origin <tipo>/<asunto>
gh pr create --base main          # Check corre solo; Automerge mergea al quedar verde
```

Antes de subir, corre `npm run check` en local: es el mismo comando que exige el CI (svelte-check + guardia de contacto) y el pre-commit ya pasa la guardia de contacto, así no te enteras del fallo recién en el PR.

> Detalle completo —las siete reglas de la protección, qué hace cada workflow, cómo mergea y por qué no hay rulesets ni auto-merge nativo— en **[`docs/GOBERNANZA_REPO.md`](docs/GOBERNANZA_REPO.md)**.

---

## 📄 Licencia y Créditos

Desarrollado por **CORJAR Computers** para **Dinamo Rent a Car** (Cartagena de Indias, Colombia).  
Todos los derechos reservados © 2026.
