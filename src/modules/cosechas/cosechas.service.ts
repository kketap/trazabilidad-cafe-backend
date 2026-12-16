// src/modules/cosechas/cosechas.service.ts
import { prisma } from "../../config/prisma";
import * as XLSX from "xlsx";

export type CosechaTrabajadorInput = {
    trabajadorId: number;
    kilosAsignados?: number | null;
};

export type CosechaInput = {
    fecha: string;
    kilosCosechados: number;

    lotes?: string;
    loteIds?: number[];
    loteFisicoIds?: number[];

    totalHectareas: number;

    tipoCosecha?: string;
    observacion?: string | null;
    observaciones?: string | null;

    // Compatibilidad con versión antigua de un solo trabajador
    trabajadorId?: number;

    // Nueva versión: varios trabajadores
    trabajadores?: CosechaTrabajadorInput[];

    // Compatibilidad con payloads antiguos
    tipo_cosecha?: string;
    kilos_diarios?: number;
    kilos_quincena?: number;
    kilos_mensuales?: number;

    varietal?: string | string[] | null;
};

type ResumenFiltros = {
    desde?: Date;
    hasta?: Date;
};

const cosechaIncludeDefault = {
    CosechaTrabajador: {
        include: {
            Trabajador: true,
        },
    },
    cosechaLotes: {
        include: {
            lote: true,
        },
    },
    lotesFisicos: {
        include: {
            loteFisico: {
                include: {
                    fundo: true,
                },
            },
        },
    },
    procesos: true,
};

export function enriquecerCosechaConSaldo(c: any) {
    const kilosUsados = (c.cosechaLotes || []).reduce(
        (acc: number, cl: any) => acc + Number(cl.kilosUsados || 0),
        0
    );
    const saldoKilos = Math.max(
        0,
        Number((Number(c.kilosCosechados || 0) - kilosUsados).toFixed(2))
    );
    return {
        ...c,
        kilosUsados,
        saldoKilos,
        tieneSaldo: saldoKilos > 0,
    };
}

export function normalizeTipoCosecha(val?: string): string {
    if (!val) return "plena";

    const lower = val.toLowerCase().trim();

    if (lower === "manual") return "plena";
    if (lower === "rebusque") return "rebusca";
    if (lower === "selectiva") return "selectiva";
    if (lower === "rebusca") return "rebusca";
    if (lower === "plena") return "plena";

    return lower;
}

function normalizeVarietal(value?: string | string[] | null): string | null {
    if (Array.isArray(value)) {
        return value.filter(Boolean).join(", ");
    }

    return value ?? null;
}

function buildTrabajadoresInput(data: CosechaInput): CosechaTrabajadorInput[] {
    if (Array.isArray(data.trabajadores) && data.trabajadores.length > 0) {
        return data.trabajadores;
    }

    if (data.trabajadorId !== undefined && data.trabajadorId !== null) {
        return [
            {
                trabajadorId: Number(data.trabajadorId),
            },
        ];
    }

    return [];
}

function normalizeCosechaResponse<
    T extends Record<string, any>
>(
    cosecha: T | null,
) {
    if (!cosecha) {
        return null;
    }

    /*
     * ==========================================
     * TRABAJADORES
     * ==========================================
     */
    const relacionesTrabajadores =
        Array.isArray(
            cosecha.CosechaTrabajador,
        )
            ? cosecha.CosechaTrabajador
            : [];

    const cosechaTrabajadores =
        relacionesTrabajadores.map(
            (relacion: any) => ({
                id:
                    relacion.id,

                cosechaId:
                    relacion.cosechaId,

                trabajadorId:
                    relacion.trabajadorId,

                kilosAsignados:
                    relacion.kilosAsignados,

                createdAt:
                    relacion.createdAt,

                trabajador:
                    relacion.Trabajador ??
                    null,
            }),
        );

    /*
     * ==========================================
     * LOTES FÍSICOS / CUARTELES
     * ==========================================
     */
    const relacionesLotesFisicos =
        Array.isArray(
            cosecha.lotesFisicos,
        )
            ? cosecha.lotesFisicos
            : [];

    const cosechasLotesFisicos =
        relacionesLotesFisicos.map(
            (relacion: any) => ({
                id:
                    relacion.id,

                cosechaId:
                    relacion.cosechaId,

                loteFisicoId:
                    relacion.loteFisicoId,

                createdAt:
                    relacion.createdAt,

                loteFisico:
                    relacion.loteFisico ??
                    null,
            }),
        );

    /*
     * Quitamos nombres internos de Prisma
     * y devolvemos estructura pensada
     * para el frontend.
     */
    const {
        CosechaTrabajador:
        _cosechaTrabajador,

        lotesFisicos:
        _lotesFisicos,

        ...rest
    } = cosecha;

    return {
        ...rest,

        cosechaTrabajadores,

        cosechasLotesFisicos,

        cantidadCosechadores:
            cosechaTrabajadores.length,
    };
}

export async function listarCosechas() {
    const cosechas =
        await prisma.cosecha.findMany({
            include:
                cosechaIncludeDefault,

            orderBy: {
                fecha:
                    "desc",
            },
        });

    return cosechas.map(
        (cosecha) => {
            const normalizada =
                normalizeCosechaResponse(
                    cosecha,
                );

            return normalizada
                ? enriquecerCosechaConSaldo(
                    normalizada,
                )
                : null;
        },
    ).filter(Boolean);
}

export async function listarCosechasConSaldo() {
    const cosechas = await listarCosechas();
    const cosechasConSaldo = cosechas.filter((c) => c.saldoKilos > 0);
    const totalKilosSaldo = cosechasConSaldo.reduce((acc, c) => acc + c.saldoKilos, 0);

    return {
        totalCosechas: cosechasConSaldo.length,
        totalKilosSaldo: Number(totalKilosSaldo.toFixed(2)),
        tienePendientes: cosechasConSaldo.length > 0,
        cosechas: cosechasConSaldo,
    };
}

export async function obtenerCosechaPorId(
    id: number,
) {
    const cosecha =
        await prisma.cosecha.findUnique({
            where: {
                id,
            },

            include:
                cosechaIncludeDefault,
        });

    if (!cosecha) {
        return null;
    }

    const normalizada =
        normalizeCosechaResponse(
            cosecha,
        );

    return normalizada
        ? enriquecerCosechaConSaldo(
            normalizada,
        )
        : null;
}

