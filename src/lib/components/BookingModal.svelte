<script lang="ts">
    import { resolve } from "$app/paths";
    import { booking } from "#lib/stores/bookingStore.svelte.js";
    import {
        formatCurrency,
        formatDatePretty,
        formatDateTimePretty,
    } from "#lib/utils/formatters.js";
    import {
        CONTACT_PHONES,
        OFFICE_ADDRESS,
        telLink,
        whatsappLink,
    } from "#lib/data/contact.js";
    import { compressImageFile } from "#lib/utils/imageCompression.js";
    import {
        PLACETOPAY_DOCUMENT_TYPES,
        validateDocumentNumber,
        sanitizeDocNumberInput,
        normalizeDocType,
    } from "#lib/utils/documentValidation.js";
    import { FLEET_SECTION } from "#lib/data/sections.js";
    import SignatureCanvas from "./SignatureCanvas.svelte";

    /** Etapas del modal: única fuente de verdad para el indicador de pasos. */
    const STEPS = ["Seguros", "Conductor", "Firma", "Pago"];

    let vehicle = $derived(booking.selectedVehicle);
    let termsAccepted = $state(false);
    let privacyAccepted = $state(false);
    let formError = $state<string | null>(null);
    let processingDocPhoto = $state(false);
    let processingLicensePhoto = $state(false);
    let showDateEditor = $state(false);

    let isConflict = $derived(
        !booking.isAvailableForSelectedDates ||
            Boolean(
                formError &&
                    formError.toLowerCase().includes("no está disponible"),
            ) ||
            Boolean(
                booking.errorMessage &&
                    booking.errorMessage
                        .toLowerCase()
                        .includes("no está disponible"),
            ),
    );

    function goToFleetToChangeVehicle() {
        booking.closeModal();
        setTimeout(() => {
            const section = document.getElementById(FLEET_SECTION.id);
            if (section) {
                section.scrollIntoView({ behavior: "smooth" });
            }
        }, 150);
    }

    function toggleDateEditor() {
        showDateEditor = !showDateEditor;
    }

    async function handleDateChangeApply() {
        formError = null;
        booking.errorMessage = "";
        await booking.checkAvailability();
        showDateEditor = false;
    }

    let currentDocConfig = $derived(
        PLACETOPAY_DOCUMENT_TYPES[normalizeDocType(booking.driver.docType)] ||
            PLACETOPAY_DOCUMENT_TYPES.CC,
    );

    /**
     * Validación del documento en el propio campo (certificación Evertec WC):
     * - El carácter que no corresponde al tipo se descarta al instante, sin quedar
     *   visible en el campo (CC, TI, NIT y RUT son solo dígitos).
     * - Si el número no cumple el formato, se avisa ahí mismo antes de continuar,
     *   en lugar de limpiarlo en silencio antes de redirigir a la pasarela.
     */
    let docNumberTouched = $state(false);

    let docNumberError = $derived.by(() => {
        if (!docNumberTouched) return null;
        const check = validateDocumentNumber(
            booking.driver.docType,
            booking.driver.docNumber,
        );
        return check.valid ? null : (check.error ?? null);
    });

    function handleDocNumberInput(e: Event) {
        const input = e.target as HTMLInputElement;
        const clean = sanitizeDocNumberInput(
            booking.driver.docType,
            input.value,
        );
        // Se reescribe el valor limpio en el DOM: si no, la letra queda a la vista
        // cuando el estado no cambia (el usuario cree que el valor es válido).
        if (input.value !== clean) {
            const caret = input.selectionStart ?? clean.length;
            input.value = clean;
            input.setSelectionRange(caret, caret);
        }
        booking.driver.docNumber = clean;
        formError = null;
    }

    function handleDocTypeChange() {
        booking.driver.docNumber = sanitizeDocNumberInput(
            booking.driver.docType,
            booking.driver.docNumber,
        );
        docNumberTouched = false;
        formError = null;
    }

    async function handleDocPhotoUpload(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        processingDocPhoto = true;
        try {
            booking.docPhotoUrl = await compressImageFile(file, 1280, 0.75);
        } catch {
            formError = "No se pudo procesar la foto del documento. Intenta con otra imagen.";
        } finally {
            processingDocPhoto = false;
        }
    }

    async function handleLicensePhotoUpload(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        processingLicensePhoto = true;
        try {
            booking.licensePhotoUrl = await compressImageFile(file, 1280, 0.75);
        } catch {
            formError = "No se pudo procesar la foto de la licencia. Intenta con otra imagen.";
        } finally {
            processingLicensePhoto = false;
        }
    }

    function validateStep2(): boolean {
        const d = booking.driver;
        const nameRegex = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]+$/;
        if (!d.names.trim() || !d.lastnames.trim()) {
            formError = "Por favor ingresa nombre y apellidos completos.";
            return false;
        }
        if (!nameRegex.test(d.names.trim()) || !nameRegex.test(d.lastnames.trim())) {
            formError = "Los nombres y apellidos solo deben contener letras, sin números ni símbolos especiales.";
            return false;
        }
        const docCheck = validateDocumentNumber(d.docType, d.docNumber);
        if (!docCheck.valid) {
            docNumberTouched = true;
            formError = docCheck.error || "Número de documento no válido para el tipo seleccionado.";
            return false;
        }
        const cleanPhone = d.phone.replace(/\D/g, "");
        if (!cleanPhone || cleanPhone.length < 7 || cleanPhone.length > 12) {
            formError =
                "Por favor ingresa un número de teléfono o celular válido (solo números).";
            return false;
        }
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!d.email.trim() || !emailRegex.test(d.email.trim())) {
            formError = "Por favor ingresa un correo electrónico válido (ej: usuario@dominio.com).";
            return false;
        }
        formError = null;
        return true;
    }

    async function nextStep() {
        formError = null;
        if (booking.modalStep === 2) {
            if (!validateStep2()) return;
        }
        if (booking.modalStep === 3) {
            if (!booking.signatureDataUrl) {
                formError =
                    "Por favor realiza tu trazo de firma en el recuadro antes de continuar.";
                return;
            }
            if (!termsAccepted) {
                formError =
                    "Debes aceptar los Términos y Condiciones del servicio.";
                return;
            }
            if (!privacyAccepted) {
                formError =
                    "Debes aceptar la Política de Privacidad y Tratamiento de Datos.";
                return;
            }
            // Crea la reserva en PostgreSQL al avanzar de la firma
            const ok = await booking.createReservation(termsAccepted);
            if (!ok) {
                formError =
                    booking.errorMessage ||
                    "No se pudo crear la reserva. Intenta de nuevo.";
                return;
            }
        }
        if (booking.modalStep === 4) {
            // Paso de pago: redirige al checkout seguro de la pasarela
            const ok = await booking.redirectToPayment();
            if (!ok && !booking.pendingTransaction) {
                // Si hay una transacción pendiente, se muestra el panel informativo
                // dedicado (con referencia y contacto) en lugar del error genérico.
                formError =
                    booking.errorMessage || "No se pudo iniciar el pago.";
            }
            return; // no avanza — la redirección reemplaza el paso 5
        }
        if (booking.modalStep < 4) {
            booking.modalStep++;
        }
    }

    function prevStep() {
        formError = null;
        if (booking.modalStep > 1) {
            booking.modalStep--;
        }
    }

