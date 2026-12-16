import { prisma } from "../../config/prisma";
import { actualizarOrdenTrilla, crearOrdenTrilla, enriquecerOrdenTrilla } from "./trilla.service";

jest.mock("../../config/prisma", () => ({
    prisma: {
        $transaction: jest.fn(),
        ordenTrilla: { findUnique: jest.fn(), update: jest.fn() },
    },
}));

describe("Trilla desde Almacén Pergamino", () => {
    const orden = { empaqueId: 1, kilosEnviados: 50 };
    const empaque = {
        id: 1,
        kilosResultantes: 100,
        ordenesTrilla: [{ kilosEnviados: 40 }],
        secado: null,
        empaqueSecados: [
            { secado: { secadoLotes: [{ loteId: 9 }, { loteId: 10 }] } },
            { secado: { loteId: 10, secadoLotes: [] } },
        ],
    };
    const crear = jest.fn();

    beforeEach(() => {
        crear.mockImplementation(({ data }) => data);
        (prisma.$transaction as jest.Mock).mockImplementation((ejecutar) => ejecutar({
            empaque: { findUnique: jest.fn().mockResolvedValue(empaque) },
            ordenTrilla: { create: crear },
        }));
    });

    it("mantiene el día y la hora del despacho histórico de Perú", async () => {
        await crearOrdenTrilla({ ...orden, fechaDespacho: "2025-04-04T23:40:00-05:00" });
        expect(crear.mock.calls[crear.mock.calls.length - 1][0].data.fechaDespacho).toEqual(new Date("2025-04-05T04:40:00Z"));
    });

    it.each(["2999-01-01", "2025-02-30", "incorrecta"])("rechaza un despacho inválido %s", async (fechaDespacho) => {
        await expect(crearOrdenTrilla({ ...orden, fechaDespacho })).rejects.toThrow(/despacho/i);
    });

    it("envía stock del almacén y vincula sus lotes sin repetirlos", async () => {
        await crearOrdenTrilla(orden);
        expect(crear).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                empaqueId: 1,
                kilosEnviados: 50,
                estadoManual: "EN_PROCESO",
                lotes: { connect: [{ id: 9 }, { id: 10 }] },
            }),
        }));
    });

    it("rechaza un envío por encima del saldo restante", async () => {
        await expect(crearOrdenTrilla({ ...orden, kilosEnviados: 61 })).rejects.toThrow("60 kg disponibles");
        expect(crear).not.toHaveBeenCalled();
    });

    it("suma hasta cuatro exportables en el rendimiento", () => {
        const { metricasRendimiento } = enriquecerOrdenTrilla({
            kilosEnviados: 100, exportable: 20, exportable2: 15, exportable3: 10, exportable4: 5,
        });
        expect(metricasRendimiento).toMatchObject({
            exportableKg: 50, exportablePct: 50, restoKg: 0, restoPct: 0,
        });
    });

    it("calcula otros subproductos registrados sin incluir los kilos aún sin distribuir", () => {
        const { metricasRendimiento } = enriquecerOrdenTrilla({
            kilosEnviados: 150, kilosNetos: 100, exportable: 1, exportable2: 2, exportable3: 3, recuperado: 4,
            malla13: 5, segundaBuena: 6, segundaMala: 7, sucioEscojo: 8, cisco: 9, descarteMaquina: 10, cascarilla: 11,
        });
        expect(metricasRendimiento).toMatchObject({
            baseKilos: 100, exportableKg: 6, recuperadoKg: 4, restoKg: 45, restoPct: 45,
        });
    });
});

describe("Peso neto de la recepción de trilla", () => {
    const buscar = prisma.ordenTrilla.findUnique as jest.Mock;
    const guardar = prisma.ordenTrilla.update as jest.Mock;
    const orden = { id: "orden-prueba", fechaDespacho: new Date("2025-04-04T21:00:00Z"), kilosEnviados: 150, kilosNetos: 120, _count: { almacenes: 0 } };

    beforeEach(() => {
        buscar.mockReset().mockResolvedValue(orden);
        guardar.mockReset().mockImplementation(({ data }) => ({ ...orden, ...data }));
    });

    const cierre = {
        estadoManual: "TERMINADO" as const, codigoTrilla: "DEF-10", numeroGuiaHayland: "PL-1",
        fechaIngreso: "2025-04-04", exportable: 109.99, recuperado: 0.01, cascarilla: 40,
    };
    it("guarda avances y no infiere una fecha a partir de la guía", async () => {
        await actualizarOrdenTrilla(orden.id, { exportable: 80, cascarilla: 10, numeroGuiaHayland: "A" });
        expect(guardar.mock.calls[0][0].data).toEqual({ exportable: 80, cascarilla: 10, kilosNetos: 80, numeroGuiaHayland: "A" });
    });

    it.each(["TERMINADO", "DESPACHADO"] as const)("cuadra el desglose para %s", async (estadoManual) => {
        const recibida = await actualizarOrdenTrilla(orden.id, { ...cierre, estadoManual });
        expect(recibida).toMatchObject({ kilosNetos: 110, fechaIngreso: new Date("2025-04-04T12:00:00Z") });
        await expect(actualizarOrdenTrilla(orden.id, { ...cierre, estadoManual, cascarilla: 39.99 })).rejects.toThrow("Faltan 0.01");
    });

    it.each([
        [{ cascarilla: 40.01 }, "supera"], [{ recuperado: -1 }, "positivos"],
        [{ fechaIngreso: null }, "fecha de recepción"], [{ fechaIngreso: "2025-04-03" }, "despacho"],
        [{ fechaIngreso: "2999-01-01" }, "despacho"], [{ fechaIngreso: "2025-02-30" }, "válida"],
        [{ codigoTrilla: "TEMP-123" }, "definitivo"], [{ numeroGuiaHayland: " " }, "guía"],
        [{ kilosNetos: 140 }, "automáticamente"],
    ] as const)("rechaza un cierre inválido %j", async (cambios, mensaje) => {
        await expect(actualizarOrdenTrilla(orden.id, { ...cierre, ...cambios })).rejects.toThrow(mensaje);
        expect(guardar).not.toHaveBeenCalled();
    });

    it("calcula verde sobre cereza sólo con origen completo", () => {
        const empaque = { kilosResultantes: 150, empaqueSecados: [], secado: {
            id: 3, kilosIngresados: 500, secadoLotes: [],
            lote: { id: 5, kilosIniciales: 600, cosechaLotes: [{ kilosUsados: 300 }, { kilosUsados: 300 }] },
        } };
        const calcular = (kg: number) => enriquecerOrdenTrilla({ ...cierre, kilosEnviados: 150, kilosNetos: 110,
            almacenes: [{ empaque, kilosNetos: kg }] }).rendimientoCerezaVerde;
        expect(calcular(150)).toBe(22);
        expect(calcular(100)).toBeNull();
        empaque.secado.lote.cosechaLotes = [];
        expect(calcular(150)).toBeNull();
    });

    it("impide reducir los kilos enviados por debajo del peso neto guardado", async () => {
        await expect(actualizarOrdenTrilla(orden.id, { kilosEnviados: 100 }))
            .rejects.toThrow("no pueden superar los 100 kg enviados");
        expect(guardar).not.toHaveBeenCalled();
    });
});