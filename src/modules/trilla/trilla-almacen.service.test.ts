import { prisma } from "../../config/prisma";
import { actualizarEmpaque, crearEmpaque } from "../empaque/empaque.service";
import { crearOrdenTrilla } from "./trilla.service";

jest.mock("../../config/prisma", () => ({ prisma: { $transaction: jest.fn(), ordenTrilla: { findUnique: jest.fn() } } }));

const transaccion = prisma.$transaction as jest.Mock;

describe("Peso seco y envío conjunto", () => {
    const ingreso = {
        codigo: "QA-EMP-001", loteId: 10, secadoIds: [57], perfilSecado: "HONEY",
        fechaInicio: "2026-11-24T12:30:00Z", kilosIngresados: 105, kilosResultantes: 100, muestra: true,
    };

    it("acepta un secado terminado sin pesar y guarda el peso manual en almacén", async () => {
        const create = jest.fn().mockImplementation(({ data }) => ({
            ...data, ordenesTrilla: [], enviosTrilla: [],
        }));
        transaccion.mockImplementation((operacion) => operacion({
            lote: { findUnique: jest.fn().mockResolvedValue({ id: 10, activo: true }) },
            secado: { findMany: jest.fn().mockResolvedValue([
                { fechaFin: new Date("2026-11-24"), perfilProceso: "HONEY", loteId: 10, secadoLotes: [] },
            ]) },
            empaque: { findFirst: jest.fn().mockResolvedValue(null), create },
        }));

        await expect(crearEmpaque(ingreso)).resolves.toMatchObject({
            kilosIngresados: 105, kilosResultantes: 100, merma: 5, muestra: true,
            saldoTrilla: 100, estado: "EN_ALMACEN",
        });
    });

    it("actualiza y limpia datos de calidad incluso con envíos comprometidos", async () => {
        const calidad = { rendimiento: 0, humedad: null, actividadAgua: 0.623, puntajeSca: 84.5,
            perfilSensorial: null, fueCatado: false, muestra: false };
        transaccion.mockImplementation((operacion) => operacion({
            empaque: {
                findUnique: async () => ({ ...ingreso, empaqueSecados: [{ secadoId: 57 }] }),
                update: async ({ data }: any) => ({ ...data, ordenesTrilla: [], enviosTrilla: [] }),
            },
            ordenTrilla: { count: async () => 1 },
        }));
        await expect(actualizarEmpaque(1, calidad)).resolves.toMatchObject(calidad);
    });

    it("conserva el peso unitario y recalcula el neto al cambiar la cantidad de sacos", async () => {
        const anterior = {
            ...ingreso, tipoEmpaque: "Saco 69 kg", cantidadEmpaques: 3, pesoUnitarioGramos: 200,
            kilosIngresados: 150.6, kilosResultantes: 150, empaqueSecados: [{ secadoId: 57 }],
        };
        const count = jest.fn().mockResolvedValue(0);
        transaccion.mockImplementation((operacion) => operacion({
            empaque: {
                findUnique: async () => anterior,
                update: async ({ data }: any) => ({ ...anterior, ...data, ordenesTrilla: [], enviosTrilla: [] }),
            },
            ordenTrilla: { count },
        }));
        await expect(actualizarEmpaque(1, { cantidadEmpaques: 4 })).resolves.toMatchObject({
            pesoUnitarioGramos: 200, merma: 0.8, kilosResultantes: 149.8, saldoTrilla: 149.8,
        });
        await expect(actualizarEmpaque(1, { pesoUnitarioGramos: null, kilosResultantes: 148 }))
            .resolves.toMatchObject({ pesoUnitarioGramos: null, kilosResultantes: 148 });
        await expect(actualizarEmpaque(1, { pesoUnitarioGramos: -1 })).rejects.toThrow("gramos");
        await expect(actualizarEmpaque(1, { kilosIngresados: 0.6 })).rejects.toThrow("tara");
        count.mockResolvedValue(1);
        await expect(actualizarEmpaque(1, { cantidadEmpaques: 4 })).rejects.toThrow("Trilla");
        await expect(actualizarEmpaque(1, { humedad: 12 })).resolves.toMatchObject({
            pesoUnitarioGramos: 200, kilosResultantes: 150, humedad: 12,
        });
    });

    it("envía el saldo neto completo de cada registro y exige guía de salida", async () => {
        const create = jest.fn().mockImplementation(({ data }) => ({ ...data, almacenes: [] }));
        transaccion.mockImplementation((operacion) => operacion({
            empaque: { findMany: jest.fn().mockResolvedValue([
                { id: 11, kilosResultantes: 100, ordenesTrilla: [], enviosTrilla: [] },
                { id: 12, kilosResultantes: 200, ordenesTrilla: [{ kilosEnviados: 30 }], enviosTrilla: [] },
            ]) },
            ordenTrilla: { create },
        }));

        await expect(crearOrdenTrilla({ empaqueIds: [11, 12] })).rejects.toThrow("guía de salida");
        await crearOrdenTrilla({ empaqueIds: [11, 12], guiaSalida: "00045", kilosEnviados: 1 });
        expect(create).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                guiaSalida: "00045", kilosEnviados: 270,
                almacenes: { createMany: { data: [{ empaqueId: 11, kilosNetos: 100 }, { empaqueId: 12, kilosNetos: 170 }] } },
            }),
        }));
    });

    it("confirma el envío antes de cargar el detalle y tolera un fallo de lectura", async () => {
        const orden = { id: "trilla-qa", kilosEnviados: 100 };
        const create = jest.fn().mockResolvedValue(orden);
        const detalle = prisma.ordenTrilla.findUnique as jest.Mock;
        detalle.mockClear().mockRejectedValueOnce(new Error("Lectura interrumpida"));
        transaccion.mockImplementationOnce(async (operacion) => {
            const resultado = await operacion({
                empaque: { findMany: async () => [{ id: 11, kilosResultantes: 100, ordenesTrilla: [] }] },
                ordenTrilla: { create },
            });
            expect(detalle).not.toHaveBeenCalled();
            return resultado;
        });
        const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            await expect(crearOrdenTrilla({ empaqueIds: [11], guiaSalida: "QA" })).resolves.toEqual(orden);
            expect(transaccion).toHaveBeenLastCalledWith(expect.any(Function), {
                isolationLevel: "Serializable", timeout: 20_000,
            });
            expect(create).toHaveBeenCalledTimes(1);
            expect(create.mock.calls[0][0]).not.toHaveProperty("include");
            expect(detalle).toHaveBeenCalledWith(expect.objectContaining({ where: { id: orden.id } }));
        } finally {
            log.mockRestore();
        }
    });

    it("registra 60 kg y 170 kg por almacén y calcula el total sin confiar en el cliente", async () => {
        const create = jest.fn().mockImplementation(({ data }) => ({ ...data, almacenes: [] }));
        transaccion.mockImplementation((operacion) => operacion({
            empaque: { findMany: jest.fn().mockResolvedValue([
                { id: 11, kilosResultantes: 100, ordenesTrilla: [], enviosTrilla: [] },
                { id: 12, kilosResultantes: 200, ordenesTrilla: [{ kilosEnviados: 30 }], enviosTrilla: [] },
            ]) },
            ordenTrilla: { create },
        }));

        await crearOrdenTrilla({
            guiaSalida: "00046", kilosEnviados: 1,
            enviosAlmacen: [{ empaqueId: 11, kilosNetos: 60 }, { empaqueId: 12, kilosNetos: 170 }],
        });
        expect(create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                kilosEnviados: 230,
                almacenes: { createMany: { data: [{ empaqueId: 11, kilosNetos: 60 }, { empaqueId: 12, kilosNetos: 170 }] } },
            }),
        }));
    });

    it("rechaza el envío completo si uno de sus registros perdió saldo o tiene una cantidad inválida", async () => {
        const create = jest.fn();
        transaccion.mockImplementation((operacion) => operacion({
            empaque: { findMany: jest.fn().mockResolvedValue([
                { id: 11, kilosResultantes: 100, ordenesTrilla: [], enviosTrilla: [] },
                { id: 12, codigo: "EMP-012", kilosResultantes: 200, ordenesTrilla: [], enviosTrilla: [{ kilosNetos: 50 }] },
            ]) },
            ordenTrilla: { create },
        }));

        for (const [kilosNetos, mensaje] of [[170, /EMP-012 tiene 150 kg/], [10.001, /hasta dos decimales/]] as const) {
            await expect(crearOrdenTrilla({
                guiaSalida: "00046",
                enviosAlmacen: [{ empaqueId: 11, kilosNetos: 60 }, { empaqueId: 12, kilosNetos }],
            })).rejects.toThrow(mensaje);
        }
        expect(create).not.toHaveBeenCalled();
    });
});
