import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  handleCertificadoComprado,
  handleCertificadoRetirado,
  handlePagoAcreditado,
  handleTransformacionRegistrada,
} from "../src/indexer/handlers/mercadoCertificados.js";
import { handleEntregaRegistrada, handleEnvioDeclarado } from "../src/indexer/handlers/tokenCustodia.js";
import { contenidoCanonico, informeRefDe } from "../src/lib/declaraciones.js";
import {
  contratosFalsos,
  crearComprador,
  crearCuenta,
  crearSeparador,
  crearTransformador,
  hashAleatorio,
  logDeEvento,
  prisma,
  proveedorFalso,
  usarBaseLimpia,
  walletAleatoria,
} from "./helpers.js";

usarBaseLimpia();

// Contrato del mercado falso para una emision: 10 000 kg aceptados en origen (en gramos),
// 9 506 kg transformados, un separador, un acopio y el transformador como eslabones.
function mercadoDeEmision(datos: { separador: string; acopio: string; transformador: string }) {
  return {
    emisiones: async () => ({
      kgTransformadosOriginal: BigInt(9_506),
      kgDisponiblesPrimario: BigInt(9_506),
      pesoAceptadoOrigenTotal: BigInt(10_000_000),
      precioUSDTporKg: BigInt(1_000_000),
    }),
    separadoresDeEmision: async () => [datos.separador],
    aporteKgDeEmision: async () => BigInt(10_000_000),
    eslabonesDeEmision: async () => [datos.acopio, datos.transformador],
    mermaKgDeEmision: async (_id: bigint, direccion: string) =>
      direccion === datos.acopio ? BigInt(200_000) : BigInt(294_000),
  };
}

// args de TransformacionRegistrada, en el orden del ABI: emisionId, transformador, material,
// loteIdsConsumidos, loteConsolidadoId, pesoConsumidoTotal, kgTransformados, mermaTransformador,
// precioUSDTporKg.
function argsTransformacion(transformador: string) {
  return [BigInt(1), transformador, BigInt(0), [BigInt(1)], BigInt(1), BigInt(9_800_000), BigInt(9_506), BigInt(294_000), BigInt(1_000_000)];
}

describe("handleTransformacionRegistrada", () => {
  // Regresion 2026-11-25: el transformador figura como eslabon de su propia emision pero no es
  // un Intermediario. Una FK emision_eslabones -> intermediarios rechazaba la fila y trababa el
  // indexer entero en produccion.
  it("guarda como eslabones al acopio y al transformador, aunque ninguno sea Intermediario registrado", async () => {
    const separador = walletAleatoria();
    const acopio = walletAleatoria();
    const transformador = walletAleatoria();
    await crearSeparador(separador);
    await crearTransformador(transformador);
    const contratos = contratosFalsos({ mercado: mercadoDeEmision({ separador, acopio, transformador }) });

    await handleTransformacionRegistrada(prisma, contratos, logDeEvento(argsTransformacion(transformador)));

    const eslabones = await prisma.emisionEslabon.findMany({ orderBy: { id: "asc" } });
    assert.deepEqual(
      eslabones.map((e) => [e.direccion, e.mermaKg.toString()]),
      [
        [acopio, "200000"],
        [transformador, "294000"],
      ],
    );
    const aportes = await prisma.emisionAporte.findMany();
    assert.deepEqual(aportes.map((a) => [a.separadorWallet, a.kgAportado.toString()]), [[separador, "10000000"]]);
  });

  // Regresion: la merma del transformador se guardaba como pesoConsumido(g) - kgTransformados,
  // mezclando gramos con kilos (9 790 494 en vez de 294 000).
  it("guarda la merma del transformador en gramos, tal como la emite el contrato", async () => {
    const separador = walletAleatoria();
    const transformador = walletAleatoria();
    await crearSeparador(separador);
    await crearTransformador(transformador);
    const contratos = contratosFalsos({ mercado: mercadoDeEmision({ separador, acopio: walletAleatoria(), transformador }) });

    await handleTransformacionRegistrada(prisma, contratos, logDeEvento(argsTransformacion(transformador)));

    const emision = await prisma.emision.findUniqueOrThrow({ where: { id: BigInt(1) } });
    assert.equal(emision.mermaTransformador.toString(), "294000");
    assert.equal(emision.kgTransformadosOriginal.toString(), "9506");
    assert.equal(emision.pesoConsumidoTotal.toString(), "9800000");
  });

  it("procesar el mismo evento dos veces no duplica filas", async () => {
    const separador = walletAleatoria();
    const transformador = walletAleatoria();
    await crearSeparador(separador);
    await crearTransformador(transformador);
    const contratos = contratosFalsos({ mercado: mercadoDeEmision({ separador, acopio: walletAleatoria(), transformador }) });
    const log = logDeEvento(argsTransformacion(transformador));

    await handleTransformacionRegistrada(prisma, contratos, log);
    await handleTransformacionRegistrada(prisma, contratos, log);

    assert.equal(await prisma.emision.count(), 1);
    assert.equal(await prisma.emisionAporte.count(), 1);
    assert.equal(await prisma.emisionEslabon.count(), 2);
  });
});

