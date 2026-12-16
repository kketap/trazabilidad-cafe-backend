// src/modules/cosechas/cosechas.controller.ts
import type { Request, Response } from "express";
import {
    crearCosecha,
    eliminarCosecha,
    listarCosechas,
    listarCosechasConSaldo,
    obtenerResumenCosechas,
    obtenerReporteCosechas,
    actualizarCosecha,
    procesarCargaMasivaCosechas,
    previewCargaMasivaCosechas,
    confirmarCargaMasivaCosechas,
    ErrorCargaCosechaDuplicada,
} from "./cosechas.service";

function getRangoMesActual() {
    const now = new Date();

    const desde = new Date(now.getFullYear(), now.getMonth(), 1);
    const hasta = new Date(now.getFullYear(), now.getMonth() + 1, 1);

    return { desde, hasta };
}

export async function getCosechas(_req: Request, res: Response) {
    try {
        const cosechas = await listarCosechas();
        res.json({ ok: true, data: cosechas });
    } catch (error: any) {
        console.error("Error listando cosechas:", error);
        res.status(500).json({ ok: false, message: "Error listando cosechas" });
    }
}

export async function getCosechasConSaldo(_req: Request, res: Response) {
    try {
        const resultado = await listarCosechasConSaldo();
        res.json({ ok: true, data: resultado });
    } catch (error: any) {
        console.error("Error obteniendo cosechas con saldo:", error);
        res.status(500).json({ ok: false, message: "Error obteniendo cosechas con saldo" });
    }
}

export async function createCosecha(req: Request, res: Response) {
    try {
        const {
            fecha,
            kilosCosechados,
            totalHectareas,
            tipoCosecha,
            loteIds,
            loteFisicoIds,
            lotes,
            trabajadores,
            varietal,
            observacion,
        } = req.body;

        if (!fecha) {
            res.status(400).json({
                ok: false,
                message: "El campo 'fecha' es requerido",
            });
            return;
        }

        if (
            kilosCosechados === undefined ||
            !Number.isFinite(Number(kilosCosechados)) ||
            Number(kilosCosechados) <= 0
        ) {
            res.status(400).json({
                ok: false,
                message:
                    "El campo 'kilosCosechados' debe ser mayor que cero",
            });
            return;
        }

        if (
            totalHectareas === undefined ||
            !Number.isFinite(Number(totalHectareas)) ||
            Number(totalHectareas) <= 0
        ) {
            res.status(400).json({
                ok: false,
                message:
                    "El campo 'totalHectareas' debe ser mayor que cero",
            });
            return;
        }

        const rawTipo = tipoCosecha || req.body.tipo_cosecha;
        if (!rawTipo) {
            res.status(400).json({
                ok: false,
                message: "El campo 'tipoCosecha' es requerido",
            });
            return;
        }

        if (
            trabajadores !== undefined &&
            !Array.isArray(trabajadores)
        ) {
            res.status(400).json({
                ok: false,
                message:
                    "El campo 'trabajadores' debe ser una lista",
            });
            return;
        }

        const cosecha = await crearCosecha({
            fecha: String(fecha),
            kilosCosechados: Number(kilosCosechados),
            totalHectareas: Number(totalHectareas),
            tipoCosecha: String(tipoCosecha),

            loteIds:
                Array.isArray(loteIds)
                    ? loteIds.map(
                        (id: unknown) =>
                            Number(id),
                    )
                    : [],

            loteFisicoIds:
                Array.isArray(loteFisicoIds)
                    ? loteFisicoIds.map(
                        (id: unknown) =>
                            Number(id),
                    )
                    : [],
            lotes:
                lotes !== undefined
                    ? String(lotes)
                    : undefined,

            trabajadores: Array.isArray(trabajadores)
                ? trabajadores.map((item: any) => ({
                    trabajadorId: Number(item.trabajadorId),
                    kilosAsignados:
                        item.kilosAsignados != null
                            ? Number(item.kilosAsignados)
                            : null,
                }))
                : [],

            varietal: varietal ?? null,

            observacion:
                observacion !== undefined &&
                    observacion !== null
                    ? String(observacion)
                    : null,
        });

        res.status(201).json({
            ok: true,
            data: cosecha,
        });
    } catch (error: any) {
        console.error("Error creando cosecha:", error);

        res.status(400).json({
            ok: false,
            message:
                error.message || "Error creando cosecha",
        });
    }
}

