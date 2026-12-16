// src/modules/trilla/trilla.service.ts
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { saldoNetoTrilla } from "../empaque/saldo-empaque";
import type { CrearOrdenTrillaDTO, ActualizarOrdenTrillaDTO } from "./trilla.dto";

function parseOptionalNumber(val: any, fieldName: string): number | null | undefined {
  if (val === undefined) return undefined;
  if (val === null || val === "") return null;
  const num = Number(val);
  if (!Number.isFinite(num)) {
    throw new Error(`El campo '${fieldName}' debe ser un número válido`);
  }
  return num;
}

const loteConCosechas = { include: { cosechaLotes: { select: { kilosUsados: true } } } };
const secadoConOrigen = {
  include: { lote: loteConCosechas, secadoLotes: { include: { lote: loteConCosechas } } },
};

const ordenTrillaIncludeDefault = {
  lotes: true,
  almacenes: {
    include: {
      empaque: {
        include: {
          lote: true,
          secado: secadoConOrigen,
          empaqueSecados: { include: { secado: secadoConOrigen } },
        },
      },
    },
  },
  ordenLotes: {
    include: {
      lote: true,
    },
  },
};

const camposDesglose = [
  "exportable", "exportable2", "exportable3", "exportable4", "recuperado", "malla13",
  "segundaBuena", "segundaMala", "sucioEscojo", "cisco", "descarteMaquina", "cascarilla",
] as const;

function balanceTrilla(valores: Partial<Record<typeof camposDesglose[number], number | null>>, enviados: number) {
  const total = camposDesglose.reduce((suma, campo) => {
    const kg = valores[campo] ?? 0;
    if (!Number.isFinite(kg) || kg < 0 || Math.abs(Math.round(kg * 100) - kg * 100) > 1e-7) {
      throw new ErrorEnvioAlmacen("Los kilos del desglose deben ser positivos o cero, con hasta dos decimales.");
    }
    return suma + Math.round(kg * 100);
  }, 0);
  const pendiente = (Math.round(enviados * 100) - total) / 100;
  if (pendiente < 0) throw new ErrorEnvioAlmacen(`El desglose supera los ${enviados} kg enviados en ${-pendiente} kg.`);
  return { pendiente, netos: total ? (total - Math.round((valores.cascarilla ?? 0) * 100)) / 100 : null };
}

function diaLocal(fecha: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Lima" }).format(fecha);
}

export function enriquecerOrdenTrilla(o: any) {
  const baseKilos = Number(o.kilosNetos ?? o.kilosEnviados ?? 0);
  const exp = [o.exportable, o.exportable2, o.exportable3, o.exportable4]
    .reduce((total, kilos) => total + Number(kilos ?? 0), 0);
  const rec = Number(o.recuperado ?? 0);

  const pctExportable = baseKilos > 0 ? Number(((exp / baseKilos) * 100).toFixed(2)) : 0;
  const pctRecuperado = baseKilos > 0 ? Number(((rec / baseKilos) * 100).toFixed(2)) : 0;

  const otrosSubproductos =
    Number(o.malla13 ?? 0) +
    Number(o.segundaBuena ?? 0) +
    Number(o.segundaMala ?? 0) +
    Number(o.sucioEscojo ?? 0) +
    Number(o.cisco ?? 0) +
    Number(o.descarteMaquina ?? 0);

  const pctResto = baseKilos > 0 ? Number(((otrosSubproductos / baseKilos) * 100).toFixed(2)) : 0;

  const lotesAlmacen = new Map<number, unknown>();
  let trazable = Boolean(o.almacenes?.length);
  const secadosContados = new Set<number>();
  const cereza = new Map<number, number>();
  for (const { empaque, kilosNetos } of o.almacenes ?? []) {
    if (kilosNetos !== empaque.kilosResultantes) trazable = false;
    const secados = empaque.empaqueSecados.length
      ? empaque.empaqueSecados.map((vinculo: any) => vinculo.secado)
      : empaque.secado ? [empaque.secado] : [];
    if (!secados.length) {
      trazable = false;
      lotesAlmacen.set(empaque.lote.id, empaque.lote);
    }
    for (const secado of secados) {
      if (!secado.id || !(secado.kilosIngresados > 0) || secadosContados.has(secado.id)) trazable = false;
      secadosContados.add(secado.id);
      const aportes = secado.secadoLotes.length ? secado.secadoLotes
        : [{ lote: secado.lote, kilosUsados: secado.kilosIngresados }];
      let totalSecado = 0;
      for (const { lote, kilosUsados } of aportes) {
        lotesAlmacen.set(lote.id, lote);
        // Solo atribuimos la porción de cosecha que llegó a este secado.
        const cosechado = (lote.cosechaLotes ?? []).reduce(
          (suma: number, aporte: { kilosUsados: number }) => suma + aporte.kilosUsados, 0,
        );
        const acumulado = (cereza.get(lote.id) ?? 0) + kilosUsados;
        if (!(kilosUsados > 0) || Math.round(cosechado * 100) !== Math.round(lote.kilosIniciales * 100)
          || Math.round(acumulado * 100) > Math.round(cosechado * 100)) trazable = false;
        cereza.set(lote.id, acumulado);
        totalSecado += kilosUsados;
      }
      if (Math.round(totalSecado * 100) !== Math.round(secado.kilosIngresados * 100)) trazable = false;
    }
  }

  const kilosCereza = trazable ? Number([...cereza.values()].reduce((a, b) => a + b, 0).toFixed(2)) : null;
  const completo = Math.round(camposDesglose.reduce((suma, campo) => suma + Number(o[campo] ?? 0), 0) * 100)
    === Math.round(o.kilosEnviados * 100);
  return {
    ...o,
    kilosCereza,
    rendimientoCerezaVerde: kilosCereza && completo && o.kilosNetos != null
      ? Number((100 * o.kilosNetos / kilosCereza).toFixed(2)) : null,
    ...(lotesAlmacen.size && { lotes: [...lotesAlmacen.values()] }),
    metricasRendimiento: {
      baseKilos,
      exportableKg: exp,
      exportablePct: pctExportable,
      recuperadoKg: rec,
      recuperadoPct: pctRecuperado,
      restoKg: Number(otrosSubproductos.toFixed(2)),
      restoPct: pctResto,
    },
  };
}

