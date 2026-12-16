// src/modules/kpis/kpis.service.ts
import { listarEmpaques } from "../empaque/empaque.service";
import { listarOrdenesTrilla } from "../trilla/trilla.service";
import { prisma } from "../../config/prisma";

export type KpiCosechaItem = {
    id: number;
    fecha: string;
    kilosDia: number;
    kilosTotalesMes: number;
    porcentaje: number;
    mes: string;
    anio: number;
};

export async function obtenerKpisCosechas(): Promise<KpiCosechaItem[]> {
    const cosechas = await prisma.cosecha.findMany({
        orderBy: { fecha: "asc" },
    });

    const totalesPorMes = new Map<string, number>();

    for (const cosecha of cosechas) {
        const fecha = new Date(cosecha.fecha);
        const anio = fecha.getUTCFullYear();
        const mes = fecha.getUTCMonth();
        const clave = `${anio}-${mes}`;

        const actual = totalesPorMes.get(clave) ?? 0;
        totalesPorMes.set(clave, actual + cosecha.kilosCosechados);
    }

    return cosechas.map((cosecha) => {
        const fecha = new Date(cosecha.fecha);
        const anio = fecha.getUTCFullYear();
        const mes = fecha.getUTCMonth();
        const clave = `${anio}-${mes}`;
        const kilosTotalesMes = totalesPorMes.get(clave) ?? 0;

        const porcentaje =
            kilosTotalesMes > 0
                ? Number(
                      ((cosecha.kilosCosechados / kilosTotalesMes) * 100).toFixed(2),
                  )
                : 0;

        return {
            id: cosecha.id,
            fecha: fecha.toISOString(),
            kilosDia: cosecha.kilosCosechados,
            kilosTotalesMes,
            porcentaje,
            mes: fecha.toLocaleString("es-CL", { month: "long", timeZone: "UTC" }),
            anio,
        };
    });
}

function agrupar<T>(filas: T[], clave: (fila: T) => string) {
    const grupos = new Map<string, T[]>();
    for (const fila of filas) {
        const nombre = clave(fila);
        const registros = grupos.get(nombre) ?? [];
        registros.push(fila);
        grupos.set(nombre, registros);
    }
    return Array.from(grupos);
}

function sumar<T>(filas: T[], peso: (fila: T) => number) {
    return Number(filas.reduce((total, fila) => total + peso(fila), 0).toFixed(2));
}

function duracion(inicio: Date | null, fin: Date | null) {
    return inicio && fin && fin >= inicio ? Math.floor((fin.getTime() - inicio.getTime()) / 60000) : null;
}

function promedio(valores: (number | null)[]) {
    const medidos = valores.filter((v): v is number => v != null);
    return medidos.length ? Math.round(sumar(medidos, v => v) / medidos.length) : null;
}

function codigos(aportes: { lote: { codigo: string } }[], principal: { codigo: string } | null) {
    return aportes.length ? aportes.map(a => a.lote.codigo).join(", ") : principal?.codigo ?? null;
}