export async function crearCosecha(data: CosechaInput) {
    const loteIds = data.loteIds ?? [];
    const loteFisicoIds = data.loteFisicoIds ?? [];
    const trabajadores = buildTrabajadoresInput(data);

    const lotesTexto =
        data.lotes ||
        (loteIds.length > 0
            ? `Lotes seleccionados: ${loteIds.join(", ")}`
            : "");

    const rawTipo = data.tipo_cosecha || data.tipoCosecha;
    const tipoCosechaFinal = normalizeTipoCosecha(rawTipo);
    const observacionFinal = data.observacion?.trim() || data.observaciones?.trim() || null;

    const creada = await prisma.cosecha.create({
        data: {
            fecha: new Date(data.fecha),
            kilosCosechados: Number(data.kilosCosechados),
            lotes: lotesTexto,
            totalHectareas: Number(data.totalHectareas),
            tipoCosecha: tipoCosechaFinal,
            varietal: normalizeVarietal(data.varietal),
            observacion: observacionFinal,

            cosechaLotes:
                loteIds.length > 0
                    ? {
                        create: loteIds.map((loteId) => ({
                            lote: {
                                connect: {
                                    id: Number(loteId),
                                },
                            },
                        })),
                    }
                    : undefined,

            lotesFisicos:
                loteFisicoIds.length > 0
                    ? {
                        create: loteFisicoIds.map((loteFisicoId) => ({
                            loteFisico: {
                                connect: {
                                    id: Number(loteFisicoId),
                                },
                            },
                        })),
                    }
                    : undefined,

            CosechaTrabajador:
                trabajadores.length > 0
                    ? {
                        create: trabajadores.map(
                            (item: CosechaTrabajadorInput) => ({
                                Trabajador: {
                                    connect: {
                                        id: Number(item.trabajadorId),
                                    },
                                },
                                kilosAsignados:
                                    item.kilosAsignados !== undefined &&
                                        item.kilosAsignados !== null
                                        ? Number(item.kilosAsignados)
                                        : null,
                            }),
                        ),
                    }
                    : undefined,
        },
        include: cosechaIncludeDefault,
    });

    const normalizada =
        normalizeCosechaResponse(
            creada,
        );

    return normalizada
        ? enriquecerCosechaConSaldo(
            normalizada,
        )
        : null;
}

export async function actualizarCosecha(
    id: number,
    data: Partial<CosechaInput>,
) {
    const loteIds =
        data.loteIds;

    const loteFisicoIds =
        data.loteFisicoIds;

    const trabajadores =
        data.trabajadores;

    const rawTipo =
        data.tipo_cosecha ||
        data.tipoCosecha;

    const tipoCosechaFinal =
        rawTipo !== undefined
            ? normalizeTipoCosecha(
                rawTipo,
            )
            : undefined;

    const observacionFinal =
        data.observacion !== undefined
            ? (
                data.observacion?.trim() ||
                null
            )
            : data.observaciones !==
                undefined
                ? (
                    data.observaciones?.trim() ||
                    null
                )
                : undefined;

    /*
     * ==========================================
     * TRANSACCIÓN
     *
     * Dentro dejamos únicamente las escrituras.
     * ==========================================
     */
    await prisma.$transaction(
        async (tx) => {
            /*
             * Actualización principal de cosecha
             */
            await tx.cosecha.update({
                where: {
                    id,
                },

                data: {
                    ...(data.fecha && {
                        fecha:
                            new Date(
                                data.fecha,
                            ),
                    }),

                    ...(data.kilosCosechados !==
                        undefined && {
                        kilosCosechados:
                            Number(
                                data.kilosCosechados,
                            ),
                    }),

                    ...(data.lotes !==
                        undefined && {
                        lotes:
                            data.lotes,
                    }),

                    ...(data.totalHectareas !==
                        undefined && {
                        totalHectareas:
                            Number(
                                data.totalHectareas,
                            ),
                    }),

                    ...(tipoCosechaFinal !==
                        undefined && {
                        tipoCosecha:
                            tipoCosechaFinal,
                    }),

                    ...(data.varietal !==
                        undefined && {
                        varietal:
                            normalizeVarietal(
                                data.varietal,
                            ),
                    }),

                    ...(observacionFinal !==
                        undefined && {
                        observacion:
                            observacionFinal,
                    }),
                },
            });

            /*
             * ==========================================
             * LOTES DE PROCESO
             * ==========================================
             */
            if (
                loteIds !== undefined
            ) {
                await tx.cosechaLote.deleteMany({
                    where: {
                        cosechaId:
                            id,
                    },
                });

                if (
                    loteIds.length > 0
                ) {
                    await tx.cosechaLote.createMany({
                        data:
                            loteIds.map(
                                (
                                    loteId,
                                ) => ({
                                    cosechaId:
                                        id,

                                    loteId:
                                        Number(
                                            loteId,
                                        ),
                                }),
                            ),

                        skipDuplicates:
                            true,
                    });
                }
            }

            /*
             * ==========================================
             * LOTES FÍSICOS / CUARTELES
             * ==========================================
             */
            if (
                loteFisicoIds !==
                undefined
            ) {
                await tx.cosechaLoteFisico.deleteMany({
                    where: {
                        cosechaId:
                            id,
                    },
                });

                if (
                    loteFisicoIds.length >
                    0
                ) {
                    await tx.cosechaLoteFisico.createMany({
                        data:
                            loteFisicoIds.map(
                                (
                                    loteFisicoId,
                                ) => ({
                                    cosechaId:
                                        id,

                                    loteFisicoId:
                                        Number(
                                            loteFisicoId,
                                        ),
                                }),
                            ),

                        skipDuplicates:
                            true,
                    });
                }
            }

            /*
             * ==========================================
             * TRABAJADORES
             * ==========================================
             */
            if (
                trabajadores !==
                undefined
            ) {
                await tx.cosechaTrabajador.deleteMany({
                    where: {
                        cosechaId:
                            id,
                    },
                });

                if (
                    trabajadores.length >
                    0
                ) {
                    await tx.cosechaTrabajador.createMany({
                        data:
                            trabajadores.map(
                                (
                                    item:
                                        CosechaTrabajadorInput,
                                ) => ({
                                    cosechaId:
                                        id,

                                    trabajadorId:
                                        Number(
                                            item.trabajadorId,
                                        ),

                                    kilosAsignados:
                                        item.kilosAsignados !==
                                            undefined &&
                                            item.kilosAsignados !==
                                            null
                                            ? Number(
                                                item.kilosAsignados,
                                            )
                                            : null,
                                }),
                            ),

                        skipDuplicates:
                            true,
                    });
                }
            }

            /*
             * Compatibilidad con payload antiguo
             * de un solo trabajador.
             */
            if (
                trabajadores ===
                undefined &&
                data.trabajadorId !==
                undefined &&
                data.trabajadorId !==
                null
            ) {
                await tx.cosechaTrabajador.deleteMany({
                    where: {
                        cosechaId:
                            id,
                    },
                });

                await tx.cosechaTrabajador.create({
                    data: {
                        cosechaId:
                            id,

                        trabajadorId:
                            Number(
                                data.trabajadorId,
                            ),
                    },
                });
            }
        },
        {
            timeout:
                10000,
        },
    );

    /*
     * ==========================================
     * CONSULTA FUERA DE LA TRANSACCIÓN
     * ==========================================
     *
     * Una vez confirmados los cambios consultamos
     * la cosecha completa con sus relaciones.
     */
    const actualizada =
        await prisma.cosecha.findUnique({
            where: {
                id,
            },

            include:
                cosechaIncludeDefault,
        });

    if (!actualizada) {
        return null;
    }

    const normalizada =
        normalizeCosechaResponse(
            actualizada,
        );

    return normalizada
        ? enriquecerCosechaConSaldo(
            normalizada,
        )
        : null;
}