export async function listarOrdenesTrilla() {
  const ordenes = await prisma.ordenTrilla.findMany({
    include: ordenTrillaIncludeDefault,
    orderBy: {
      createdAt: "desc",
    },
  });
  return ordenes.map(enriquecerOrdenTrilla);
}

export async function obtenerOrdenTrillaPorId(id: string) {
  const orden = await prisma.ordenTrilla.findUnique({
    where: { id },
    include: ordenTrillaIncludeDefault,
  });
  return orden ? enriquecerOrdenTrilla(orden) : null;
}

export class ErrorEnvioAlmacen extends Error {
  constructor(mensaje: string, public readonly estado = 400) {
    super(mensaje);
  }
}

function validarDespacho(valor: string | Date = new Date()) {
  const soloDia = typeof valor === "string" && /^\d{4}-\d{2}-\d{2}$/.test(valor);
  const fecha = new Date(soloDia ? valor + "T00:00:00-05:00" : valor);
  if (!Number.isFinite(fecha.getTime()) || (soloDia && diaLocal(fecha) !== valor)) {
    throw new ErrorEnvioAlmacen("Indica una fecha de despacho válida.");
  }
  if (fecha.getTime() > Date.now()) throw new ErrorEnvioAlmacen("El despacho no puede ser futuro.");
  return fecha;
}

