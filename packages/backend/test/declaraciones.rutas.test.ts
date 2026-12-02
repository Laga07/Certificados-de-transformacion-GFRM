import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { getIndexedContracts } from "../src/lib/contracts.js";
import { informeRefDe } from "../src/lib/declaraciones.js";
import { hashCedula } from "../src/lib/identidad.js";
import {
  crearApp,
  crearComprador,
  crearCuenta,
  hashAleatorio,
  prisma,
  proveedorFalso,
  usarBaseLimpia,
  walletAleatoria,
  type App,
} from "./helpers.js";

usarBaseLimpia();

const recibos = new Map<string, unknown>();
let app: App;
before(async () => {
  app = await crearApp({ provider: proveedorFalso(recibos) });
});
after(() => app.close());

const cuerpoValido = {
  materialIndex: 0,
  cantidadKg: 500,
  periodo: { tipo: "mensual", anio: 2026, numero: 9 },
  entidadDestino: "Ministerio de Salud",
  referencia: "INF-2026-09",
  descripcion: "Informe mensual",
};

// Comprador listo para declarar: cuenta con wallet vinculada, comprador activo indexado y
// perfil con razon social.
async function compradorListo() {
  const wallet = walletAleatoria();
  await crearComprador(wallet);
  const sesion = await crearCuenta({ walletAddress: wallet });
  await prisma.entidadPerfil.create({
    data: {
      accountId: sesion.cuenta.id,
      tipo: "COMPRADOR",
      razonSocial: "Empresa de Prueba S.A.",
      cedula: "3-101-000000",
      cedulaHash: hashCedula("3-101-000000"),
      provincia: "SanJose",
      cantonId: 1,
    },
  });
  return { wallet, ...sesion };
}

async function crearDeclaracionPorApi(headers: Record<string, string>, cuerpo: object = cuerpoValido) {
  const res = await app.inject({ method: "POST", url: "/api/declaraciones", headers, payload: cuerpo });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().declaracion as { id: number; codigo: string; informeRef: string; contenido: string; estado: string };
}

describe("POST /api/declaraciones", () => {
  it("exige sesion", async () => {
    const res = await app.inject({ method: "POST", url: "/api/declaraciones", payload: cuerpoValido });
    assert.equal(res.statusCode, 401);
  });

  it("exige una wallet vinculada", async () => {
    const { headers } = await crearCuenta();
    const res = await app.inject({ method: "POST", url: "/api/declaraciones", headers, payload: cuerpoValido });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().message, /vincul/i);
  });

  it("exige que la wallet sea un comprador activo", async () => {
    const wallet = walletAleatoria();
    await crearComprador(wallet, false);
    const { headers } = await crearCuenta({ walletAddress: wallet });
    const res = await app.inject({ method: "POST", url: "/api/declaraciones", headers, payload: cuerpoValido });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().message, /comprador activo/);
  });

  it("rechaza un periodo invalido con un mensaje claro", async () => {
    const { headers } = await compradorListo();
    const res = await app.inject({
      method: "POST",
      url: "/api/declaraciones",
      headers,
      payload: { ...cuerpoValido, periodo: { tipo: "trimestral", anio: 2026, numero: 5 } },
    });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().message, /Trimestre/);
  });

  it("crea la declaracion PENDIENTE con su huella y una copia de los datos de la empresa", async () => {
    const { headers, wallet } = await compradorListo();
    const d = await crearDeclaracionPorApi(headers);

    assert.equal(d.estado, "PENDIENTE");
    assert.match(d.codigo, /^VV-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    assert.equal(d.informeRef, informeRefDe(d.contenido));
    const contenido = JSON.parse(d.contenido);
    assert.equal(contenido.razonSocial, "Empresa de Prueba S.A.");
    assert.equal(contenido.cedulaJuridica, "3-101-000000");
    assert.equal(contenido.wallet, wallet);
    assert.equal(contenido.periodo, 202609);
    assert.equal(contenido.periodoTexto, "Setiembre 2026");
  });
});