export async function eliminarCosecha(id: number) {
    const cosecha = await prisma.cosecha.findUnique({
        where: {
            id,
        },
        select: {
            id: true,
            _count: {
                select: {
                    procesos: true,
                },
            },
        },
    });

    if (!cosecha) {
        throw new Error("Cosecha no encontrada");
    }

    if (cosecha._count.procesos > 0) {
        throw new Error(
            "No se puede eliminar la cosecha porque tiene procesos asociados",
        );
    }

    return prisma.cosecha.delete({
        where: {
            id,
        },
    });
}

export async function obtenerResumenCosechas(filtros: ResumenFiltros = {}) {
    const cosechas = await prisma.cosecha.findMany({
        where: {
            ...(filtros.desde || filtros.hasta
                ? {
                    fecha: {
                        ...(filtros.desde && { gte: filtros.desde }),
                        ...(filtros.hasta && { lt: filtros.hasta }),
                    },
                }
                : {}),
        },
        include: {
            CosechaTrabajador: {
                include: {
                    Trabajador: true,
                },
            },
            cosechaLotes: {
                include: {
                    lote: true,
                },
            },
        },
    });

    const kilosTotales = cosechas.reduce(
        (total, cosecha) => total + Number(cosecha.kilosCosechados ?? 0),
        0,
    );

    const totalHectareas = cosechas.reduce(
        (total, cosecha) => total + Number(cosecha.totalHectareas ?? 0),
        0,
    );

    const rendimiento =
        totalHectareas > 0 ? kilosTotales / totalHectareas : 0;

    const trabajadorKilos = new Map<
        number,
        {
            id: number;
            nombre: string;
            kilos: number;
        }
    >();

    for (const cosecha of cosechas) {
        const trabajadoresCosecha = cosecha.CosechaTrabajador ?? [];

        for (const item of trabajadoresCosecha) {
            if (!item.Trabajador) continue;

            const kilosTrabajador =
                item.kilosAsignados ??
                Number(cosecha.kilosCosechados ?? 0) /
                Math.max(trabajadoresCosecha.length, 1);

            const trabajadorId = item.Trabajador.id;

            const actual = trabajadorKilos.get(trabajadorId) ?? {
                id: trabajadorId,
                nombre: `${item.Trabajador.nombres}${item.Trabajador.apellidos
                    ? ` ${item.Trabajador.apellidos}`
                    : ""
                    }`,
                kilos: 0,
            };

            actual.kilos += kilosTrabajador;
            trabajadorKilos.set(trabajadorId, actual);
        }
    }

    let mejorTrabajador: {
        id: number;
        nombre: string;
        kilos: number;
    } | null = null;

    for (const trabajador of trabajadorKilos.values()) {
        if (
            !mejorTrabajador ||
            trabajador.kilos > mejorTrabajador.kilos
        ) {
            mejorTrabajador = trabajador;
        }
    }

    const loteKilos = new Map<
        number,
        {
            id: number;
            codigo: string;
            nombre?: string | null;
            kilos: number;
        }
    >();

    for (const cosecha of cosechas) {
        const lotesCosecha = cosecha.cosechaLotes ?? [];

        for (const item of lotesCosecha) {
            if (!item.lote) continue;

            const kilosLote =
                Number(cosecha.kilosCosechados ?? 0) /
                Math.max(lotesCosecha.length, 1);

            const loteId = item.lote.id;

            const actual = loteKilos.get(loteId) ?? {
                id: loteId,
                codigo: item.lote.codigo,
                nombre: item.lote.nombre,
                kilos: 0,
            };

            actual.kilos += kilosLote;
            loteKilos.set(loteId, actual);
        }
    }

    let mejorLote: {
        id: number;
        codigo: string;
        nombre?: string | null;
        kilos: number;
    } | null = null;

    for (const lote of loteKilos.values()) {
        if (!mejorLote || lote.kilos > mejorLote.kilos) {
            mejorLote = lote;
        }
    }

    return {
        totalCosechas: cosechas.length,
        kilosTotales,
        totalHectareas,
        rendimiento,
        mejorTrabajador,
        mejorLote,
    };
}

