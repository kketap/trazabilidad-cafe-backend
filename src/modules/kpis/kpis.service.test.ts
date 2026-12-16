import { prisma } from "../../config/prisma";
import { obtenerReporteCosechas } from "../cosechas/cosechas.service";
import { obtenerKpisTrazabilidad } from "./kpis.service";

jest.mock("../../config/prisma", () => ({
    prisma: Object.fromEntries(["cosecha", "procesoTrazabilidad", "secado", "empaque", "ordenTrilla", "venta"]
        .map(nombre => [nombre, { findMany: jest.fn().mockResolvedValue([]) }])),
}));

const fecha = new Date("2026-04-01T00:00:00Z");
const lote = { id: 1, codigo: "CONV-001", kilosIniciales: 500, cosechaLotes: [{ kilosUsados: 500 }] };

it("agrupa cosechas del mismo día y respeta aportes y lotes físicos", async () => {
    const cosecha = {
        fecha, kilosCosechados: 300, tipoCosecha: "raspa",
        lotesFisicos: [{ loteFisico: { codigo: "FSC-15", fundo: { codigo: "FSC" } } }],
        cosechaLotes: [{ lote, loteId: 1, kilosUsados: 250 }],
        CosechaTrabajador: [{ trabajadorId: 4, Trabajador: { id: 4, nombres: "QA" }, kilosAsignados: null }],
    };
    (prisma.cosecha.findMany as jest.Mock).mockResolvedValue([{ ...cosecha, id: 1 }, { ...cosecha, id: 2 }]);
    const reporte = await obtenerReporteCosechas();
    expect(reporte.porDia[0]).toMatchObject({ fecha: "2026-04-01", kilos: 600, cantidadRegistros: 2 });
    expect(reporte.porDia[0].detalles[0].lotes[0].codigo).toBe("FSC-15");
    expect(reporte.porLote[0].kilos).toBe(500);
    expect(reporte.porTrabajador).toEqual([]);
});

it("separa stock, envíos parciales, kilos cerrados y rendimiento de cereza", async () => {
    (prisma.venta.findMany as jest.Mock).mockResolvedValue([{ kilosVendidos: 3, precioVentaKilo: 2.15 }]);
    const secado = { id: 1, lote, codigo: "SEC-001", fechaFin: fecha, kilosIngresados: 500, secadoLotes: [] };
    const empaque = { id: 1, lote, secado, empaqueSecados: [], kilosIngresados: 152, kilosResultantes: 150,
        ordenesTrilla: [], enviosTrilla: [{ kilosNetos: 150 }] };
    (prisma.secado.findMany as jest.Mock).mockResolvedValue([secado]);
    (prisma.empaque.findMany as jest.Mock).mockResolvedValue([empaque, { ...empaque, id: 2, enviosTrilla: [{ kilosNetos: 50 }] }]);
    (prisma.ordenTrilla.findMany as jest.Mock).mockResolvedValue([
        { estadoManual: "TERMINADO", kilosNetos: 110, kilosEnviados: 150, exportable: 100, exportable2: 10,
            cascarilla: 40, almacenes: [{ empaque, kilosNetos: 150 }] },
        { estadoManual: "EN_PROCESO", kilosNetos: 20, kilosEnviados: 50, exportable: 20,
            almacenes: [{ empaque, kilosNetos: 50 }] },
    ]);
    (prisma.procesoTrazabilidad.findMany as jest.Mock).mockResolvedValue([
        { codigo: "P", fecha, inicioOxidacion: fecha, finOxidacion: new Date(+fecha + 3600000), kilosIngresados: 500,
            procesoLotes: [{ lote }, { lote: { codigo: "ESC-002" } }] },
    ]);
    const { data } = await obtenerKpisTrazabilidad();
    expect(data.resumen).toMatchObject({ totalIngresosVentas: 6.45, netoAlmacen: 300, saldoAlmacen: 100, totalKilosEnviadosTrilla: 200,
        totalKilosNetosTrilla: 110, rendimientoTrilla: 73.33, rendimientoCerezaVerde: 22,
        oxidacion: 60, fermentacion: null, secadosCompletos: 1 });
    expect(data.porTipoProceso[0].detalles[0].loteCodigo).toBe("CONV-001, ESC-002");
    expect(data.porCalidadTrilla[0].detalles[0]).toMatchObject({ desglose: 150, exportables: 110, lotes: ["CONV-001"] });
});