describe("acceso a declaraciones ajenas", () => {
  it("otra cuenta no la ve ni la borra; un admin si la ve", async () => {
    const duenio = await compradorListo();
    const d = await crearDeclaracionPorApi(duenio.headers);
    const otra = await crearCuenta();
    const admin = await crearCuenta({ rol: "ADMIN" });

    assert.equal((await app.inject({ method: "GET", url: `/api/declaraciones/${d.id}`, headers: otra.headers })).statusCode, 404);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/declaraciones/${d.id}`, headers: otra.headers })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: `/api/declaraciones/${d.id}`, headers: admin.headers })).statusCode, 200);

    const lista = await app.inject({ method: "GET", url: "/api/declaraciones", headers: otra.headers });
    assert.deepEqual(lista.json().data, []);
  });

  it("solo se puede borrar una pendiente", async () => {
    const { headers } = await compradorListo();
    const pendiente = await crearDeclaracionPorApi(headers);
    const confirmada = await crearDeclaracionPorApi(headers);
    await prisma.declaracion.update({
      where: { id: confirmada.id },
      data: { estado: "CONFIRMADA", txHash: hashAleatorio(), blockNumber: BigInt(10), confirmadaEn: new Date() },
    });

    assert.equal((await app.inject({ method: "DELETE", url: `/api/declaraciones/${pendiente.id}`, headers })).statusCode, 200);
    const res = await app.inject({ method: "DELETE", url: `/api/declaraciones/${confirmada.id}`, headers });
    assert.equal(res.statusCode, 400);
    assert.ok(await prisma.declaracion.findUnique({ where: { id: confirmada.id } }));
  });
});

describe("POST /api/declaraciones/:id/confirmar", () => {
  async function preparar() {
    const comprador = await compradorListo();
    const d = await crearDeclaracionPorApi(comprador.headers);
    const { mercado } = await getIndexedContracts(proveedorFalso());
    const direccionMercado = await mercado.getAddress();
    const tx = hashAleatorio();
    const recibo = (opciones: { kg?: bigint; informeRef?: string; direccion?: string; status?: number } = {}) => {
      const { data, topics } = mercado.interface.encodeEventLog("CertificadoRetirado", [
        comprador.wallet,
        0,
        opciones.kg ?? BigInt(500),
        opciones.informeRef ?? d.informeRef,
        202609,
      ]);
      return {
        status: opciones.status ?? 1,
        hash: tx,
        blockNumber: 777,
        logs: [{ address: opciones.direccion ?? direccionMercado, topics, data }],
      };
    };
    const confirmar = (headers = comprador.headers) =>
      app.inject({ method: "POST", url: `/api/declaraciones/${d.id}/confirmar`, headers, payload: { txHash: tx } });
    return { d, tx, recibo, confirmar };
  }

  it("responde 409 mientras la transaccion no aparece en la red", async () => {
    const { confirmar } = await preparar();
    const res = await confirmar();
    assert.equal(res.statusCode, 409);
  });

  it("rechaza una transaccion fallida", async () => {
    const { tx, recibo, confirmar } = await preparar();
    recibos.set(tx.toLowerCase(), recibo({ status: 0 }));
    assert.equal((await confirmar()).statusCode, 400);
  });

  it("confirma con el evento CertificadoRetirado del contrato del mercado", async () => {
    const { d, tx, recibo, confirmar } = await preparar();
    recibos.set(tx.toLowerCase(), recibo());
    const res = await confirmar();
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().declaracion.estado, "CONFIRMADA");
    assert.equal(res.json().declaracion.blockNumber, "777");
    const fila = await prisma.declaracion.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(fila.txHash, tx);
  });

  it("ignora un evento identico emitido por otro contrato (falsificado)", async () => {
    const { tx, recibo, confirmar } = await preparar();
    recibos.set(tx.toLowerCase(), recibo({ direccion: walletAleatoria() }));
    const res = await confirmar();
    assert.equal(res.statusCode, 400);
    assert.match(res.json().message, /no contiene/);
  });

  it("rechaza un retiro con la huella correcta pero otros kg", async () => {
    const { tx, recibo, confirmar } = await preparar();
    recibos.set(tx.toLowerCase(), recibo({ kg: BigInt(499) }));
    const res = await confirmar();
    assert.equal(res.statusCode, 400);
    assert.match(res.json().message, /no coincide/);
  });

  it("otra cuenta no puede confirmar la declaracion", async () => {
    const { tx, recibo, confirmar } = await preparar();
    recibos.set(tx.toLowerCase(), recibo());
    const otra = await crearCuenta();
    assert.equal((await confirmar(otra.headers)).statusCode, 404);
  });
});

describe("GET /api/verificar/:codigo (publica)", () => {
  async function confirmada() {
    const { headers } = await compradorListo();
    const d = await crearDeclaracionPorApi(headers);
    await prisma.declaracion.update({
      where: { id: d.id },
      data: { estado: "CONFIRMADA", txHash: hashAleatorio(), blockNumber: BigInt(10), confirmadaEn: new Date() },
    });
    return d;
  }

  it("rechaza codigos con formato invalido", async () => {
    const res = await app.inject({ method: "GET", url: "/api/verificar/VV-0000-OOOO" });
    assert.equal(res.statusCode, 400);
  });

  it("una pendiente responde igual que si no existiera", async () => {
    const { headers } = await compradorListo();
    const d = await crearDeclaracionPorApi(headers);
    const res = await app.inject({ method: "GET", url: `/api/verificar/${d.codigo}` });
    assert.equal(res.statusCode, 404);
  });

  it("muestra una confirmada sin sesion, aunque el codigo venga en minusculas", async () => {
    const d = await confirmada();
    const res = await app.inject({ method: "GET", url: `/api/verificar/${d.codigo.toLowerCase()}` });
    assert.equal(res.statusCode, 200, res.body);
    const v = res.json();
    assert.equal(v.codigo, d.codigo);
    assert.equal(v.huellaCoincide, true);
    assert.equal(v.retiroIndexado, false);
    assert.equal(v.razonSocial, "Empresa de Prueba S.A.");
    assert.equal(v.contenido, d.contenido);
  });

  it("delata una fila alterada en la base: la huella deja de coincidir", async () => {
    const d = await confirmada();
    await prisma.declaracion.update({
      where: { id: d.id },
      data: { contenido: d.contenido.replace('"cantidadKg":"500"', '"cantidadKg":"5000"') },
    });
    const res = await app.inject({ method: "GET", url: `/api/verificar/${d.codigo}` });
    assert.equal(res.json().huellaCoincide, false);
  });
});