export async function obtenerReporteCosechas() {
    const cosechas = await prisma.cosecha.findMany({
        include: {
            CosechaTrabajador: { include: { Trabajador: true } },
            cosechaLotes: { include: { lote: true } },
            lotesFisicos: { include: { loteFisico: { include: { fundo: true } } } },
        },
        orderBy: [{ fecha: "asc" }, { id: "asc" }],
    });

    const detalle = (c: typeof cosechas[number]) => ({
        id: c.id,
        kilosCosechados: c.kilosCosechados,
        totalHectareas: c.totalHectareas,
        tipoCosecha: normalizeTipoCosecha(c.tipoCosecha),
        varietal: c.varietal,
        lotes: c.lotesFisicos.map(({ loteFisico: l }) => ({
            id: l.id, codigo: l.codigo, nombre: l.fundo.nombre || l.fundo.codigo, hectareas: l.hectareas,
        })),
        aportes: c.cosechaLotes.filter(a => a.kilosUsados > 0)
            .map(a => ({ codigo: a.lote.codigo, kilos: a.kilosUsados })),
        trabajadores: c.CosechaTrabajador.map(({ Trabajador: t, kilosAsignados }) => ({
            id: t.id, codigoInterno: t.codigoInterno, dni: t.dni,
            nombre: [t.nombres, t.apellidos].filter(Boolean).join(" "), kilosAsignados,
        })),
    });
    const detallesDia = new Map<string, ReturnType<typeof detalle>[]>();
    const porDiaMap = new Map<string, number>();
    const porMesMap = new Map<string, number>();
    const porQuincenaMap = new Map<string, number>();
    const porTipoCosechaMap = new Map<string, number>();

    const porTrabajadorMap = new Map<
        number,
        {
            trabajadorId: number;
            nombre: string;
            dni: string | null;
            kilos: number;
            cosechas: number;
        }
    >();

    const porLoteMap = new Map<
        number,
        {
            loteId: number;
            codigo: string;
            nombre: string | null;
            kilos: number;
            cosechas: number;
        }
    >();

    for (const cosecha of cosechas) {
        const kilos = Number(cosecha.kilosCosechados ?? 0);
        const fecha = new Date(cosecha.fecha);

        const fechaKey = fecha.toISOString().slice(0, 10);
        const mesKey = fechaKey.slice(0, 7);
        const quincenaKey = `${mesKey}-${fecha.getUTCDate() <= 15 ? "Q1" : "Q2"}`;
        const tipoCosechaKey = normalizeTipoCosecha(cosecha.tipoCosecha);
        const detalles = detallesDia.get(fechaKey) ?? [];
        detalles.push(detalle(cosecha));
        detallesDia.set(fechaKey, detalles);

        porDiaMap.set(fechaKey, (porDiaMap.get(fechaKey) ?? 0) + kilos);
        porMesMap.set(mesKey, (porMesMap.get(mesKey) ?? 0) + kilos);

        porQuincenaMap.set(
            quincenaKey,
            (porQuincenaMap.get(quincenaKey) ?? 0) + kilos,
        );

        porTipoCosechaMap.set(
            tipoCosechaKey,
            (porTipoCosechaMap.get(tipoCosechaKey) ?? 0) + kilos,
        );

        const trabajadoresCosecha = cosecha.CosechaTrabajador ?? [];

        for (const item of trabajadoresCosecha) {
            if (!item.Trabajador) continue;

            if (item.kilosAsignados == null) continue;
            const kilosTrabajador = item.kilosAsignados;

            const actual = porTrabajadorMap.get(item.trabajadorId) ?? {
                trabajadorId: item.trabajadorId,
                nombre: `${item.Trabajador.nombres}${item.Trabajador.apellidos
                    ? ` ${item.Trabajador.apellidos}`
                    : ""
                    }`,
                dni: item.Trabajador.dni,
                kilos: 0,
                cosechas: 0,
            };

            actual.kilos += kilosTrabajador;
            actual.cosechas += 1;

            porTrabajadorMap.set(item.trabajadorId, actual);
        }

        const lotesCosecha = cosecha.cosechaLotes ?? [];

        for (const item of lotesCosecha) {
            if (!item.lote) continue;

            const kilosLote = item.kilosUsados;
            if (kilosLote <= 0) continue;

            const actual = porLoteMap.get(item.loteId) ?? {
                loteId: item.loteId,
                codigo: item.lote.codigo,
                nombre: item.lote.nombre ?? null,
                kilos: 0,
                cosechas: 0,
            };

            actual.kilos += kilosLote;
            actual.cosechas += 1;

            porLoteMap.set(item.loteId, actual);
        }
    }

    return {
        porDia: Array.from(porDiaMap.entries()).map(([fecha, kilos]) => ({
            fecha,
            cantidadRegistros: detallesDia.get(fecha)?.length ?? 0,
            detalles: detallesDia.get(fecha) ?? [],
            kilos,
        })),

        porMes: Array.from(porMesMap.entries()).map(([mes, kilos]) => ({
            mes,
            kilos,
        })),

        porQuincena: Array.from(porQuincenaMap.entries()).map(
            ([quincena, kilos]) => ({
                quincena,
                kilos,
            }),
        ),

        porTipoCosecha: Array.from(porTipoCosechaMap.entries()).map(
            ([tipoCosecha, kilos]) => ({
                tipoCosecha,
                kilos,
            }),
        ),

        porTrabajador: Array.from(porTrabajadorMap.values()).sort(
            (a, b) => b.kilos - a.kilos,
        ),

        porLote: Array.from(porLoteMap.values()).sort(
            (a, b) => b.kilos - a.kilos,
        ),
    };
}

// ============================================================================
// CARGA MASIVA DE COSECHAS DESDE ARCHIVO EXCEL (.xlsx)
// ============================================================================