export async function updateCosecha(
    req: Request,
    res: Response,
) {
    try {
        const id = Number(req.params.id);

        if (Number.isNaN(id)) {
            res.status(400).json({
                ok: false,
                message: "ID de cosecha inválido",
            });
            return;
        }

        if (
            req.body.kilosCosechados !== undefined &&
            (
                !Number.isFinite(
                    Number(req.body.kilosCosechados),
                ) ||
                Number(req.body.kilosCosechados) <= 0
            )
        ) {
            res.status(400).json({
                ok: false,
                message:
                    "Los kilos cosechados deben ser mayores que cero",
            });
            return;
        }

        if (
            req.body.totalHectareas !== undefined &&
            (
                !Number.isFinite(
                    Number(req.body.totalHectareas),
                ) ||
                Number(req.body.totalHectareas) <= 0
            )
        ) {
            res.status(400).json({
                ok: false,
                message:
                    "El total de hectáreas debe ser mayor que cero",
            });
            return;
        }

        if (
            req.body.loteIds !== undefined &&
            !Array.isArray(
                req.body.loteIds,
            )
        ) {
            res.status(400).json({
                ok: false,
                message:
                    "El campo 'loteIds' debe ser una lista",
            });
            return;
        }

        if (
            req.body.loteFisicoIds !==
            undefined &&
            !Array.isArray(
                req.body.loteFisicoIds,
            )
        ) {
            res.status(400).json({
                ok: false,
                message:
                    "El campo 'loteFisicoIds' debe ser una lista",
            });
            return;
        }

        const cosecha = await actualizarCosecha(id, {
            ...(req.body.fecha !== undefined && {
                fecha: String(req.body.fecha),
            }),

            ...(req.body.kilosCosechados !== undefined && {
                kilosCosechados: Number(
                    req.body.kilosCosechados,
                ),
            }),

            ...(req.body.totalHectareas !== undefined && {
                totalHectareas: Number(
                    req.body.totalHectareas,
                ),
            }),

            ...(req.body.tipoCosecha !== undefined && {
                tipoCosecha: String(
                    req.body.tipoCosecha,
                ),
            }),

            ...(req.body.lotes !== undefined && {
                lotes: String(req.body.lotes),
            }),

            ...(req.body.loteIds !== undefined && {
                loteIds: req.body.loteIds.map(
                    (loteId: unknown) => Number(loteId),
                ),
            }),

            ...(req.body.loteFisicoIds !==
                undefined && {
                loteFisicoIds:
                    req.body.loteFisicoIds.map(
                        (
                            loteFisicoId: unknown,
                        ) =>
                            Number(
                                loteFisicoId,
                            ),
                    ),
            }),

            ...(req.body.trabajadores !== undefined && {
                trabajadores: req.body.trabajadores.map(
                    (item: any) => ({
                        trabajadorId: Number(
                            item.trabajadorId,
                        ),
                        kilosAsignados:
                            item.kilosAsignados != null
                                ? Number(item.kilosAsignados)
                                : null,
                    }),
                ),
            }),

            ...(req.body.varietal !== undefined && {
                varietal: req.body.varietal,
            }),

            ...(req.body.observacion !== undefined && {
                observacion:
                    req.body.observacion !== null
                        ? String(req.body.observacion)
                        : null,
            }),
        });

        res.json({
            ok: true,
            data: cosecha,
        });
    } catch (error: any) {
        console.error("Error actualizando cosecha:", error);

        const status =
            error.code === "P2025"
                ? 404
                : 400;

        res.status(status).json({
            ok: false,
            message:
                error.code === "P2025"
                    ? "Cosecha no encontrada"
                    : error.message ||
                    "Error actualizando cosecha",
        });
    }
}
export async function deleteCosecha(req: Request, res: Response) {
    try {
        const id = Number(req.params.id);
        if (isNaN(id)) {
            res.status(400).json({ ok: false, message: "ID de cosecha inválido" });
            return;
        }

        await eliminarCosecha(id);
        res.json({ ok: true, message: "Cosecha eliminada correctamente" });
    } catch (error: any) {
        console.error("Error eliminando cosecha:", error);
        res.status(400).json({ ok: false, message: error.message || "Error eliminando cosecha" });
    }
}