export async function crearOrdenTrilla(data: CrearOrdenTrillaDTO) {
  const fechaDespacho = validarDespacho(data.fechaDespacho);
  const envios = data.enviosAlmacen;
  if (envios !== undefined && (!Array.isArray(envios) || !envios.length || envios.some((envio) =>
    !envio || !Number.isSafeInteger(envio.empaqueId) || envio.empaqueId <= 0
  ))) {
    throw new ErrorEnvioAlmacen("Selecciona al menos un registro válido de Almacén Pergamino.");
  }
  const empaqueIds = envios?.map(({ empaqueId }) => empaqueId) ?? data.empaqueIds;
  const kilosEnviados = Number(data.kilosEnviados);
  if (empaqueIds === undefined && (!Number.isFinite(kilosEnviados) || kilosEnviados <= 0)) {
    throw new Error("Los kilos enviados deben ser un número mayor a cero");
  }

  const loteIds = Array.isArray(data.loteIds)
    ? data.loteIds.map((id) => Number(id)).filter((id) => !Number.isNaN(id))
    : [];

  if (empaqueIds === undefined && data.empaqueId === undefined && loteIds.length === 0) {
    throw new Error("Debe seleccionar al menos un lote de origen válido");
  }

  const uniqueId = randomUUID().replace(/-/g, "").substring(0, 8).toUpperCase();
  const codigoTrilla = data.codigoTrilla?.trim() || `TEMP-${uniqueId}`;
  const numeroGuia =
    data.numeroGuia !== undefined && data.numeroGuia !== null
      ? String(data.numeroGuia).trim() || null
      : null;

  const exportable = parseOptionalNumber(data.exportable, "exportable") ?? null;
  const recuperado = parseOptionalNumber(data.recuperado, "recuperado") ?? null;
  const malla13 = parseOptionalNumber(data.malla13, "malla13") ?? null;
  const segundaBuena = parseOptionalNumber(data.segundaBuena, "segundaBuena") ?? null;
  const segundaMala = parseOptionalNumber(data.segundaMala, "segundaMala") ?? null;
  const sucioEscojo = parseOptionalNumber(data.sucioEscojo, "sucioEscojo") ?? null;
  const cisco = parseOptionalNumber(data.cisco, "cisco") ?? null;
  const descarteMaquina =
    parseOptionalNumber(data.descarteMaquina, "descarteMaquina") ?? null;
  const cascarilla = parseOptionalNumber(data.cascarilla, "cascarilla") ?? null;

  const desglose = { exportable, recuperado, malla13, segundaBuena, segundaMala, sucioEscojo, cisco, descarteMaquina, cascarilla };
  const tieneDescuentosManuales =
    Array.isArray(data.descuentosPorLote) && data.descuentosPorLote.length > 0;

  const creada = await prisma.$transaction(async (tx) => {
    if (empaqueIds !== undefined) {
      const ids = empaqueIds;
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
          ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
        throw new ErrorEnvioAlmacen("Selecciona registros de almacén válidos y sin repetir.");
      }
      const guiaSalida = typeof data.guiaSalida === "string" ? data.guiaSalida.trim() : "";
      if (!guiaSalida) throw new ErrorEnvioAlmacen("Ingrese la guía de salida.");

      const registros = await tx.empaque.findMany({
        where: { id: { in: ids } },
        select: {
          id: true, codigo: true, kilosResultantes: true,
          ordenesTrilla: { select: { kilosEnviados: true } },
          enviosTrilla: { select: { kilosNetos: true } },
        },
      });
      if (registros.length !== ids.length) {
        throw new ErrorEnvioAlmacen("Uno o más registros de almacén ya no están disponibles. Revisa la selección.", 409);
      }

      const cantidades = new Map(envios?.map(({ empaqueId, kilosNetos }) => [empaqueId, kilosNetos]));
      const almacenes = registros.map((registro) => {
        const codigo = registro.codigo ?? `EMP-${registro.id}`;
        const saldo = saldoNetoTrilla(registro);
        if (saldo <= 0) {
          throw new ErrorEnvioAlmacen(`El registro ${codigo} ya no tiene saldo. Retíralo del envío.`, 409);
        }
        const kilos = envios ? cantidades.get(registro.id) : saldo;
        if (typeof kilos !== "number" || !Number.isFinite(kilos) || kilos < 0.01 ||
            Math.abs(kilos * 100 - Math.round(kilos * 100)) > 0.000001) {
          throw new ErrorEnvioAlmacen(`Ingresa una cantidad mayor a cero, con hasta dos decimales, para ${codigo}.`);
        }
        const kilosNetos = Math.round(kilos * 100) / 100;
        if (kilosNetos > saldo) {
          throw new ErrorEnvioAlmacen(
            `${codigo} tiene ${saldo.toLocaleString("es-CL")} kg netos disponibles. Ajusta la cantidad para continuar.`,
            409,
          );
        }
        return { empaqueId: registro.id, kilosNetos };
      });
      const total = Number(almacenes.reduce((suma, registro) => suma + registro.kilosNetos, 0).toFixed(2));
      const orden = await tx.ordenTrilla.create({
        data: {
          codigoTrilla, guiaSalida, kilosEnviados: total,
          ...desglose, kilosNetos: balanceTrilla(desglose, total).netos,
          fechaDespacho,
          estadoManual: "EN_PROCESO",
          almacenes: { createMany: { data: almacenes } },
        },
      });
      return orden;
    }
    if (data.empaqueId !== undefined) {
      if (!Number.isSafeInteger(data.empaqueId) || data.empaqueId <= 0) {
        throw new Error("Seleccione un registro válido de Almacén Pergamino");
      }
      const empaque = await tx.empaque.findUnique({
        where: { id: data.empaqueId },
        include: {
          ordenesTrilla: { select: { kilosEnviados: true } },
          enviosTrilla: { select: { kilosNetos: true } },
          secado: { include: { secadoLotes: true } },
          empaqueSecados: { include: { secado: { include: { secadoLotes: true } } } },
        },
      });
      if (!empaque) throw new Error("No se encontró el registro de Almacén Pergamino");
      const disponibles = saldoNetoTrilla(empaque);
      if (kilosEnviados > disponibles) {
        throw new Error(`El registro de Almacén Pergamino tiene ${disponibles} kg disponibles`);
      }
      const secados = empaque.empaqueSecados.length
        ? empaque.empaqueSecados.map(({ secado }) => secado)
        : empaque.secado ? [empaque.secado] : [];
      const origenes = secados.flatMap((secado) =>
        secado.secadoLotes.length ? secado.secadoLotes.map(({ loteId }) => loteId) : [secado.loteId],
      );
      const ids = [...new Set(origenes.length ? origenes : [empaque.loteId])];
      const orden = await tx.ordenTrilla.create({
        data: {
          empaqueId: empaque.id,
          codigoTrilla,
          numeroGuia,
          kilosEnviados,
          fechaDespacho,
          sacosEnviados: data.sacosEnviados ?? null,
          estadoManual: "EN_PROCESO",
          ...desglose, kilosNetos: balanceTrilla(desglose, kilosEnviados).netos,
          lotes: { connect: ids.map((id) => ({ id })) },
        },
        include: ordenTrillaIncludeDefault,
      });
      return enriquecerOrdenTrilla(orden);
    }
    // 1. Obtener y validar lotes de origen
    const lotes = await tx.lote.findMany({
      where: {
        id: { in: loteIds },
      },
    });

    if (lotes.length !== loteIds.length) {
      throw new Error("Uno o más lotes seleccionados no existen");
    }

    const lotesInactivos = lotes.filter((l) => !l.activo);
    if (lotesInactivos.length > 0) {
      throw new Error(`El lote ${lotesInactivos[0].codigo} se encuentra inactivo`);
    }

    // Calcular total disponible en los lotes seleccionados
    const totalDisponible = lotes.reduce((acc, l) => {
      const disp = Number(l.kilosActuales ?? l.kilosIniciales ?? 0);
      return acc + (Number.isFinite(disp) ? disp : 0);
    }, 0);

    if (kilosEnviados > totalDisponible) {
      throw new Error(
        `Los kilos enviados (${kilosEnviados} kg) superan los kilos disponibles en los lotes seleccionados (${totalDisponible} kg)`,
      );
    }

    // 2. Crear orden de trilla con subproductos y guía
    const orden = await tx.ordenTrilla.create({
      data: {
        codigoTrilla,
        numeroGuia,
        kilosEnviados,
        sacosEnviados: data.sacosEnviados != null ? Number(data.sacosEnviados) : null,
        fechaDespacho,
        ...desglose, kilosNetos: balanceTrilla(desglose, kilosEnviados).netos,
        lotes: {
          connect: loteIds.map((id) => ({ id })),
        },
      },
      include: ordenTrillaIncludeDefault,
    });

    // 3. Descontar kilos: Manual vs Automático
    if (tieneDescuentosManuales) {
      // DESCUENTO MANUAL: usar exactamente lo que el usuario especificó por lote
      for (const desc of data.descuentosPorLote!) {
        const lote = lotes.find((l) => l.id === Number(desc.loteId));
        if (!lote) continue;

        const disponible = Number(lote.kilosActuales ?? lote.kilosIniciales ?? 0);
        const aDescontar = Number(desc.kilosDescontados);

        if (aDescontar > disponible) {
          throw new Error(
            `El descuento manual para el lote ${lote.codigo} (${aDescontar} kg) supera su saldo disponible (${disponible} kg)`
          );
        }

        const nuevoSaldo = Math.max(0, Number((disponible - aDescontar).toFixed(2)));
        const nuevoEstado = nuevoSaldo === 0 ? "CERRADO" : "EN_PROCESO";

        await tx.lote.update({
          where: { id: lote.id },
          data: {
            kilosActuales: nuevoSaldo,
            estado: nuevoEstado,
          },
        });

        await tx.ordenTrillaLote.create({
          data: {
            ordenTrillaId: orden.id,
            loteId: lote.id,
            kilosDescontados: aDescontar,
            sacos: desc.sacos != null ? Number(desc.sacos) : null,
          },
        });
      }
    } else {
      // DESCUENTO AUTOMÁTICO (greedy): fallback secuencial si no viene desglose manual
      let restantePorDescontar = kilosEnviados;
      for (const lote of lotes) {
        const disponible = Number(lote.kilosActuales ?? lote.kilosIniciales ?? 0);
        const aDescontar = Math.min(disponible, restantePorDescontar);
        const nuevoSaldo = Math.max(0, Number((disponible - aDescontar).toFixed(2)));
        const nuevoEstado = nuevoSaldo === 0 ? "CERRADO" : "EN_PROCESO";

        await tx.lote.update({
          where: { id: lote.id },
          data: {
            kilosActuales: nuevoSaldo,
            estado: nuevoEstado,
          },
        });

        if (aDescontar > 0) {
          await tx.ordenTrillaLote.create({
            data: {
              ordenTrillaId: orden.id,
              loteId: lote.id,
              kilosDescontados: aDescontar,
            },
          });
        }

        restantePorDescontar -= aDescontar;
      }
    }

    const ordenCompleta = await tx.ordenTrilla.findUnique({
      where: { id: orden.id },
      include: ordenTrillaIncludeDefault,
    });

    return enriquecerOrdenTrilla(ordenCompleta);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 20_000 });

  if (empaqueIds === undefined) return creada;

  // La orden ya está confirmada. Un fallo al cargar su detalle no debe provocar otro envío.
  try {
    return (await obtenerOrdenTrillaPorId(creada.id)) ?? creada;
  } catch (error) {
    console.error("No se pudo cargar el detalle de la orden de trilla creada", creada.id, error);
    return creada;
  }
}