describe("handleEntregaRegistrada", () => {
  // Regresion: entrega directa del separador al transformador (sin intermediarios). La FK
  // entregas.receptorWallet -> intermediarios la rechazaba.
  it("acepta una entrega cuyo receptor es un transformador", async () => {
    const separador = walletAleatoria();
    const transformador = walletAleatoria();
    await crearSeparador(separador);
    await crearTransformador(transformador);
    const contratos = contratosFalsos({
      custodia: {
        lotes: async () => ({
          material: BigInt(0),
          varianteId: BigInt(0),
          custodioActual: transformador,
          pesoActual: BigInt(10_000_000),
          pesoAceptadoOrigen: BigInt(10_000_000),
          activo: true,
        }),
      },
    });
    const log = logDeEvento([BigInt(7), separador, transformador, BigInt(0), BigInt(0), BigInt(10_000_000), BigInt(0), BigInt(350_000)]);

    await handleEntregaRegistrada(prisma, contratos, log);
    await handleEntregaRegistrada(prisma, contratos, log);

    const entregas = await prisma.entrega.findMany();
    assert.equal(entregas.length, 1);
    assert.equal(entregas[0].receptorWallet, transformador);
    assert.equal(entregas[0].pesoGramos.toString(), "10000000");
    const lote = await prisma.lote.findUniqueOrThrow({ where: { id: BigInt(7) } });
    assert.equal(lote.custodioActual, transformador);
  });
});

describe("handleEnvioDeclarado", () => {
  // Si el indexer se corta despues de aplicar el evento pero antes de marcarlo procesado, al
  // reiniciar lo vuelve a aplicar: no debe quedar un traspaso duplicado.
  it("reprocesar el mismo evento no duplica el traspaso", async () => {
    const separador = walletAleatoria();
    const acopio = walletAleatoria();
    const transformador = walletAleatoria();
    await crearSeparador(separador);
    await prisma.lote.create({
      data: {
        id: BigInt(3),
        material: "Plastico",
        varianteId: 0,
        custodioActual: acopio,
        pesoActual: "1000",
        pesoAceptadoOrigen: "1000",
        blockNumberCreado: BigInt(1),
        txHashCreado: hashAleatorio(),
      },
    });
    const log = logDeEvento([BigInt(3), acopio, transformador, BigInt(1_000), BigInt(500_000)]);

    await handleEnvioDeclarado(prisma, log);
    await handleEnvioDeclarado(prisma, log);

    assert.equal(await prisma.traspaso.count(), 1);
  });
});