function parseFechaExcel(value: any, filaIndex: number): { fechaDate: Date; fechaKey: string } {
    if (value === null || value === undefined || String(value).trim() === "") {
        throw new Error(`Fila ${filaIndex}: El campo FECHA_COSECHA es obligatorio.`);
    }

    // 1. Si xlsx ya lo convirtió a objeto Date
    if (value instanceof Date && !isNaN(value.getTime())) {
        const yyyy = value.getUTCFullYear();
        const mm = String(value.getUTCMonth() + 1).padStart(2, "0");
        const dd = String(value.getUTCDate()).padStart(2, "0");
        const fechaKey = `${yyyy}-${mm}-${dd}`;
        return {
            fechaDate: new Date(`${fechaKey}T12:00:00.000Z`),
            fechaKey,
        };
    }

    // 2. Si viene como número serial de fecha de Excel (ej: 45427)
    if (typeof value === "number") {
        const jsDate = new Date(Math.round((value - 25569) * 86400 * 1000));
        if (!isNaN(jsDate.getTime())) {
            const yyyy = jsDate.getUTCFullYear();
            const mm = String(jsDate.getUTCMonth() + 1).padStart(2, "0");
            const dd = String(jsDate.getUTCDate()).padStart(2, "0");
            const fechaKey = `${yyyy}-${mm}-${dd}`;
            return {
                fechaDate: new Date(`${fechaKey}T12:00:00.000Z`),
                fechaKey,
            };
        }
    }

    // 3. Si viene como string
    if (typeof value === "string") {
        const trimmed = value.trim();

        // Formato ISO YYYY-MM-DD o YYYY/MM/DD
        const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
        if (isoMatch) {
            const yyyy = isoMatch[1];
            const mm = isoMatch[2].padStart(2, "0");
            const dd = isoMatch[3].padStart(2, "0");
            const fechaKey = `${yyyy}-${mm}-${dd}`;
            return {
                fechaDate: new Date(`${fechaKey}T12:00:00.000Z`),
                fechaKey,
            };
        }

        // Formato latinoamericano DD/MM/YYYY o DD-MM-YYYY
        const latamMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
        if (latamMatch) {
            const dd = latamMatch[1].padStart(2, "0");
            const mm = latamMatch[2].padStart(2, "0");
            const yyyy = latamMatch[3];
            const fechaKey = `${yyyy}-${mm}-${dd}`;
            return {
                fechaDate: new Date(`${fechaKey}T12:00:00.000Z`),
                fechaKey,
            };
        }

        const parsed = new Date(trimmed);
        if (!isNaN(parsed.getTime())) {
            const yyyy = parsed.getFullYear();
            const mm = String(parsed.getMonth() + 1).padStart(2, "0");
            const dd = String(parsed.getDate()).padStart(2, "0");
            const fechaKey = `${yyyy}-${mm}-${dd}`;
            return {
                fechaDate: new Date(`${fechaKey}T12:00:00.000Z`),
                fechaKey,
            };
        }
    }

    throw new Error(`Fila ${filaIndex}: Formato de fecha no válido en FECHA_COSECHA ("${value}").`);
}

function parseNumero(value: any, campo: string, filaIndex: number, defaultValue: number = 0): number {
    if (value === null || value === undefined || String(value).trim() === "") {
        return defaultValue;
    }
    if (typeof value === "number") {
        if (isNaN(value)) {
            throw new Error(`Fila ${filaIndex}: El campo ${campo} no es un número válido.`);
        }
        return value;
    }
    const cleanStr = String(value).trim().replace(",", ".");
    const parsed = parseFloat(cleanStr);
    if (isNaN(parsed)) {
        throw new Error(`Fila ${filaIndex}: El valor de ${campo} ("${value}") no es un número válido.`);
    }
    return parsed;
}

export interface FilaCosechaPreview {
    filaNumero: number;
    fecha: string;
    tipoCosecha: string;
    trabajadorDni: string;
    trabajadorCodigoInterno?: string;
    trabajadorNombre: string | null;
    trabajadorExiste: boolean;
    kilosRecolectados: number;
    codigosLotes: string[];
    lotesValidos: { codigo: string; nombre: string | null; existe: boolean }[];
    totalHectareas: number;
    varietal: string | null;
    esValida: boolean;
    errores: string[];
}

export interface PreviewCargaMasivaResponse {
    resumen: {
        totalFilas: number;
        filasValidas: number;
        filasConError: number;
        totalKilos: number;
        gruposEstimados: number;
        trabajadoresDetectados: number;
        lotesDetectados: number;
    };
    filas: FilaCosechaPreview[];
}

export interface FilaConfirmacionInput {
    filaNumero?: number;
    fecha: string;
    tipoCosecha?: string;
    trabajadorDni: string;
    trabajadorCodigoInterno?: string;
    kilosRecolectados: number;
    codigosLotes: string[] | string;
    totalHectareas?: number;
    varietal?: string | null;
}

function normalizarCodigoFisico(codigo: string) {
    const partes = /^(FSC|FSS|FDS)[\s-]*0*(\d+)$/i.exec(codigo);
    return partes ? partes[1].toUpperCase() + "-" + Number(partes[2]) : null;
}

async function referenciasCarga(dnis: Set<string>, internos: Set<string>, codigosLotes: Set<string>) {
    const [trabajadores, fisicos, legados] = await Promise.all([
        prisma.trabajador.findMany({
            where: { OR: [{ dni: { in: [...dnis] } }, { codigoInterno: { in: [...internos] } }] },
            select: { id: true, dni: true, codigoInterno: true, nombres: true, apellidos: true },
        }),
        prisma.loteFisico.findMany({
            where: { codigo: { in: [...new Set([...codigosLotes].map((codigo) => normalizarCodigoFisico(codigo) ?? codigo))] } },
            select: { id: true, codigo: true },
        }),
        prisma.lote.findMany({
            where: { codigo: { in: [...codigosLotes].filter((codigo) => !normalizarCodigoFisico(codigo)) } },
            select: { id: true, codigo: true, nombre: true },
        }),
    ]);
    const porDni = new Map(trabajadores.map((t) => [t.dni, t]));
    const porCodigo = new Map(trabajadores.map((t) => [t.codigoInterno, t]));
    const fisicosPorCodigo = new Map(fisicos.map((lote) => [lote.codigo, lote]));
    const legadosPorCodigo = new Map(legados.map((lote) => [lote.codigo, lote]));
    return {
        trabajador: (dni: string, codigo?: string) => codigo ? porCodigo.get(codigo) : porDni.get(dni),
        lote(codigo: string) {
            const normalizado = normalizarCodigoFisico(codigo);
            const fisico = fisicosPorCodigo.get(normalizado ?? codigo);
            if (fisico) return { ...fisico, nombre: null, fisico: true };
            const legado = normalizado ? undefined : legadosPorCodigo.get(codigo);
            return legado ? { ...legado, fisico: false } : undefined;
        },
    };
}

