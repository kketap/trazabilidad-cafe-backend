import * as XLSX from "xlsx";
import { prisma } from "../../config/prisma";
import { confirmarCargaMasivaCosechas, previewCargaMasivaCosechas } from "./cosechas.service";

jest.mock("../../config/prisma", () => ({
    prisma: {
        trabajador: { findMany: jest.fn() },
        lote: { findMany: jest.fn() },
        loteFisico: { findMany: jest.fn() },
        $transaction: jest.fn(),
    },
}));

it("reconoce lotes numéricos, conserva los ceros de Excel e importa Raspa", async () => {
    const hoja = XLSX.utils.aoa_to_sheet([
        ["FECHA_COSECHA", "TIPO_COSECHA", "IDENTIFICADOR_TRABAJADOR",
            "KILOS_RECOLECTADOS", "CODIGOS_LOTES", "TOTAL_HECTAREAS", "VARIETAL"],
        ["2026-11-09", "Raspa", "AB-01", 40, 12, 1, "Caturra"],
        ["2026-11-09", "Raspa", "AB-01", 20, 12, 1, "Caturra"],
    ]);
    hoja.E2.z = "0000";
    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, hoja, "Cosechas");
    (prisma.trabajador.findMany as jest.Mock).mockResolvedValue([
        { id: 1, dni: "AB-01", nombres: "Trabajador QA" },
    ]);
    (prisma.lote.findMany as jest.Mock).mockResolvedValue([
        { id: 1, codigo: "0012" },
        { id: 2, codigo: "12" },
    ]);

    (prisma.loteFisico.findMany as jest.Mock).mockResolvedValue([]);

    const resultado = await previewCargaMasivaCosechas(XLSX.write(libro, { type: "buffer", bookType: "xlsx" }));

    expect(resultado.filas.map((fila) => [fila.codigosLotes, fila.tipoCosecha, fila.esValida]))
        .toEqual([[["0012"], "raspa", true], [["12"], "raspa", true]]);
});

it("resuelve el código interno con DNI vacío y guarda los lotes físicos del archivo", async () => {
    const hoja = XLSX.utils.aoa_to_sheet([
        ["FECHA_COSECHA", "TIPO_COSECHA", "CODIGO_INTERNO", "IDENTIFICADOR_TRABAJADOR",
            "KILOS_RECOLECTADOS", "CODIGOS_LOTES", "TOTAL_HECTAREAS", "VARIETAL"],
        ["2026-04-13", "Selectivo", "INT-01", "Persona de prueba", 104, "FSC-15, FSC-21", 0.5, "Catimor"],
    ]);
    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, hoja, "ERP por cosecha");
    (prisma.trabajador.findMany as jest.Mock).mockResolvedValue([
        { id: 1, dni: null, codigoInterno: "INT-01", nombres: "Persona de prueba" },
    ]);
    (prisma.lote.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.loteFisico.findMany as jest.Mock).mockResolvedValue([
        { id: 15, codigo: "FSC-15" }, { id: 21, codigo: "FSC-21" },
    ]);

    const preview = await previewCargaMasivaCosechas(XLSX.write(libro, { type: "buffer", bookType: "xlsx" }));
    expect(preview.filas[0]).toMatchObject({ trabajadorCodigoInterno: "INT-01", esValida: true });
    expect(preview.resumen).toMatchObject({ filasValidas: 1, totalKilos: 104 });

    const buscarCosechas = jest.fn().mockResolvedValue([]);
    const crearCosecha = jest.fn().mockResolvedValue({ id: 2 });
    (prisma.$transaction as jest.Mock).mockImplementation((operacion) => operacion({
        cosecha: { findMany: buscarCosechas, create: crearCosecha },
    }));

    await expect(confirmarCargaMasivaCosechas(preview.filas)).resolves.toMatchObject({ totalGruposCreados: 1 });
    expect(crearCosecha).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
            lotesFisicos: { createMany: { data: [{ loteFisicoId: 15 }, { loteFisicoId: 21 }] } },
            CosechaTrabajador: { createMany: { data: [{ trabajadorId: 1, kilosAsignados: 104 }] } },
        }),
    }));
    expect(crearCosecha.mock.calls[0][0].data).not.toHaveProperty("cosechaLotes");

    buscarCosechas.mockResolvedValue([{
        id: 2,
        lotesFisicos: [{ loteFisicoId: 15 }, { loteFisicoId: 21 }],
        cosechaLotes: [],
        CosechaTrabajador: [{ trabajadorId: 1, kilosAsignados: 104 }],
    }]);
    await expect(confirmarCargaMasivaCosechas(preview.filas)).rejects.toThrow("ya está registrada como COS-002");
    expect(crearCosecha).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });

    buscarCosechas.mockResolvedValue([{
        id: 2,
        lotesFisicos: [{ loteFisicoId: 15 }, { loteFisicoId: 21 }],
        cosechaLotes: [],
        CosechaTrabajador: [{ trabajadorId: 99, kilosAsignados: 104 }],
    }]);
    await expect(confirmarCargaMasivaCosechas(preview.filas)).resolves.toMatchObject({ totalGruposCreados: 1 });
    expect(crearCosecha).toHaveBeenCalledTimes(2);
});