export async function obtenerKpisTrazabilidad() {
    const [procesos, secados, empaques, ordenes, ventas] = await Promise.all([
        prisma.procesoTrazabilidad.findMany({
            orderBy: { fecha: "desc" },
            include: { Lote: true, procesoLotes: { include: { lote: true } } },
        }),
        prisma.secado.findMany({
            orderBy: { fechaInicio: "desc" },
            include: { lote: true, secadoLotes: { include: { lote: true } } },
        }),
        listarEmpaques(),
        listarOrdenesTrilla(),
        prisma.venta.findMany({ select: { kilosVendidos: true, precioVentaKilo: true } }),
    ]);

    const humedos = procesos.map(p => {
        const antiguo = p.codigo.startsWith("PRO-LEGACY-");
        return {
            id: p.id, codigo: p.codigo, fecha: p.fecha.toISOString().slice(0, 10),
            etapa: p.tipoProceso || p.etapa || "Proceso húmedo",
            oxidacion: duracion(p.inicioOxidacion, p.finOxidacion),
            fermentacion: duracion(p.inicioFermentacion ?? (antiguo ? null : p.fechaInicio),
                p.finFermentacion ?? (antiguo ? null : p.fechaFin))
                ?? (p.duracionHoras > 0 ? Math.round(p.duracionHoras * 60) : null),
            kilosIngresados: p.kilosIngresados, loteCodigo: codigos(p.procesoLotes, p.Lote),
        };
    });
    const porTipoProceso = agrupar(humedos, p => p.etapa).map(([tipo, detalles]) => ({
        tipo, kilos: sumar(detalles, p => p.kilosIngresados), cantidad: detalles.length, detalles,
    }));

    const porPerfilSecado = agrupar(secados, s => s.perfilProceso || "Sin perfil").map(([perfil, filas]) => ({
        perfil, cantidad: filas.length, completados: filas.filter(s => s.fechaFin).length,
        kilosIngresados: sumar(filas, s => s.kilosIngresados),
        detalles: filas.map(s => ({
            id: s.id, codigo: s.codigo ?? `SEC-${s.id}`, fechaInicio: s.fechaInicio, fechaFin: s.fechaFin,
            kilosIngresados: s.kilosIngresados, loteCodigo: codigos(s.secadoLotes, s.lote),
        })),
    }));

    const almacen = empaques.map(e => ({
        id: e.id, codigo: e.codigo || `EMP-${e.id}`, fecha: e.fechaInicio, lote: e.lote.codigo,
        secados: (e.empaqueSecados.length ? e.empaqueSecados.map(v => v.secado) : e.secado ? [e.secado] : [])
            .map(s => [s.codigo ?? `SEC-${s.id}`, s.perfilProceso].filter(Boolean).join(" · ")),
        brutos: e.kilosIngresados, tara: Number((e.kilosIngresados - e.kilosResultantes).toFixed(2)),
        netos: e.kilosResultantes, saldo: e.saldoTrilla,
    }));

    const trillas = ordenes.map(t => {
        const estado = t.estadoManual ?? (t.kilosNetos != null ? "TERMINADO" : t.fechaIngreso ? "EN_PROCESO" : "DESPACHADO");
        const cerrada = estado !== "EN_PROCESO" && t.kilosNetos != null;
        const m = t.metricasRendimiento;
        const desglose = Number((m.exportableKg + m.recuperadoKg + m.restoKg + (t.cascarilla ?? 0)).toFixed(2));
        return {
            id: t.id, codigoTrilla: t.codigoTrilla, fechaDespacho: t.fechaDespacho, fechaIngreso: t.fechaIngreso,
            calidad: t.calidad || "Sin especificar", estado, cerrada,
            guiaSalida: t.guiaSalida ?? t.numeroGuia, guiaPlanta: t.numeroGuiaHayland,
            kilosEnviados: t.kilosEnviados, kilosNetos: t.kilosNetos,
            cascarilla: t.cascarilla, desglose, exportables: m.exportableKg,
            recuperado: m.recuperadoKg, otros: m.restoKg,
            rendimientoCerezaVerde: cerrada ? t.rendimientoCerezaVerde : null,
            kilosCereza: t.kilosCereza,
            lotes: t.lotes.map((l: { codigo: string }) => l.codigo),
            almacenes: t.almacenes.map((a: { empaque: { codigo: string | null }; empaqueId: number; kilosNetos: number }) =>
                `${a.empaque.codigo ?? "EMP-" + a.empaqueId} · ${a.kilosNetos} kg`),
        };
    });
    const porCalidadTrilla = agrupar(trillas, t => t.calidad).map(([calidad, detalles]) => ({
        calidad, cantidad: detalles.length, detalles,
        kilosEnviados: sumar(detalles, t => t.kilosEnviados),
        kilosNetos: sumar(detalles, t => t.cerrada ? t.kilosNetos : 0),
    }));

    const cerradas = trillas.filter(t => t.cerrada);
    const trazables = cerradas.filter(t => t.rendimientoCerezaVerde != null);
    const cereza = sumar(trazables, t => t.kilosCereza);
    const enviadosCierre = sumar(cerradas, t => t.kilosEnviados);
    const totalKilosNetosTrilla = sumar(cerradas, t => t.kilosNetos);
    const resumen = {
        totalIngresadoProcesos: sumar(humedos, p => p.kilosIngresados), totalProcesos: humedos.length,
        oxidacion: promedio(humedos.map(p => p.oxidacion)), fermentacion: promedio(humedos.map(p => p.fermentacion)),
        totalIngresadoSecado: sumar(secados, s => s.kilosIngresados),
        secadosCompletos: secados.filter(s => s.fechaFin).length, totalSecados: secados.length,
        netoAlmacen: sumar(almacen, e => e.netos), saldoAlmacen: sumar(almacen, e => e.saldo),
        totalKilosEnviadosTrilla: sumar(trillas, t => t.kilosEnviados), totalKilosNetosTrilla,
        totalOrdenesTrilla: trillas.length, cerradas: cerradas.length, trazables: trazables.length,
        rendimientoTrilla: enviadosCierre ? Number((100 * totalKilosNetosTrilla / enviadosCierre).toFixed(2)) : null,
        rendimientoCerezaVerde: cereza ? Number((100 * sumar(trazables, t => t.kilosNetos) / cereza).toFixed(2)) : null,
        totalKilosVendidos: sumar(ventas, v => v.kilosVendidos),
        totalIngresosVentas: sumar(ventas, v => v.kilosVendidos * v.precioVentaKilo), totalVentas: ventas.length,
    };
    return { ok: true, data: { resumen, porTipoProceso, porPerfilSecado, almacen, porCalidadTrilla } };
}