describe("handleCertificadoComprado y handlePagoAcreditado", () => {
  it("los pagos de la misma transaccion quedan ligados a la venta, aunque lleguen antes", async () => {
    const separador = walletAleatoria();
    const transformador = walletAleatoria();
    const comprador = walletAleatoria();
    await crearSeparador(separador);
    await crearTransformador(transformador);
    await crearComprador(comprador);
    const contratos = contratosFalsos({ mercado: mercadoDeEmision({ separador, acopio: walletAleatoria(), transformador }) });
    await handleTransformacionRegistrada(prisma, contratos, logDeEvento(argsTransformacion(transformador)));

    const tx = hashAleatorio();
    await handlePagoAcreditado(prisma, logDeEvento([BigInt(1), separador, BigInt(3_500_000_000)], { transactionHash: tx, index: 0 }));
    await handlePagoAcreditado(prisma, logDeEvento([BigInt(1), transformador, BigInt(2_706_000_000)], { transactionHash: tx, index: 1 }));
    await handleCertificadoComprado(
      prisma,
      contratos,
      logDeEvento([BigInt(1), comprador, BigInt(9_506), BigInt(9_506_000_000)], { transactionHash: tx, index: 2 }),
    );

    const venta = await prisma.ventaPrimaria.findFirstOrThrow();
    const pagos = await prisma.pagoAcreditado.findMany();
    assert.equal(pagos.length, 2);
    assert.ok(pagos.every((p) => p.ventaId === venta.id));
  });
});

describe("handleCertificadoRetirado", () => {
  it("registra el retiro y confirma la declaracion pendiente que corresponde", async () => {
    const comprador = walletAleatoria();
    await crearComprador(comprador);
    const { cuenta } = await crearCuenta({ walletAddress: comprador });
    const contenido = contenidoCanonico({
      codigo: "VV-AAAA-BBBB",
      wallet: comprador,
      razonSocial: null,
      cedulaJuridica: null,
      material: "Plastico",
      cantidadKg: "100",
      periodo: 202600,
      periodoTexto: "Año 2026",
      entidadDestino: "Ministerio de Salud",
      referencia: null,
      descripcion: null,
      creadaEn: new Date().toISOString(),
    });
    const decl = await prisma.declaracion.create({
      data: {
        codigo: "VV-AAAA-BBBB",
        accountId: cuenta.id,
        wallet: comprador,
        material: "Plastico",
        cantidadKg: "100",
        periodo: 202600,
        periodoTexto: "Año 2026",
        entidadDestino: "Ministerio de Salud",
        contenido,
        informeRef: informeRefDe(contenido),
      },
    });
    const tx = hashAleatorio();

    await handleCertificadoRetirado(
      prisma,
      proveedorFalso(new Map(), 1_795_000_000),
      logDeEvento([comprador, BigInt(0), BigInt(100), decl.informeRef, BigInt(202600)], { transactionHash: tx, blockNumber: 900 }),
    );

    assert.equal(await prisma.certificadoRetiro.count(), 1);
    const confirmada = await prisma.declaracion.findUniqueOrThrow({ where: { id: decl.id } });
    assert.equal(confirmada.estado, "CONFIRMADA");
    assert.equal(confirmada.txHash, tx);
    assert.equal(confirmada.blockNumber, BigInt(900));
    assert.equal(confirmada.confirmadaEn?.getTime(), 1_795_000_000_000);
  });

  it("un retiro hecho fuera de la plataforma se registra sin tocar declaraciones", async () => {
    const comprador = walletAleatoria();
    await crearComprador(comprador);
    await handleCertificadoRetirado(
      prisma,
      proveedorFalso(),
      logDeEvento([comprador, BigInt(0), BigInt(5), hashAleatorio(), BigInt(202600)]),
    );
    assert.equal(await prisma.certificadoRetiro.count(), 1);
    assert.equal(await prisma.declaracion.count(), 0);
  });
});