export async function actualizarOrdenTrilla(id: string, data: ActualizarOrdenTrillaDTO) {
  const ordenExistente = await prisma.ordenTrilla.findUnique({
    where: { id },
    include: { _count: { select: { almacenes: true } } },
  });

  if (!ordenExistente) {
    throw new Error("Orden de trilla no encontrada");
  }

  if ((ordenExistente.empaqueId != null || ordenExistente._count.almacenes > 0) &&
      ((data.kilosEnviados !== undefined && data.kilosEnviados !== ordenExistente.kilosEnviados) || data.loteIds !== undefined)) {
    throw new Error("Los kilos enviados y lotes de una orden vinculada se definen al crearla");
  }
  const updateData: Prisma.OrdenTrillaUpdateInput = {};
  if (data.estadoManual !== undefined) {
    if (!["EN_PROCESO", "TERMINADO", "DESPACHADO"].includes(data.estadoManual)) {
      throw new Error("Estado de trilla inválido");
    }
    updateData.estadoManual = data.estadoManual;
  }
  if (data.numeroGuiaHayland !== undefined) {
    updateData.numeroGuiaHayland = String(data.numeroGuiaHayland ?? "").trim() || null;
  }
  const estado = data.estadoManual ?? ordenExistente.estadoManual;
  const cerrar = estado === "TERMINADO" || estado === "DESPACHADO";
  const codigo = (data.codigoTrilla ?? ordenExistente.codigoTrilla)?.trim();
  if (cerrar && (!codigo || /^TEMP-/i.test(codigo))) throw new Error("Ingresa el código definitivo de trilla para finalizar.");
  if (cerrar && !(updateData.numeroGuiaHayland === undefined ? ordenExistente.numeroGuiaHayland : updateData.numeroGuiaHayland)) {
    throw new Error("Ingresa la guía de recepción de planta de proceso para finalizar.");
  }
  const despacho = data.fechaDespacho === undefined ? ordenExistente.fechaDespacho : validarDespacho(data.fechaDespacho);
  let recepcion = ordenExistente.fechaIngreso;
  if (data.fechaIngreso !== undefined) {
    const dia = data.fechaIngreso instanceof Date ? diaLocal(data.fechaIngreso) : data.fechaIngreso;
    recepcion = dia === null ? null : new Date(`${dia}T12:00:00.000Z`);
    if (recepcion && (!Number.isFinite(recepcion.getTime()) || diaLocal(recepcion) !== dia)) {
      throw new Error("Selecciona una fecha de recepción válida.");
    }
    if (!recepcion || !ordenExistente.fechaIngreso || diaLocal(ordenExistente.fechaIngreso) !== dia) {
      updateData.fechaIngreso = recepcion;
    }
  }
  if (cerrar && !recepcion) throw new Error("Selecciona la fecha de recepción para finalizar.");
  if (recepcion && (diaLocal(recepcion) < diaLocal(despacho) || diaLocal(recepcion) > diaLocal(new Date()))) {
    throw new Error("La fecha de recepción debe estar entre el día del despacho y hoy.");
  }

  if (data.codigoTrilla !== undefined) {
    updateData.codigoTrilla = data.codigoTrilla.trim();
  }
  if (data.numeroGuia !== undefined) {
    updateData.numeroGuia = data.numeroGuia ? data.numeroGuia.trim() : null;
  }
  if (data.fechaDespacho !== undefined) {
    updateData.fechaDespacho = despacho;
  }
  if (data.calidad !== undefined) {
    updateData.calidad = data.calidad ? data.calidad.trim() : null;
  }
  if (data.tipoSaco !== undefined) {
    updateData.tipoSaco = data.tipoSaco ? data.tipoSaco.trim() : null;
  }
  if (data.sacosEnviados !== undefined) {
    updateData.sacosEnviados = data.sacosEnviados != null ? Number(data.sacosEnviados) : null;
  }
  if (data.kilosEnviados !== undefined) {
    const kEnviados = Number(data.kilosEnviados);
    if (!Number.isFinite(kEnviados) || kEnviados <= 0) {
      throw new Error("El campo kilosEnviados debe ser un número mayor a cero");
    }
    updateData.kilosEnviados = kEnviados;
  }
  const valores = { ...ordenExistente };
  let cambiaDesglose = false;
  for (const campo of camposDesglose) {
    const valor = parseOptionalNumber(data[campo], campo);
    if (valor !== undefined) {
      cambiaDesglose ||= valor !== ordenExistente[campo];
      updateData[campo] = valores[campo] = valor;
    }
  }
  const enviados = Number(data.kilosEnviados ?? ordenExistente.kilosEnviados);
  const { pendiente, netos } = balanceTrilla(valores, enviados);
  if (cerrar && pendiente > 0) throw new Error(`Faltan ${pendiente} kg por distribuir para finalizar la orden.`);
  if (data.kilosNetos !== undefined && data.kilosNetos !== netos) {
    throw new Error("Los kilos netos se calculan automáticamente a partir del desglose sin cascarilla.");
  }
  if (cambiaDesglose || cerrar || data.kilosNetos !== undefined || (netos != null && camposDesglose.some((campo) => data[campo] !== undefined))) updateData.kilosNetos = netos;
  else if (Number(ordenExistente.kilosNetos) > enviados) throw new Error(`Los kilos netos resultantes no pueden superar los ${enviados} kg enviados.`);
  if (data.loteIds !== undefined) {
    const loteIds = Array.isArray(data.loteIds) ? data.loteIds.map((lId) => Number(lId)) : [];
    updateData.lotes = {
      set: loteIds.map((lId) => ({ id: lId })),
    };
  }

  const actualizada = await prisma.ordenTrilla.update({
    where: {
      id,
      updatedAt: ordenExistente.updatedAt,
    },
    data: updateData,
    include: ordenTrillaIncludeDefault,
  });

  return enriquecerOrdenTrilla(actualizada);
}

export async function eliminarOrdenTrilla(
  id: string,
) {
  const orden =
    await prisma.ordenTrilla.findUnique({
      where: {
        id,
      },

      select: {
        id: true,
      },
    });

  if (!orden) {
    throw new Error(
      "Orden de trilla no encontrada",
    );
  }

  const ventasAsociadas =
    await prisma.venta.count({
      where: {
        ordenTrillaId:
          id,
      },
    });

  if (ventasAsociadas > 0) {
    throw new Error(
      `No se puede eliminar esta orden de trilla porque tiene ${ventasAsociadas} venta${ventasAsociadas === 1
        ? ""
        : "s"
      } asociada${ventasAsociadas === 1
        ? ""
        : "s"
      }.`,
    );
  }

  return prisma.ordenTrilla.delete({
    where: {
      id,
    },
  });
}