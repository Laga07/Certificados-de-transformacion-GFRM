import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  confirmarPorEvento,
  contenidoCanonico,
  informeRefDe,
  origenDeDeclaracion,
  origenPendienteDeIndexar,
} from "../src/lib/declaraciones.js";
import {
  crearComprador,
  crearCuenta,
  crearEmision,
  crearSeparador,
  crearTransformador,
  crearVenta,
  hashAleatorio,
  prisma,
  usarBaseLimpia,
  walletAleatoria,
} from "./helpers.js";

usarBaseLimpia();

let codigos = 0;
async function crearDeclaracion(datos: {
  accountId: number;
  wallet: string;
  kg: number;
  estado?: "PENDIENTE" | "CONFIRMADA";
  bloque?: number;
  periodo?: number;
}) {
  codigos += 1;
  const codigo = `VV-TEST-${String(codigos).padStart(4, "2")}`;
  const contenido = contenidoCanonico({
    codigo,
    wallet: datos.wallet,
    razonSocial: "Empresa S.A.",
    cedulaJuridica: "3-101-000000",
    material: "Plastico",
    cantidadKg: String(datos.kg),
    periodo: datos.periodo ?? 202600,
    periodoTexto: "Año 2026",
    entidadDestino: "Ministerio de Salud",
    referencia: null,
    descripcion: null,
    creadaEn: new Date().toISOString(),
  });
  const confirmada = datos.estado === "CONFIRMADA";
  return prisma.declaracion.create({
    data: {
      codigo,
      accountId: datos.accountId,
      wallet: datos.wallet,
      material: "Plastico",
      cantidadKg: String(datos.kg),
      periodo: datos.periodo ?? 202600,
      periodoTexto: "Año 2026",
      entidadDestino: "Ministerio de Salud",
      contenido,
      informeRef: informeRefDe(contenido),
      estado: datos.estado ?? "PENDIENTE",
      txHash: confirmada ? hashAleatorio() : null,
      blockNumber: confirmada ? BigInt(datos.bloque ?? 1000) : null,
      confirmadaEn: confirmada ? new Date() : null,
    },
  });
}

// Escenario base: un comprador con dos compras primarias (emision 1: 600 kg en el bloque 200;
// emision 2: 400 kg en el bloque 300). Emision 1: dos separadores en cantones distintos, un
// acopio y el propio transformador como eslabones.
async function escenario() {
  const comprador = walletAleatoria();
  const transformador = walletAleatoria();
  const acopio = walletAleatoria();
  const sepHeredia = walletAleatoria();
  const sepCartago = walletAleatoria();
  await crearComprador(comprador);
  await crearTransformador(transformador);
  await crearSeparador(sepHeredia, { provincia: "Heredia", cantonId: 1 });
  await crearSeparador(sepCartago, { provincia: "Cartago", cantonId: 3 });
  await crearEmision({
    id: 1,
    transformador,
    kgTransformados: 900,
    aportes: [
      { separador: sepHeredia, gramos: 400_000 },
      { separador: sepCartago, gramos: 600_500 },
    ],
    eslabones: [
      { direccion: acopio, mermaGramos: 1_000 },
      { direccion: transformador, mermaGramos: 99_500 },
    ],
  });
  await crearEmision({ id: 2, transformador, kgTransformados: 400, aportes: [{ separador: sepHeredia, gramos: 410_000 }] });
  await crearVenta({ emisionId: 1, comprador, kg: 600, bloque: 200 });
  await crearVenta({ emisionId: 2, comprador, kg: 400, bloque: 300 });
  const { cuenta } = await crearCuenta({ walletAddress: comprador });
  return { comprador, transformador, cuenta };
}