export async function previewCargaMasivaCosechas(
    buffer: Buffer
): Promise<PreviewCargaMasivaResponse> {
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: true });

    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
        throw new Error("El archivo Excel no contiene hojas de trabajo.");
    }

    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];
    if (!worksheet) {
        throw new Error("No se pudo leer la primera hoja del archivo Excel.");
    }

    const rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(worksheet, {
        defval: null,
    });

    if (!rawRows || rawRows.length === 0) {
        throw new Error("El archivo Excel está vacío o no contiene filas de datos.");
    }

    const rango = XLSX.utils.decode_range(worksheet["!ref"] ?? "A1");
    const columnasIdentificador = new Map<string, number>();
    for (let columna = rango.s.c; columna <= rango.e.c; columna++) {
        const encabezado = worksheet[XLSX.utils.encode_cell({ r: rango.s.r, c: columna })]?.v;
        const clave = String(encabezado ?? "").trim().toUpperCase();
        if (["CODIGOS_LOTES", "IDENTIFICADOR_TRABAJADOR", "CODIGO_INTERNO"].includes(clave)) {
            columnasIdentificador.set(clave, columna);
        }
    }
    const rows = rawRows
        .map((row, index) => {
            const normalizedRow: Record<string, any> = {};
            for (const [key, value] of Object.entries(row)) {
                const clave = key.trim().toUpperCase();
                const columna = columnasIdentificador.get(clave);
                const celda = columna === undefined ? undefined : worksheet[XLSX.utils.encode_cell({
                    r: row.__rowNum__ ?? rango.s.r + index + 1,
                    c: columna,
                })];
                const texto = celda?.w?.trim();
                normalizedRow[clave] = typeof value === "number" && texto && /^\d+$/.test(texto) &&
                    Number(texto) === value ? texto : value;
            }
            return {
                filaNumero: (row.__rowNum__ ?? rango.s.r + index + 1) + 1,
                data: normalizedRow,
            };
        })
        .filter(({ data }) => {
            return Object.values(data).some(
                (v) => v !== null && v !== undefined && String(v).trim() !== ""
            );
        });

    if (rows.length === 0) {
        throw new Error("El archivo Excel no contiene filas con datos válidos.");
    }

    const columnasRequeridas = [
        "FECHA_COSECHA",
        "TIPO_COSECHA",
        "KILOS_RECOLECTADOS",
        "CODIGOS_LOTES",
        "TOTAL_HECTAREAS",
        "VARIETAL",
    ];

    const primeraFilaKeys = Object.keys(rows[0].data);
    const columnasFaltantes = columnasRequeridas.filter(
        (col) => !primeraFilaKeys.includes(col)
    );

    if (!columnasIdentificador.has("CODIGO_INTERNO") && !columnasIdentificador.has("IDENTIFICADOR_TRABAJADOR")) {
        columnasFaltantes.push("CODIGO_INTERNO o IDENTIFICADOR_TRABAJADOR (DNI)");
    }

    if (columnasFaltantes.length > 0) {
        throw new Error(
            `El formato del archivo es inválido. Faltan las siguientes columnas requeridas: ${columnasFaltantes.join(", ")}`
        );
    }

    const preParsedRows: {
        filaNumero: number;
        fechaDate: Date;
        fechaKey: string;
        tipoCosecha: string;
        trabajadorDni: string;
        trabajadorCodigoInterno?: string;
        kilosRecolectados: number;
        codigosLotes: string[];
        totalHectareas: number;
        varietal: string | null;
        errores: string[];
    }[] = [];

    const uniqueDnis = new Set<string>();
    const codigosInternos = new Set<string>();
    const uniqueCodigosLotes = new Set<string>();

    for (const { filaNumero, data } of rows) {
        const errores: string[] = [];
        let fechaDate = new Date();
        let fechaKey = "";

        try {
            const resFecha = parseFechaExcel(data["FECHA_COSECHA"], filaNumero);
            fechaDate = resFecha.fechaDate;
            fechaKey = resFecha.fechaKey;
        } catch (err: any) {
            errores.push(err.message || "Fecha inválida");
        }

        const rawTipo = data["TIPO_COSECHA"];
        const tipoCosecha = normalizeTipoCosecha(rawTipo ? String(rawTipo) : undefined);

        const dniRaw = data["IDENTIFICADOR_TRABAJADOR"];
        const trabajadorDni = dniRaw !== null && dniRaw !== undefined ? String(dniRaw).trim() : "";
        const trabajadorCodigoInterno = String(data["CODIGO_INTERNO"] ?? "").trim();
        if (trabajadorCodigoInterno) codigosInternos.add(trabajadorCodigoInterno);
        else if (trabajadorDni) uniqueDnis.add(trabajadorDni);
        else errores.push("Ingresa el código interno o el DNI del trabajador.");

        let kilos = 0;
        try {
            kilos = parseNumero(data["KILOS_RECOLECTADOS"], "KILOS_RECOLECTADOS", filaNumero);
            if (kilos <= 0) {
                errores.push("KILOS_RECOLECTADOS debe ser mayor a 0.");
            }
        } catch (err: any) {
            errores.push(err.message);
        }

        const codigosLotesRaw = data["CODIGOS_LOTES"];
        const codigosLotes = codigosLotesRaw != null
            ? String(codigosLotesRaw)
                .split(",")
                .map((c) => c.trim())
                .filter((c) => c.length > 0)
            : [];

        if (codigosLotes.length === 0) {
            errores.push("CODIGOS_LOTES debe contener al menos un lote.");
        } else {
            for (const c of codigosLotes) {
                uniqueCodigosLotes.add(c);
            }
        }

        let totalHectareas = 0;
        try {
            totalHectareas = parseNumero(data["TOTAL_HECTAREAS"], "TOTAL_HECTAREAS", filaNumero, 0);
        } catch (err: any) {
            errores.push(err.message);
        }

        const varietalRaw = data["VARIETAL"];
        const varietal = varietalRaw && String(varietalRaw).trim() !== "" ? String(varietalRaw).trim() : null;

        preParsedRows.push({
            filaNumero,
            fechaDate,
            fechaKey,
            tipoCosecha,
            trabajadorDni,
            trabajadorCodigoInterno,
            kilosRecolectados: kilos,
            codigosLotes,
            totalHectareas,
            varietal,
            errores,
        });
    }

    const referencias = await referenciasCarga(uniqueDnis, codigosInternos, uniqueCodigosLotes);

    const gruposUnicos = new Set<string>();
    let totalKilos = 0;
    let filasValidas = 0;
    let filasConError = 0;

    const filasPreview: FilaCosechaPreview[] = preParsedRows.map((row) => {
        const errores = [...row.errores];
        const trabajadorInfo = referencias.trabajador(row.trabajadorDni, row.trabajadorCodigoInterno);
        const trabajadorExiste = Boolean(trabajadorInfo);

        if (!trabajadorExiste && (row.trabajadorCodigoInterno || row.trabajadorDni)) {
            errores.push(row.trabajadorCodigoInterno
                ? `El código interno ${row.trabajadorCodigoInterno} no está registrado en Trabajadores.`
                : `El DNI ${row.trabajadorDni} no está registrado en Trabajadores.`);
        }

        const lotesValidos = row.codigosLotes.map((cod) => {
            const loteInfo = referencias.lote(cod);
            const existe = Boolean(loteInfo);
            if (!existe) {
                errores.push(`${normalizarCodigoFisico(cod) ? "Lote físico" : "Lote"} '${cod}' no está registrado.`);
            }
            return {
                codigo: cod,
                nombre: loteInfo?.nombre || null,
                existe,
            };
        });

        const esValida = errores.length === 0;

        if (esValida) {
            filasValidas++;
            totalKilos += row.kilosRecolectados;
            gruposUnicos.add(`${row.fechaKey}__${row.tipoCosecha}`);
        } else {
            filasConError++;
        }

        return {
            filaNumero: row.filaNumero,
            fecha: row.fechaKey || new Date().toISOString().split("T")[0],
            tipoCosecha: row.tipoCosecha,
            trabajadorDni: row.trabajadorDni,
            trabajadorCodigoInterno: row.trabajadorCodigoInterno || undefined,
            trabajadorNombre: trabajadorInfo
                ? [trabajadorInfo.nombres, trabajadorInfo.apellidos].filter(Boolean).join(" ")
                : null,
            trabajadorExiste,
            kilosRecolectados: row.kilosRecolectados,
            codigosLotes: row.codigosLotes,
            lotesValidos,
            totalHectareas: row.totalHectareas,
            varietal: row.varietal,
            esValida,
            errores,
        };
    });

    return {
        resumen: {
            totalFilas: filasPreview.length,
            filasValidas,
            filasConError,
            totalKilos: Number(totalKilos.toFixed(2)),
            gruposEstimados: gruposUnicos.size,
            trabajadoresDetectados: uniqueDnis.size,
            lotesDetectados: uniqueCodigosLotes.size,
        },
        filas: filasPreview,
    };
}