</script>

{#if booking.isModalOpen && vehicle}
    <div
        class="no-print fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-fade-in"
        role="dialog"
        aria-modal="true"
    >
        <div
            class="relative w-full max-w-2xl bg-slate-900 border border-slate-700/80 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        >
            <!-- Modal Header -->
            <div
                class="relative bg-linear-to-r from-slate-900 via-blue-950 to-slate-900 px-6 py-4 border-b border-slate-800 flex items-center justify-between"
            >
                <div class="flex items-center gap-3">
                    <div class="w-10 h-12 flex items-center justify-center">
                        <img
                            src="/images/logo-dinamo.png"
                            alt="Dinamo Logo"
                            class="h-10 object-contain drop-shadow"
                        />
                    </div>
                    <div>
                        <span
                            class="text-[10px] font-bold uppercase tracking-wider text-orange-400"
                        >
                            {booking.reservationId
                                ? `Solicitud de Reserva #${booking.reservationId}`
                                : 'Solicitud de Reserva'}
                        </span>
                        <h3
                            class="font-heading font-black text-lg text-white leading-tight"
                        >
                            {vehicle.name}
                        </h3>
                    </div>
                </div>

                <button
                    type="button"
                    onclick={() => booking.closeModal()}
                    class="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center transition cursor-pointer"
                    aria-label="Cerrar modal"
                >
                    <i class="fa-solid fa-xmark text-sm"></i>
                </button>
            </div>

            <!-- Indicador de pasos: etiqueta compacta en móvil, círculos con etiquetas desde sm -->
            <div
                class="sm:hidden bg-slate-950 px-4 py-2.5 border-b border-slate-800/80 flex items-center gap-2"
            >
                <span class="text-xs text-slate-400 whitespace-nowrap"
                    >Paso {booking.modalStep} de {STEPS.length}</span
                >
                <span class="text-xs text-slate-600">·</span>
                <span class="text-xs font-semibold text-white truncate"
                    >{STEPS[booking.modalStep - 1]}</span
                >
                <div
                    class="ml-auto w-16 h-1 rounded-full bg-slate-800 overflow-hidden shrink-0"
                >
                    <div
                        class="h-full bg-orange-500 transition-all"
                        style="width: {(booking.modalStep / STEPS.length) * 100}%"
                    ></div>
                </div>
            </div>

            <div
                class="hidden sm:flex bg-slate-950 px-6 py-2.5 border-b border-slate-800/80 items-center justify-between text-xs font-semibold overflow-x-auto"
            >
                <div class="flex items-center gap-2 shrink-0">
                    <span
                        class="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black {booking.modalStep >=
                        1
                            ? 'bg-orange-500 text-white'
                            : 'bg-slate-800 text-slate-500'}">1</span
                    >
                    <span
                        class={booking.modalStep === 1
                            ? 'text-white'
                            : 'text-slate-500'}>{STEPS[0]}</span
                    >
                </div>
                <i class="fa-solid fa-chevron-right text-[10px] text-slate-700"
                ></i>
                <div class="flex items-center gap-2 shrink-0">
                    <span
                        class="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black {booking.modalStep >=
                        2
                            ? 'bg-orange-500 text-white'
                            : 'bg-slate-800 text-slate-500'}">2</span
                    >
                    <span
                        class={booking.modalStep === 2
                            ? 'text-white'
                            : 'text-slate-500'}>{STEPS[1]}</span
                    >
                </div>
                <i class="fa-solid fa-chevron-right text-[10px] text-slate-700"
                ></i>
                <div class="flex items-center gap-2 shrink-0">
                    <span
                        class="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black {booking.modalStep >=
                        3
                            ? 'bg-orange-500 text-white'
                            : 'bg-slate-800 text-slate-500'}">3</span
                    >
                    <span
                        class={booking.modalStep === 3
                            ? 'text-white'
                            : 'text-slate-500'}>{STEPS[2]}</span
                    >
                </div>
                <i class="fa-solid fa-chevron-right text-[10px] text-slate-700"
                ></i>
                <div class="flex items-center gap-2 shrink-0">
                    <span
                        class="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black {booking.modalStep >=
                        4
                            ? 'bg-orange-500 text-white'
                            : 'bg-slate-800 text-slate-500'}">4</span
                    >
                    <span
                        class={booking.modalStep === 4
                            ? 'text-white'
                            : 'text-slate-500'}>{STEPS[3]}</span
                    >
                </div>
            </div>

            <!-- Modal Body (Scrollable) -->
            <div class="p-6 overflow-y-auto flex-1 space-y-6">
                {#if isConflict}
                    <!-- Bloque de resolución de conflicto de fechas o vehículo -->
                    <div
                        class="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-3 animate-fade-in"
                    >
                        <div class="flex items-start gap-2.5">
                            <i class="fa-solid fa-calendar-xmark text-amber-400 text-base mt-0.5"></i>
                            <div>
                                <h4 class="font-bold text-amber-300 text-sm">Vehículo no disponible para estas fechas</h4>
                                <p class="text-slate-300 mt-1 leading-relaxed">
                                    {booking.availabilityMessage || formError || "El vehículo seleccionado ya tiene una reserva confirmada en este rango de fechas."}
                                </p>
                            </div>
                        </div>

                        <div class="pt-2 border-t border-amber-500/20 flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onclick={toggleDateEditor}
                                class="px-3.5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold transition flex items-center gap-1.5 cursor-pointer shadow-md"
                            >
                                <i class="fa-solid fa-clock-rotate-left text-xs"></i>
                                <span>{showDateEditor ? 'Ocultar selector' : 'Cambiar fechas u horas'}</span>
                            </button>

                            <button
                                type="button"
                                onclick={goToFleetToChangeVehicle}
                                class="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/30 font-bold transition flex items-center gap-1.5 cursor-pointer"
                            >
                                <i class="fa-solid fa-car text-xs"></i>
                                <span>Elegir otro vehículo disponible</span>
                            </button>
                        </div>
                    </div>
                {/if}

                {#if formError && !isConflict}
                    <div
                        class="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-center gap-2"
                    >
                        <i class="fa-solid fa-circle-exclamation text-red-400"
                        ></i>
                        <span>{formError}</span>
                    </div>
                {/if}

                {#if booking.pendingTransaction}
                    <!-- Control de doble pago (Guía Suscripción §6.3.3) -->
                    <div
                        class="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-3 animate-fade-in"
                    >
                        <div class="flex items-start gap-2.5">
                            <i class="fa-solid fa-clock text-amber-400 text-base mt-0.5"></i>
                            <div>
                                <h4 class="font-bold text-amber-300 text-sm">
                                    Tienes una transacción pendiente
                                </h4>
                                <p class="text-slate-300 mt-1 leading-relaxed">
                                    Registramos un pago en proceso para la referencia
                                    <span class="font-mono font-bold text-white"
                                        >{booking.pendingTransaction.reference}</span
                                    >, por
                                    <span class="font-semibold text-white"
                                        >{formatCurrency(
                                            booking.pendingTransaction.amount,
                                            "COP",
                                        )}</span
                                    >, iniciado el
                                    <span class="font-semibold text-white"
                                        >{formatDateTimePretty(
                                            booking.pendingTransaction.date,
                                        )}</span
                                    >. Para evitar un doble cobro no generamos una nueva
                                    sesión de pago. Si ya pagaste, espera unos minutos a que
                                    la pasarela confirme la transacción; si tienes dudas,
                                    contáctanos con esta referencia.
                                </p>
                            </div>
                        </div>
                        <div
                            class="pt-2 border-t border-amber-500/20 flex flex-wrap items-center gap-2"
                        >
                            <a
                                href={telLink(CONTACT_PHONES[0])}
                                rel="external"
                                class="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold transition flex items-center gap-1.5"
                            >
                                <i class="fa-solid fa-phone text-xs text-orange-400"></i>
                                <span>{CONTACT_PHONES[0]}</span>
                            </a>
                            <a
                                href={whatsappLink(
                                    `Hola%20Dinamo%20Rent%20a%20Car%2C%20tengo%20una%20transacci%C3%B3n%20pendiente%20con%20la%20referencia%20${booking.pendingTransaction.reference}`,
                                )}
                                target="_blank"
                                rel="noopener noreferrer external"
                                class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition flex items-center gap-1.5"
                            >
                                <i class="fa-brands fa-whatsapp text-sm"></i>
                                <span>Escribir por WhatsApp</span>
                            </a>
                        </div>
                    </div>
                {/if}

                {#if booking.submitting}
                    <div
                        class="p-4 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 text-xs flex items-center gap-3"
                    >
                        <i
                            class="fa-solid fa-circle-notch fa-spin text-cyan-400"
                        ></i>
                        <span>Procesando, por favor espera...</span>
                    </div>
                {/if}

                <!-- ================= STEP 1: EXTRAS & COBERTURAS ================= -->
                {#if booking.modalStep === 1}
                    <div class="space-y-6">
                        <!-- Selector / Resumen de Fechas -->
                        <div
                            class="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-3 text-xs"
                        >
                            <div class="flex flex-wrap items-center justify-between gap-3">
                                <div class="flex items-center gap-2">
                                    <i
                                        class="fa-solid fa-calendar-days text-orange-400"
                                    ></i>
                                    <span class="text-slate-300">
                                        {formatDatePretty(booking.pickupDate)} ({booking.pickupTime}) ➔ {formatDatePretty(
                                            booking.returnDate,
                                        )} ({booking.returnTime})
                                    </span>
                                </div>
                                <div class="flex items-center gap-2">
                                    <span
                                        class="px-2.5 py-1 rounded-lg bg-orange-500/10 text-orange-400 font-bold"
                                    >
                                        {booking.rentalDays} día{booking.rentalDays > 1
                                            ? "s"
                                            : ""}
                                    </span>
                                    <button
                                        type="button"
                                        onclick={toggleDateEditor}
                                        class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition font-semibold cursor-pointer border border-slate-700"
                                    >
                                        <i class="fa-solid fa-pen-to-square mr-1 text-orange-400"></i>
                                        {showDateEditor ? 'Cerrar' : 'Modificar fechas'}
                                    </button>
                                </div>
                            </div>

                            {#if showDateEditor}
                                <div class="pt-3 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 gap-3 animate-fade-in">
                                    <div class="space-y-1">
                                        <label for="modal-p-date" class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Entrega</label>
                                        <input
                                            id="modal-p-date"
                                            type="date"
                                            bind:value={booking.pickupDate}
                                            class="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:ring-1 focus:ring-orange-500 outline-none"
                                        />
                                    </div>
                                    <div class="space-y-1">
                                        <label for="modal-r-date" class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Devolución</label>
                                        <input
                                            id="modal-r-date"
                                            type="date"
                                            bind:value={booking.returnDate}
                                            min={booking.pickupDate}
                                            class="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:ring-1 focus:ring-cyan-500 outline-none"
                                        />
                                    </div>
                                    <div class="sm:col-span-2 flex justify-end gap-2 pt-1">
                                        <button
                                            type="button"
                                            onclick={handleDateChangeApply}
                                            disabled={booking.checkingAvailability}
                                            class="px-4 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-xs transition cursor-pointer flex items-center gap-1.5"
                                        >
                                            {#if booking.checkingAvailability}
                                                <i class="fa-solid fa-circle-notch fa-spin text-xs"></i>
                                                <span>Verificando...</span>
                                            {:else}
                                                <i class="fa-solid fa-check text-xs"></i>
                                                <span>Aplicar y verificar disponibilidad</span>
                                            {/if}
                                        </button>
                                    </div>
                                </div>
                            {/if}
                        </div>

                        <div class="space-y-3">
                            <h4
                                class="text-xs font-bold uppercase tracking-wider text-slate-300"
                            >
                                Selecciona tu Nivel de Cobertura
                            </h4>

                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <button
                                    type="button"
                                    class="p-4 rounded-2xl border text-left transition flex flex-col justify-between cursor-pointer {booking.insuranceCoverage ===
                                    'total'
                                        ? 'bg-cyan-950/40 border-cyan-500 shadow-lg shadow-cyan-500/10'
                                        : 'bg-slate-950 border-slate-800 hover:border-slate-700'}"
                                    onclick={() =>
                                        (booking.insuranceCoverage = "total")}
                                >
                                    <div>
                                        <span
                                            class="text-[10px] font-bold uppercase tracking-wider text-cyan-400"
                                            >Recomendado</span
                                        >
                                        <h5
                                            class="font-heading font-black text-base text-white mt-1"
                                        >
                                            Cobertura Total
                                        </h5>
                                        <p
                                            class="text-[11px] text-slate-400 mt-1"
                                        >
                                            Cero Deducible · Reducción del 30%
                                            en la garantía
                                        </p>
                                    </div>
                                    <p
                                        class="text-sm font-black text-cyan-400 mt-3"
                                    >
                                        {formatCurrency(
                                            35000,
                                            booking.currency,
                                            booking.usdRate,
                                        )}<span
                                            class="text-[11px] font-medium text-slate-400"
                                            >/día</span
                                        >
                                    </p>
                                </button>

                                <button
                                    type="button"
                                    class="p-4 rounded-2xl border text-left transition flex flex-col justify-between cursor-pointer {booking.insuranceCoverage ===
                                    'basic'
                                        ? 'bg-cyan-950/40 border-cyan-500 shadow-lg shadow-cyan-500/10'
                                        : 'bg-slate-950 border-slate-800 hover:border-slate-700'}"
                                    onclick={() =>
                                        (booking.insuranceCoverage = "basic")}
                                >
                                    <div>
                                        <span
                                            class="text-[10px] font-bold uppercase tracking-wider text-slate-500"
                                            >Estándar</span
                                        >
                                        <h5
                                            class="font-heading font-black text-base text-white mt-1"
                                        >
                                            Seguro Básico Legal
                                        </h5>
                                        <p
                                            class="text-[11px] text-slate-400 mt-1"
                                        >
                                            Deducible del 20% · Garantía
                                            completa requerida
                                        </p>
                                    </div>
                                    <p
                                        class="text-sm font-black text-emerald-400 mt-3"
                                    >
                                        Incluido
                                    </p>
                                </button>
                            </div>
                        </div>

                        <div class="space-y-3">
                            <h4
                                class="text-xs font-bold uppercase tracking-wider text-slate-300"
                            >
                                Adicionales Opcionales
                            </h4>
                            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <button
                                    type="button"
                                    class="p-3 rounded-xl border text-left transition cursor-pointer {booking.extraBabySeat
                                        ? 'bg-orange-500/10 border-orange-500/50'
                                        : 'bg-slate-950 border-slate-800 hover:border-slate-700'}"
                                    onclick={() =>
                                        (booking.extraBabySeat =
                                            !booking.extraBabySeat)}
                                >
                                    <i
                                        class="fa-solid fa-baby text-orange-400 text-lg"
                                    ></i>
                                    <p
                                        class="font-bold text-sm text-white mt-2"
                                    >
                                        Silla de Bebé
                                    </p>
                                    <p class="text-[11px] text-slate-400">
                                        {formatCurrency(
                                            20000,
                                            booking.currency,
                                            booking.usdRate,
                                        )}/día
                                    </p>
                                </button>
                                <button
                                    type="button"
                                    class="p-3 rounded-xl border text-left transition cursor-pointer {booking.extraSecondDriver
                                        ? 'bg-orange-500/10 border-orange-500/50'
                                        : 'bg-slate-950 border-slate-800 hover:border-slate-700'}"
                                    onclick={() =>
                                        (booking.extraSecondDriver =
                                            !booking.extraSecondDriver)}
                                >
                                    <i
                                        class="fa-solid fa-users text-orange-400 text-lg"
                                    ></i>
                                    <p
                                        class="font-bold text-sm text-white mt-2"
                                    >
                                        2do Conductor
                                    </p>
                                    <p class="text-[11px] text-slate-400">
                                        {formatCurrency(
                                            15000,
                                            booking.currency,
                                            booking.usdRate,
                                        )}/día
                                    </p>
                                </button>
                                <button
                                    type="button"
                                    class="p-3 rounded-xl border text-left transition cursor-pointer {booking.extraFullTank
                                        ? 'bg-orange-500/10 border-orange-500/50'
                                        : 'bg-slate-950 border-slate-800 hover:border-slate-700'}"
                                    onclick={() =>
                                        (booking.extraFullTank =
                                            !booking.extraFullTank)}
                                >
                                    <i
                                        class="fa-solid fa-gas-pump text-orange-400 text-lg"
                                    ></i>
                                    <p
                                        class="font-bold text-sm text-white mt-2"
                                    >
                                        Tanque Lleno
                                    </p>
                                    <p class="text-[11px] text-slate-400">
                                        {formatCurrency(
                                            140000,
                                            booking.currency,
                                            booking.usdRate,
                                        )} pago único
                                    </p>
                                </button>
                            </div>
                        </div>
                    </div>
                {/if}

                <!-- ================= STEP 2: CONDUCTOR ================= -->
                {#if booking.modalStep === 2}
                    <div class="space-y-4">
                        <div>
                            <h4
                                class="font-heading font-black text-lg text-white"
                            >
                                Registro del Conductor Titular
                            </h4>
                            <p class="text-xs text-slate-400">
                                Estos datos se validarán en el mostrador al
                                entregar el vehículo.
                            </p>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div class="space-y-1.5">
                                <label
                                    for="d-names"
                                    class="text-xs font-bold text-slate-300"
                                    >Nombres *</label
                                >
                                <input
                                    id="d-names"
                                    type="text"
                                    bind:value={booking.driver.names}
                                    class="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30 outline-none"
                                    placeholder="Ej: Juan Carlos"
                                />
                            </div>
                            <div class="space-y-1.5">
                                <label
                                    for="d-lastnames"
                                    class="text-xs font-bold text-slate-300"
                                    >Apellidos *</label
                                >
                                <input
                                    id="d-lastnames"
                                    type="text"
                                    bind:value={booking.driver.lastnames}
                                    class="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30 outline-none"
                                    placeholder="Ej: Pérez López"
                                />
                            </div>
                            <div class="space-y-1.5">
                                <label
                                    for="d-doc-type"
                                    class="text-xs font-bold text-slate-300"
                                    >Tipo de Documento *</label
                                >
                                <select
                                    id="d-doc-type"
                                    bind:value={booking.driver.docType}
                                    onchange={handleDocTypeChange}
                                    class="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30 outline-none"
                                >
                                    {#each Object.values(PLACETOPAY_DOCUMENT_TYPES) as doc (doc.code)}
                                        <option value={doc.code}
                                            >{doc.name}</option
                                        >
                                    {/each}
                                </select>
                            </div>
                            <div class="space-y-1.5">
                                <label
                                    for="d-doc-number"
                                    class="text-xs font-bold text-slate-300"
                                    >Número de Documento *</label
                                >
                                <input
                                    id="d-doc-number"
                                    type={currentDocConfig.inputMode === 'numeric'
                                        ? 'tel'
                                        : 'text'}
                                    inputmode={currentDocConfig.inputMode}
                                    maxlength={currentDocConfig.maxLength}
                                    autocomplete="off"
                                    spellcheck="false"
                                    value={booking.driver.docNumber}
                                    oninput={handleDocNumberInput}
                                    onblur={() => (docNumberTouched = true)}
                                    aria-invalid={docNumberError ? 'true' : undefined}
                                    aria-describedby={docNumberError
                                        ? 'd-doc-number-error'
                                        : 'd-doc-number-hint'}
                                    class="w-full px-3 py-2.5 rounded-xl bg-slate-950 border text-white text-sm focus:ring-2 outline-none font-mono {docNumberError
                                        ? 'border-red-500/70 focus:border-red-500 focus:ring-red-500/30'
                                        : 'border-slate-700 focus:border-orange-500 focus:ring-orange-500/30'}"
                                    placeholder={currentDocConfig.placeholder}
                                />
                                {#if docNumberError}
                                    <p
                                        id="d-doc-number-error"
                                        class="text-[10px] text-red-300 flex items-start gap-1.5"
                                    >
                                        <i class="fa-solid fa-circle-exclamation mt-0.5"></i>
                                        <span>{docNumberError}</span>
                                    </p>
                                {:else}
                                    <p
                                        id="d-doc-number-hint"
                                        class="text-[10px] text-slate-400"
                                    >
                                        {currentDocConfig.hint}
                                    </p>
                                {/if}
                            </div>
                            <div class="space-y-1.5">
                                <label
                                    for="d-phone"
                                    class="text-xs font-bold text-slate-300"
                                    >WhatsApp / Celular *</label
                                >
                                <input
                                    id="d-phone"
                                    type="tel"
                                    bind:value={booking.driver.phone}
                                    class="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30 outline-none"
                                    placeholder="+57 300 000 0000"
                                />
                            </div>
                            <div class="space-y-1.5">
                                <label
                                    for="d-email"
                                    class="text-xs font-bold text-slate-300"
                                    >Correo Electrónico *</label
                                >
                                <input
                                    id="d-email"
                                    type="email"
                                    bind:value={booking.driver.email}
                                    class="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30 outline-none"
                                    placeholder="tucorreo@email.com"
                                />
                            </div>
                            <div class="space-y-1.5">
                                <label
                                    for="d-license"
                                    class="text-xs font-bold text-slate-300"
                                    >Licencia de Conducción</label
                                >
                                <input
                                    id="d-license"
                                    type="text"
                                    bind:value={booking.driver.license}
                                    class="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30 outline-none"
                                    placeholder="Número de licencia"
                                />
                            </div>
                            <div class="space-y-1.5">
                                <label
                                    for="d-license-exp"
                                    class="text-xs font-bold text-slate-300"
                                    >Vencimiento Licencia</label
                                >
                                <input
                                    id="d-license-exp"
                                    type="date"
                                    bind:value={booking.driver.licenseExp}
                                    class="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30 outline-none"
                                />
                            </div>
                            <div class="sm:col-span-2 p-3 rounded-xl bg-slate-950/60 border border-slate-800 text-[11px] text-slate-400 flex items-start gap-2">
                                <i class="fa-solid fa-building text-orange-400 mt-0.5"></i>
                                <span>
                                    La entrega y la devolución se realizan únicamente en
                                    nuestra oficina principal ({OFFICE_ADDRESS}). Si
                                    necesitas devolver el vehículo en otra ciudad,
                                    coordínalo previamente en la oficina.
                                </span>
                            </div>

                            <!-- Digitalización de Documentos (Cédula y Licencia) -->
                            <div class="sm:col-span-2 pt-3 border-t border-slate-800 space-y-3">
                                <div>
                                    <h5 class="text-xs font-bold text-white flex items-center gap-1.5">
                                        <i class="fa-solid fa-camera text-orange-400"></i>
                                        Digitalización de Documentos (Opcional para agilizar entrega)
                                    </h5>
                                    <p class="text-[11px] text-slate-400">
                                        Sube o toma una foto clara de tu documento y licencia para que el contrato esté listo al llegar al mostrador.
                                    </p>
                                </div>

                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <!-- Foto Documento -->
                                    <div class="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2">
                                        <span class="text-[11px] font-semibold text-slate-300 block">
                                            Documento (Cédula / Pasaporte)
                                        </span>
                                        {#if booking.docPhotoUrl}
                                            <div class="relative rounded-lg overflow-hidden border border-emerald-500/30 bg-emerald-500/5 p-2 flex items-center justify-between">
                                                <div class="flex items-center gap-2">
                                                    <img src={booking.docPhotoUrl} alt="Documento cargado" class="w-10 h-7 object-cover rounded border border-slate-700" />
                                                    <span class="text-[11px] text-emerald-300 font-medium">Foto cargada</span>
                                                </div>
                                                <button
                                                    type="button"
                                                    aria-label="Eliminar foto del documento"
                                                    title="Eliminar foto del documento"
                                                    onclick={() => (booking.docPhotoUrl = null)}
                                                    class="text-xs text-red-400 hover:text-red-300 px-1.5 py-0.5 rounded hover:bg-red-500/10 cursor-pointer"
                                                >
                                                    <i class="fa-solid fa-trash-can"></i>
                                                </button>
                                            </div>
                                        {:else}
                                            <label class="flex flex-col items-center justify-center p-3 rounded-lg border border-dashed border-slate-700 hover:border-orange-500/50 hover:bg-orange-500/5 transition cursor-pointer text-center">
                                                <i class="fa-solid fa-id-card text-slate-400 mb-1"></i>
                                                <span class="text-[10px] text-slate-300 font-medium">
                                                    {processingDocPhoto ? "Procesando..." : "Tomar foto o subir archivo"}
                                                </span>
                                                <input
                                                    type="file"
                                                    accept="image/*"
                                                    capture="environment"
                                                    class="hidden"
                                                    disabled={processingDocPhoto}
                                                    onchange={handleDocPhotoUpload}
                                                />
                                            </label>
                                        {/if}
                                    </div>

                                    <!-- Foto Licencia -->
                                    <div class="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2">
                                        <span class="text-[11px] font-semibold text-slate-300 block">
                                            Licencia de Conducción
                                        </span>
                                        {#if booking.licensePhotoUrl}
                                            <div class="relative rounded-lg overflow-hidden border border-emerald-500/30 bg-emerald-500/5 p-2 flex items-center justify-between">
                                                <div class="flex items-center gap-2">
                                                    <img src={booking.licensePhotoUrl} alt="Licencia cargada" class="w-10 h-7 object-cover rounded border border-slate-700" />
                                                    <span class="text-[11px] text-emerald-300 font-medium">Foto cargada</span>
                                                </div>
                                                <button
                                                    type="button"
                                                    aria-label="Eliminar foto de la licencia"
                                                    title="Eliminar foto de la licencia"
                                                    onclick={() => (booking.licensePhotoUrl = null)}
                                                    class="text-xs text-red-400 hover:text-red-300 px-1.5 py-0.5 rounded hover:bg-red-500/10 cursor-pointer"
                                                >
                                                    <i class="fa-solid fa-trash-can"></i>
                                                </button>
                                            </div>
                                        {:else}
                                            <label class="flex flex-col items-center justify-center p-3 rounded-lg border border-dashed border-slate-700 hover:border-orange-500/50 hover:bg-orange-500/5 transition cursor-pointer text-center">
                                                <i class="fa-solid fa-address-card text-slate-400 mb-1"></i>
                                                <span class="text-[10px] text-slate-300 font-medium">
                                                    {processingLicensePhoto ? "Procesando..." : "Tomar foto o subir archivo"}
                                                </span>
                                                <input
                                                    type="file"
                                                    accept="image/*"
                                                    capture="environment"
                                                    class="hidden"
                                                    disabled={processingLicensePhoto}
                                                    onchange={handleLicensePhotoUpload}
                                                />
                                            </label>
                                        {/if}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                {/if}

                <!-- ================= STEP 3: FIRMA DIGITAL ================= -->
                {#if booking.modalStep === 3}
                    <div class="space-y-5">
                        <div>
                            <h4
                                class="font-heading font-black text-lg text-white"
                            >
                                Firma Digital del Titular
                            </h4>
                            <p class="text-xs text-slate-400">
                                Conforme a la Ley 527 de 1999 (comercio
                                electrónico en Colombia), tu firma tiene validez
                                pre-contractual.
                            </p>
                        </div>

                        <SignatureCanvas />

                        <div
                            class="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3 text-xs text-slate-300"
                        >
                            <h5
                                class="font-bold text-white uppercase tracking-wider text-[11px] border-b border-slate-800 pb-2"
                            >
                                Resumen a confirmar
                            </h5>
                            <div class="flex justify-between">
                                <span>Vehículo:</span><span
                                    class="font-semibold text-white"
                                    >{vehicle.name}</span
                                >
                            </div>
                            <div class="flex justify-between">
                                <span>Entrega:</span><span
                                    class="font-semibold text-white"
                                    >{formatDatePretty(booking.pickupDate)}
                                    {booking.pickupTime}</span
                                >
                            </div>
                            <div class="flex justify-between">
                                <span>Devolución:</span><span
                                    class="font-semibold text-white"
                                    >{formatDatePretty(booking.returnDate)}
                                    {booking.returnTime}</span
                                >
                            </div>
                            <div class="flex justify-between">
                                <span>Duración:</span><span
                                    class="font-semibold text-white"
                                    >{booking.rentalDays} día(s)</span
                                >
                            </div>
                            <div class="flex justify-between">
                                <span>Cobertura:</span><span
                                    class="font-semibold text-white"
                                    >{booking.insuranceCoverage === "total"
                                        ? "Total Cero Deducible"
                                        : "Básica Legal"}</span
                                >
                            </div>
                            <div class="flex justify-between text-[11px] text-slate-400">
                                <span>Subtotal (sin IVA):</span>
                                <span class="font-semibold text-white">
                                    {formatCurrency(
                                        booking.subtotalAmount,
                                        booking.currency,
                                        booking.usdRate,
                                    )}
                                </span>
                            </div>
                            <div class="flex justify-between text-[11px] text-slate-400">
                                <span>IVA 19%:</span>
                                <span class="font-semibold text-white">
                                    {formatCurrency(
                                        booking.ivaAmount,
                                        booking.currency,
                                        booking.usdRate,
                                    )}
                                </span>
                            </div>
                            <div
                                class="flex justify-between pt-2 border-t border-slate-800 text-sm font-black"
                            >
                                <span class="text-white">Total Alquiler (IVA incl.):</span>
                                <span class="text-orange-400">
                                    {formatCurrency(
                                        booking.grandTotal,
                                        booking.currency,
                                        booking.usdRate,
                                    )}
                                </span>
                            </div>
                            <div
                                class="flex justify-between text-[11px] text-slate-400"
                            >
                                <span>Depósito / Garantía:</span>
                                <span class="font-semibold text-cyan-300">Según contrato de alquiler</span>
                            </div>
                        </div>

                        <!-- Dos Checkboxes independientes según Requerimiento de Certificación Evertec WC -->
                        <div class="space-y-2 pt-2 border-t border-slate-800">
                            <label class="flex items-start gap-2.5 cursor-pointer">
                                <input
                                    type="checkbox"
                                    bind:checked={termsAccepted}
                                    class="mt-0.5 w-4 h-4 rounded text-orange-500 focus:ring-orange-500 bg-slate-800 border-slate-700 cursor-pointer"
                                />
                                <span class="text-slate-300 text-[11px] leading-relaxed">
                                    Sí, acepto los <a href={resolve("/terminos")} target="_blank" rel="noopener noreferrer" class="text-orange-400 underline hover:text-orange-300 font-semibold">Términos y Condiciones</a> del servicio de alquiler y la política de garantía y deducibles estipulada en el contrato.
                                </span>
                            </label>

                            <label class="flex items-start gap-2.5 cursor-pointer">
                                <input
                                    type="checkbox"
                                    bind:checked={privacyAccepted}
                                    class="mt-0.5 w-4 h-4 rounded text-orange-500 focus:ring-orange-500 bg-slate-800 border-slate-700 cursor-pointer"
                                />
                                <span class="text-slate-300 text-[11px] leading-relaxed">
                                    Sí, acepto la <a href={resolve("/privacidad")} target="_blank" rel="noopener noreferrer" class="text-cyan-400 underline hover:text-cyan-300 font-semibold">Política de Privacidad</a> y autorizo el tratamiento de datos personales conforme a la Ley 1581 de 2012.
                                </span>
                            </label>
                        </div>
                    </div>
                {/if}

                <!-- ================= STEP 4: PAGO (REDIRECCIÓN A PASARELA) ================= -->
                {#if booking.modalStep === 4}
                    <div class="space-y-5">
                        <div>
                            <h4
                                class="font-heading font-black text-lg text-white"
                            >
                                Pago Seguro del Alquiler
                            </h4>
                            <p class="text-xs text-slate-400">
                                Serás redirigido a la pasarela segura de <strong>Evertec PlacetoPay</strong> para completar la transacción.
                            </p>
                        </div>

                        <!-- Resumen del pago -->
                        <div
                            class="p-5 rounded-2xl bg-linear-to-br from-slate-950 to-blue-950/30 border border-slate-800 space-y-3"
                        >
                            <div class="flex items-center gap-2">
                                <i class="fa-solid fa-receipt text-orange-400 text-xs"></i>
                                <span
                                    class="text-xs uppercase tracking-wider font-bold text-orange-400"
                                    >Lo que pagas hoy</span
                                >
                            </div>
                            {#if booking.reservationId}
                                <div class="flex items-center justify-between">
                                    <span
                                        class="text-xs text-slate-400 uppercase tracking-wider"
                                        >Código de Reserva</span
                                    >
                                    <span
                                        class="font-mono font-bold text-white text-sm"
                                        >{booking.reservationId}</span
                                    >
                                </div>
                            {/if}
                            <div class="flex items-center justify-between text-xs text-slate-400">
                                <span>Subtotal (sin IVA)</span>
                                <span class="font-semibold text-slate-200">
                                    {formatCurrency(
                                        booking.persistedReservation
                                            ?.subtotalAmount ??
                                            booking.subtotalAmount,
                                        booking.currency,
                                        booking.usdRate,
                                    )}
                                </span>
                            </div>
                            <div class="flex items-center justify-between text-xs text-slate-400">
                                <span>IVA 19%</span>
                                <span class="font-semibold text-slate-200">
                                    {formatCurrency(
                                        booking.persistedReservation
                                            ?.taxAmount ?? booking.ivaAmount,
                                        booking.currency,
                                        booking.usdRate,
                                    )}
                                </span>
                            </div>
                            <div
                                class="flex items-center justify-between pt-3 border-t border-slate-800"
                            >
                                <span class="text-sm text-slate-300"
                                    >Total a pagar hoy</span
                                >
                                <span
                                    class="shrink-0 font-heading font-black text-2xl sm:text-3xl text-orange-400"
                                >
                                    {formatCurrency(
                                        booking.persistedReservation
                                            ?.totalAmount ?? booking.grandTotal,
                                        booking.currency,
                                        booking.usdRate,
                                    )}
                                </span>
                            </div>
                            <div
                                class="flex items-center justify-between gap-2 text-[11px] text-slate-500"
                            >
                                <span class="leading-snug"
                                    >Incluye vehículo, seguro, adicionales e IVA 19%</span
                                >
                                <span class="shrink-0">{booking.rentalDays} día(s)</span>
                            </div>

                            <!-- Qué se cobra hoy y qué no: la duda aparece justo antes de pagar -->
                            <div class="pt-3 border-t border-slate-800 space-y-2.5">
                                <div class="flex items-start gap-2 text-[11px] leading-relaxed">
                                    <i
                                        class="fa-solid fa-shield-halved text-emerald-400 mt-0.5"
                                    ></i>
                                    <span class="text-slate-300">
                                        <strong class="text-white">Garantía hoy: $0.</strong>
                                        No se cobra ni se retiene cupo. Tu tarjeta queda
                                        tokenizada en Evertec PlacetoPay como respaldo del depósito
                                        y deducibles del contrato; cualquier cobro justificado se
                                        informa al titular.
                                    </span>
                                </div>
                                <div class="flex flex-wrap items-center gap-1.5">
                                    {#each ['Visa', 'Mastercard', 'American Express'] as franquicia (franquicia)}
                                        <span
                                            class="px-2 py-0.5 rounded-md bg-slate-800/80 border border-slate-700 text-[10px] font-bold text-slate-200"
                                        >
                                            {franquicia}
                                        </span>
                                    {/each}
                                    <span class="text-[10px] text-slate-500">crédito y débito</span>
                                </div>
                            </div>
                        </div>

                        <!-- Info de seguridad y Logotipo Oficial PlacetoPay Evertec -->
                        <div
                            class="p-4 rounded-xl bg-cyan-500/5 border border-cyan-500/20 space-y-3 text-xs text-slate-300"
                        >
                            <div class="flex items-center justify-between flex-wrap gap-2 pb-2 border-b border-cyan-500/20">
                                <span class="font-semibold text-white flex items-center gap-2">
                                    <i class="fa-solid fa-lock text-cyan-400"></i>
                                    Pasarela Certificada PCI-DSS
                                </span>
                                <a 
                                    href="https://www.placetopay.com/web/" 
                                    target="_blank" 
                                    rel="noopener noreferrer"
                                    title="Conocer más sobre PlacetoPay Evertec"
                                    class="flex items-center gap-1.5 opacity-90 hover:opacity-100 transition"
                                >
                                    <img 
                                        src="https://static.placetopay.com/placetopay-logo.svg" 
                                        alt="PlacetoPay Evertec" 
                                        class="h-5 object-contain bg-white/90 px-1.5 py-0.5 rounded"
                                    />
                                </a>
                            </div>

                            <div class="flex items-start gap-2">
                                <i class="fa-solid fa-shield-check text-cyan-400 mt-0.5"
                                ></i>
                                <span
                                    >Tus datos de tarjeta se ingresan directamente en PlacetoPay: no pasan por nuestros servidores ni se almacenan.</span
                                >
                            </div>
                        </div>

                        <!-- Aviso de redirección -->
                        <div
                            class="p-3 rounded-xl bg-amber-500/5 border border-amber-500/20 text-[11px] text-amber-300/80 flex items-start gap-2"
                        >
                            <i class="fa-solid fa-circle-info mt-0.5"></i>
                            <span
                                >Al hacer clic en "Pagar ahora" serás redirigido a la pasarela segura de PlacetoPay. Al finalizar el proceso, retornarás automáticamente con tu comprobante y estado de transacción.</span
                            >
                        </div>
                    </div>
                {/if}
            </div>

            <!-- Modal Footer -->
            {#if booking.modalStep <= 4}
                <div
                    class="sticky bottom-0 z-10 shrink-0 bg-slate-950 px-4 sm:px-6 py-4 border-t border-slate-800 flex items-center justify-between gap-2 sm:gap-3"
                >
                    {#if booking.modalStep > 1}
                        <button
                            type="button"
                            onclick={prevStep}
                            disabled={booking.submitting}
                            class="px-4 py-2 rounded-xl text-xs font-bold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                            <i class="fa-solid fa-chevron-left text-[10px]"></i>
                            <span>Anterior</span>
                        </button>
                    {:else}
                        <div></div>
                    {/if}

                    <div class="text-right">
                        <span class="text-[10px] text-slate-400 block"
                            ><span class="hidden sm:inline"
                                >{booking.modalStep === 4 && booking.persistedReservation
                                    ? "Total a Pagar (IVA incl.)"
                                    : "Total Estimado (IVA incl.)"}</span
                            ><span class="sm:hidden">Total</span></span
                        >
                        <span
                            class="font-heading font-black text-lg text-orange-400 whitespace-nowrap"
                        >
                            {formatCurrency(
                                booking.modalStep === 4 &&
                                booking.persistedReservation
                                    ? booking.persistedReservation.totalAmount
                                    : booking.grandTotal,
                                booking.currency,
                                booking.usdRate,
                            )}
                        </span>
                    </div>

                    <button
                        type="button"
                        onclick={nextStep}
                        disabled={booking.submitting || isConflict}
                        class="px-6 py-2.5 rounded-xl font-heading font-black text-xs uppercase tracking-wider text-white bg-linear-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 transition shadow-lg shadow-orange-500/20 active:scale-95 flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
                    >
                        {#if booking.submitting}
                            <i class="fa-solid fa-circle-notch fa-spin"></i>
                            <span>Procesando...</span>
                        {:else if isConflict}
                            <i class="fa-solid fa-ban text-[10px]"></i>
                            <span>Fechas Ocupadas</span>
                        {:else if booking.modalStep === 3}
                            <span>Crear Reserva</span>
                            <i class="fa-solid fa-arrow-right text-[10px]"></i>
                        {:else if booking.modalStep === 4}
                            <i class="fa-solid fa-lock text-[10px]"></i>
                            <span>Pagar ahora</span>
                        {:else}
                            <span>Continuar</span>
                            <i class="fa-solid fa-arrow-right text-[10px]"></i>
                        {/if}
                    </button>
                </div>
            {/if}
        </div>
    </div>
{/if}