describe("origenDeDeclaracion", () => {
  it("asigna los kg contra la compra mas vieja primero y resume el origen", async () => {
    const { comprador, cuenta } = await escenario();
    const decl = await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 500 });

    const origen = await origenDeDeclaracion(decl);
    assert.equal(origen.kgSinOrigen, "0");
    assert.equal(origen.tramos.length, 1);
    const [tramo] = origen.tramos;
    assert.equal(tramo.emisionId, "1");
    assert.equal(tramo.kg, "500");
    assert.equal(tramo.separadores, 2);
    // El transformador figura entre los eslabones, pero no cuenta como intermediario.
    assert.equal(tramo.intermediarios, 1);
    // Aportes en gramos -> kg con 3 decimales, de mayor a menor.
    assert.deepEqual(tramo.cantones, [
      { provincia: "Cartago", cantonId: 3, kgAportados: "600.500" },
      { provincia: "Heredia", cantonId: 1, kgAportados: "400.000" },
    ]);
    assert.equal(tramo.mermaTotalGramos, "100500");
  });

  it("parte la declaracion entre compras cuando una sola no alcanza", async () => {
    const { comprador, cuenta } = await escenario();
    const decl = await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 800 });

    const origen = await origenDeDeclaracion(decl);
    assert.deepEqual(
      origen.tramos.map((t) => [t.emisionId, t.kg]),
      [
        ["1", "600"],
        ["2", "200"],
      ],
    );
    assert.equal(origen.kgSinOrigen, "0");
  });

  it("salta lo que ya cubrieron declaraciones confirmadas anteriores", async () => {
    const { comprador, cuenta } = await escenario();
    await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 550, estado: "CONFIRMADA", bloque: 400 });
    const segunda = await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 100, estado: "CONFIRMADA", bloque: 500 });

    const origen = await origenDeDeclaracion(segunda);
    assert.deepEqual(
      origen.tramos.map((t) => [t.emisionId, t.kg]),
      [
        ["1", "50"],
        ["2", "50"],
      ],
    );
  });

  it("una confirmada no se ve afectada por declaraciones POSTERIORES", async () => {
    const { comprador, cuenta } = await escenario();
    const primera = await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 300, estado: "CONFIRMADA", bloque: 400 });
    await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 500, estado: "CONFIRMADA", bloque: 500 });

    const origen = await origenDeDeclaracion(primera);
    assert.deepEqual(origen.tramos.map((t) => [t.emisionId, t.kg]), [["1", "300"]]);
  });

  it("informa como 'sin origen' los kg que no salen de compras primarias", async () => {
    const { comprador, cuenta } = await escenario();
    const decl = await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 1_250 });

    const origen = await origenDeDeclaracion(decl);
    assert.equal(origen.kgSinOrigen, "250");
  });
});

describe("confirmarPorEvento", () => {
  async function pendiente() {
    const { comprador, cuenta } = await escenario();
    const decl = await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 500, periodo: 202609 });
    const evento = {
      informeRef: decl.informeRef,
      wallet: comprador.toLowerCase(), // el evento puede traer la direccion en otro formato
      material: "Plastico" as const,
      cantidadKg: "500",
      periodo: 202609,
      txHash: hashAleatorio(),
      blockNumber: BigInt(777),
      timestamp: new Date("2026-11-25T03:21:00Z"),
    };
    return { decl, evento };
  }

  it("confirma la declaracion cuando el evento coincide", async () => {
    const { decl, evento } = await pendiente();
    const confirmada = await confirmarPorEvento(evento);
    assert.equal(confirmada?.estado, "CONFIRMADA");
    assert.equal(confirmada?.txHash, evento.txHash);
    assert.equal(confirmada?.blockNumber, BigInt(777));
    assert.equal(confirmada?.confirmadaEn?.toISOString(), "2026-11-25T03:21:00.000Z");
    assert.equal(confirmada?.id, decl.id);
  });

  it("es idempotente: el endpoint y el indexer pueden llegar los dos", async () => {
    const { evento } = await pendiente();
    await confirmarPorEvento(evento);
    const otraVez = await confirmarPorEvento({ ...evento, txHash: hashAleatorio(), blockNumber: BigInt(999) });
    assert.equal(otraVez?.txHash, evento.txHash);
    assert.equal(otraVez?.blockNumber, BigInt(777));
  });

  it("no confirma si wallet, material, kg o periodo no coinciden", async () => {
    const { decl, evento } = await pendiente();
    assert.equal(await confirmarPorEvento({ ...evento, wallet: walletAleatoria() }), null);
    assert.equal(await confirmarPorEvento({ ...evento, material: "Vidrio" }), null);
    assert.equal(await confirmarPorEvento({ ...evento, cantidadKg: "499" }), null);
    assert.equal(await confirmarPorEvento({ ...evento, periodo: 202600 }), null);
    const sigue = await prisma.declaracion.findUniqueOrThrow({ where: { id: decl.id } });
    assert.equal(sigue.estado, "PENDIENTE");
  });

  it("ignora retiros que no son de una declaracion de la plataforma", async () => {
    const { evento } = await pendiente();
    assert.equal(await confirmarPorEvento({ ...evento, informeRef: hashAleatorio() }), null);
  });
});

describe("origenPendienteDeIndexar", () => {
  it("avisa mientras el indexer no llego al bloque del retiro", async () => {
    const { comprador, cuenta } = await escenario();
    const decl = await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 10, estado: "CONFIRMADA", bloque: 5_000 });

    assert.equal(await origenPendienteDeIndexar(decl), true); // sin estado del indexer
    await prisma.indexerState.create({ data: { chainId: 80002, lastBlockNumber: BigInt(4_999), lastBlockHash: hashAleatorio() } });
    assert.equal(await origenPendienteDeIndexar(decl), true);
    await prisma.indexerState.update({ where: { chainId: 80002 }, data: { lastBlockNumber: BigInt(5_000) } });
    assert.equal(await origenPendienteDeIndexar(decl), false);
  });

  it("una pendiente (sin bloque) nunca figura como sincronizando", async () => {
    const { comprador, cuenta } = await escenario();
    const decl = await crearDeclaracion({ accountId: cuenta.id, wallet: comprador, kg: 10 });
    assert.equal(await origenPendienteDeIndexar(decl), false);
  });
});