export async function getCosechasResumen(req: Request, res: Response) {
    try {
        const periodo = req.query.periodo;

        const filtros =
            periodo === "mes-actual" ? getRangoMesActual() : {};

        const resumen = await obtenerResumenCosechas(filtros);

        res.json({ ok: true, data: resumen });
    } catch (error: any) {
        console.error("Error obteniendo resumen de cosechas:", error);
        res.status(500).json({ ok: false, message: "Error obteniendo resumen de cosechas" });
    }
}

export async function getCosechasReporte(_req: Request, res: Response) {
    try {
        const reporte = await obtenerReporteCosechas();
        res.json({ ok: true, data: reporte });
    } catch (error: any) {
        console.error("Error obteniendo reporte de cosechas:", error);
        res.status(500).json({ ok: false, message: error.message || "Error obteniendo reporte de cosechas" });
    }
}

export async function cargarCosechasMasivas(req: Request, res: Response): Promise<void> {
    try {
        if (!req.file) {
            res.status(400).json({
                ok: false,
                message: "No se ha proporcionado ningún archivo. Debe adjuntar un archivo en el campo 'file'.",
            });
            return;
        }

        const buffer = req.file.buffer;
        if (!buffer || buffer.length === 0) {
            res.status(400).json({
                ok: false,
                message: "El archivo proporcionado está vacío.",
            });
            return;
        }

        const resultado = await procesarCargaMasivaCosechas(buffer);

        res.status(201).json({
            ok: true,
            message: "Carga masiva de cosechas procesada exitosamente",
            data: resultado,
        });
    } catch (error: any) {
        console.error("Error en carga masiva de cosechas:", error);
        res.status(estadoErrorCarga(error)).json({
            ok: false,
            message: error.code === "P2034"
                ? "Otra carga se confirmó al mismo tiempo. Vuelve a intentar para revisar si estas cosechas ya están registradas."
                : error.message || "Error procesando la carga masiva de cosechas",
        });
    }
}

function estadoErrorCarga(error: { code?: string }) {
    return error instanceof ErrorCargaCosechaDuplicada || error?.code === "P2034" ? 409 : 400;
}

export async function previewCosechasMasivas(req: Request, res: Response): Promise<void> {
    try {
        if (!req.file) {
            res.status(400).json({
                ok: false,
                message: "No se ha proporcionado ningún archivo. Debe adjuntar un archivo en el campo 'file'.",
            });
            return;
        }

        const buffer = req.file.buffer;
        if (!buffer || buffer.length === 0) {
            res.status(400).json({
                ok: false,
                message: "El archivo proporcionado está vacío.",
            });
            return;
        }

        const resultado = await previewCargaMasivaCosechas(buffer);

        res.json({
            ok: true,
            data: resultado,
        });
    } catch (error: any) {
        console.error("Error en previsualización de cosechas:", error);
        res.status(400).json({
            ok: false,
            message: error.message || "Error al previsualizar el archivo de cosechas",
        });
    }
}

export async function confirmarCosechasMasivas(req: Request, res: Response): Promise<void> {
    try {
        const { filas } = req.body;
        if (!filas || !Array.isArray(filas) || filas.length === 0) {
            res.status(400).json({
                ok: false,
                message: "No se proporcionaron filas válidas para confirmar la carga.",
            });
            return;
        }

        const resultado = await confirmarCargaMasivaCosechas(filas);

        res.status(201).json({
            ok: true,
            message: "Cosechas cargadas y confirmadas exitosamente",
            data: resultado,
        });
    } catch (error: any) {
        console.error("Error confirmando carga masiva de cosechas:", error);
        res.status(estadoErrorCarga(error)).json({
            ok: false,
            message: error.code === "P2034"
                ? "Otra carga se confirmó al mismo tiempo. Vuelve a intentar para revisar si estas cosechas ya están registradas."
                : error.message || "Error al confirmar la carga de cosechas",
        });
    }
}