export class ErrorCargaCosechaDuplicada extends Error {}

export async function confirmarCargaMasivaCosechas(filas: FilaConfirmacionInput[]) {
    if (!filas || filas.length === 0) {
        throw new Error("No se proporcionaron filas para procesar.");
    }

    const uniqueDnis = new Set<string>();
    const codigosInternos = new Set<string>();
    const uniqueCodigosLotes = new Set<string>();

    const filasValidadas: {
        fechaDate: Date;
        fechaKey: string;
        tipoCosecha: string;
        trabajadorDni: string;
        trabajadorCodigoInterno?: string;
        kilosRecolectados: number;
        codigosLotes: string[];
        totalHectareas: number;
        varietal: string | null;
    }[] = [];

    for (let i = 0; i < filas.length; i++) {
        const fila = filas[i];
        const numFila = fila.filaNumero || i + 1;

        const { fechaDate, fechaKey } = parseFechaExcel(fila.fecha, numFila);
        const tipoCosecha = normalizeTipoCosecha(fila.tipoCosecha);

        const dni = String(fila.trabajadorDni || "").trim();
        const trabajadorCodigoInterno = String(fila.trabajadorCodigoInterno ?? "").trim();
        if (trabajadorCodigoInterno) codigosInternos.add(trabajadorCodigoInterno);
        else if (dni) uniqueDnis.add(dni);
        else throw new Error(`Fila ${numFila}: ingresa el código interno o el DNI del trabajador.`);

        const kilos = Number(fila.kilosRecolectados);
        if (isNaN(kilos) || kilos <= 0) {
            throw new Error(`Fila ${numFila}: KILOS_RECOLECTADOS debe ser mayor a 0.`);
        }

        const rawLotes = fila.codigosLotes;
        const codigosLotes = Array.isArray(rawLotes)
            ? rawLotes.map((c) => String(c).trim()).filter(Boolean)
            : String(rawLotes || "")
                .split(",")
                .map((c) => c.trim())
                .filter(Boolean);

        if (codigosLotes.length === 0) {
            throw new Error(`Fila ${numFila}: CODIGOS_LOTES es obligatorio.`);
        }

        for (const c of codigosLotes) {
            uniqueCodigosLotes.add(c);
        }

        const totalHectareas = Number(fila.totalHectareas || 0);
        const varietal = fila.varietal && String(fila.varietal).trim() !== "" ? String(fila.varietal).trim() : null;

        filasValidadas.push({
            fechaDate,
            fechaKey,
            tipoCosecha,
            trabajadorDni: dni,
            trabajadorCodigoInterno,
            kilosRecolectados: kilos,
            codigosLotes,
            totalHectareas,
            varietal,
        });
    }

    const referencias = await referenciasCarga(uniqueDnis, codigosInternos, uniqueCodigosLotes);

    interface GrupoCosecha {
        fecha: Date;
        fechaKey: string;
        tipoCosecha: string;
        filas: {
            trabajadorId: number;
            kilosRecolectados: number;
            loteIds: number[];
            loteFisicoIds: number[];
            codigosLotes: string[];
            totalHectareas: number;
            varietal: string | null;
        }[];
    }

    const grupos = new Map<string, GrupoCosecha>();

    for (const fila of filasValidadas) {
        const trabajador = referencias.trabajador(fila.trabajadorDni, fila.trabajadorCodigoInterno);
        if (!trabajador) {
            const identificador = fila.trabajadorCodigoInterno
                ? `código interno ${fila.trabajadorCodigoInterno}`
                : `DNI ${fila.trabajadorDni}`;
            throw new Error(`No se encontró el trabajador con ${identificador}.`);
        }
        const loteIds: number[] = [];
        const loteFisicoIds: number[] = [];
        for (const codigo of fila.codigosLotes) {
            const lote = referencias.lote(codigo);
            if (!lote) throw new Error(`No se encontró el ${normalizarCodigoFisico(codigo) ? "lote físico" : "lote"} ${codigo}.`);
            (lote.fisico ? loteFisicoIds : loteIds).push(lote.id);
        }

        const groupKey = `${fila.fechaKey}__${fila.tipoCosecha}`;

        let grupo = grupos.get(groupKey);
        if (!grupo) {
            grupo = {
                fecha: fila.fechaDate,
                fechaKey: fila.fechaKey,
                tipoCosecha: fila.tipoCosecha,
                filas: [],
            };
            grupos.set(groupKey, grupo);
        }

        grupo.filas.push({
            trabajadorId: trabajador.id,
            kilosRecolectados: fila.kilosRecolectados,
            loteIds,
            loteFisicoIds,
            codigosLotes: fila.codigosLotes,
            totalHectareas: fila.totalHectareas,
            varietal: fila.varietal,
        });
    }

    const cosechasCreadas = await prisma.$transaction(async (tx) => {
        const creadas = [];

        for (const grupo of grupos.values()) {
            const kilosCosechados = Number(grupo.filas.reduce((total, fila) => total + fila.kilosRecolectados, 0).toFixed(2));
            const totalHectareas = Number(Math.max(0, ...grupo.filas.map((fila) => fila.totalHectareas)).toFixed(2));
            const varietal = grupo.filas.find((fila) => fila.varietal)?.varietal ?? null;
            const lotesTexto = [...new Set(grupo.filas.flatMap((fila) => fila.codigosLotes))].join(", ");
            const loteIds = [...new Set(grupo.filas.flatMap((fila) => fila.loteIds))].sort((a, b) => a - b);
            const loteFisicoIds = [...new Set(grupo.filas.flatMap((fila) => fila.loteFisicoIds))].sort((a, b) => a - b);
            const kilosPorTrabajador = new Map<number, number>();
            for (const fila of grupo.filas) {
                kilosPorTrabajador.set(fila.trabajadorId, (kilosPorTrabajador.get(fila.trabajadorId) ?? 0) + fila.kilosRecolectados);
            }
            const aportes = [...kilosPorTrabajador].sort(([a], [b]) => a - b)
                .map(([trabajadorId, kilos]) => ({ trabajadorId, kilosAsignados: Number(kilos.toFixed(2)) }));

            const coincidencias = await tx.cosecha.findMany({
                where: { fecha: grupo.fecha, tipoCosecha: grupo.tipoCosecha, kilosCosechados, totalHectareas, varietal },
                select: {
                    id: true,
                    CosechaTrabajador: {
                        orderBy: { trabajadorId: "asc" },
                        select: { trabajadorId: true, kilosAsignados: true },
                    },
                    // Los aportes posteriores a un lote de proceso no formaban parte del Excel.
                    cosechaLotes: { where: { kilosUsados: 0 }, orderBy: { loteId: "asc" }, select: { loteId: true } },
                    lotesFisicos: { orderBy: { loteFisicoId: "asc" }, select: { loteFisicoId: true } },
                },
            });
            const firmaAportes = JSON.stringify(aportes.map(({ trabajadorId, kilosAsignados }) => [trabajadorId, kilosAsignados]));
            const firmaLotes = JSON.stringify(loteIds);
            const firmaFisicos = JSON.stringify(loteFisicoIds);
            const duplicada = coincidencias.find((cosecha) =>
                JSON.stringify(cosecha.CosechaTrabajador.map(({ trabajadorId, kilosAsignados }) => [trabajadorId, kilosAsignados])) === firmaAportes &&
                JSON.stringify(cosecha.cosechaLotes.map(({ loteId }) => loteId)) === firmaLotes &&
                JSON.stringify(cosecha.lotesFisicos.map(({ loteFisicoId }) => loteFisicoId)) === firmaFisicos
            );
            if (duplicada) {
                throw new ErrorCargaCosechaDuplicada(
                    `La cosecha del ${grupo.fechaKey} (${grupo.tipoCosecha}) ya está registrada como COS-${String(duplicada.id).padStart(3, "0")}. No se guardaron filas de esta carga.`
                );
            }

            const cosecha = await tx.cosecha.create({
                data: {
                    fecha: grupo.fecha,
                    kilosCosechados,
                    lotes: lotesTexto,
                    totalHectareas,
                    tipoCosecha: grupo.tipoCosecha,
                    varietal,
                    CosechaTrabajador: { createMany: { data: aportes } },
                    ...(loteIds.length && {
                        cosechaLotes: { createMany: { data: loteIds.map((loteId) => ({ loteId })) } },
                    }),
                    ...(loteFisicoIds.length && {
                        lotesFisicos: { createMany: { data: loteFisicoIds.map((loteFisicoId) => ({ loteFisicoId })) } },
                    }),
                },
                include: {
                    CosechaTrabajador: cosechaIncludeDefault.CosechaTrabajador,
                    cosechaLotes: cosechaIncludeDefault.cosechaLotes,
                    lotesFisicos: cosechaIncludeDefault.lotesFisicos,
                },
            });
            creadas.push(cosecha);
        }

        return creadas;
    }, { isolationLevel: "Serializable" });

    return {
        totalFilasProcesadas: filasValidadas.length,
        totalGruposCreados: cosechasCreadas.length,
        cosechas: cosechasCreadas,
    };
}

export async function procesarCargaMasivaCosechas(buffer: Buffer) {
    const preview = await previewCargaMasivaCosechas(buffer);

    if (preview.resumen.filasConError > 0) {
        const errorDetails = preview.filas
            .filter((f) => !f.esValida)
            .map((f) => `Fila ${f.filaNumero}: ${f.errores.join("; ")}`)
            .join(". ");
        throw new Error(`Validación fallida: ${errorDetails}`);
    }

    return confirmarCargaMasivaCosechas(preview.filas);
}



