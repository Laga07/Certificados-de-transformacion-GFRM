import { after, beforeEach } from "node:test";
import bcrypt from "bcryptjs";
import { ethers } from "ethers";
import { prisma } from "../src/lib/prisma.js";
import { signSession } from "../src/lib/auth.js";
import { construirApp, type OpcionesApp } from "../src/app.js";
import type { IndexedContracts } from "../src/lib/contracts.js";
import type { AccountRol, Material, Provincia } from "../src/generated/prisma/enums.js";

// Seguro contra accidentes: estos tests vacian todas las tablas. Si alguien los corre sin
// scripts/test.mjs (que fija una base *_test), se cortan aca antes de tocar nada.
const nombreBase = new URL(process.env.DATABASE_URL ?? "postgresql://x/sin_base").pathname.slice(1);
if (!nombreBase.endsWith("_test")) {
  throw new Error(`Los tests solo corren contra una base *_test (DATABASE_URL apunta a "${nombreBase}"). Usar: npm test`);
}

export { prisma };

export async function vaciarBase() {
  const tablas = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tablas.length === 0) return;
  await prisma.$executeRawUnsafe(
    `TRUNCATE ${tablas.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`,
  );
}

// Base vacia antes de cada caso y conexion cerrada al final del archivo (si no, el pool de pg
// mantiene vivo el proceso y node --test no termina).
export function usarBaseLimpia() {
  beforeEach(vaciarBase);
  after(() => prisma.$disconnect());
}

export type App = Awaited<ReturnType<typeof construirApp>>;

export async function crearApp(opciones: OpcionesApp = {}) {
  const app = await construirApp(opciones);
  await app.ready();
  return app;
}

// ==== cuentas ====

export const CLAVE = "clave-de-prueba-123";
const HASH_CLAVE = bcrypt.hashSync(CLAVE, 4);

let secuencia = 0;
export function correoUnico(prefijo = "persona") {
  secuencia += 1;
  return `${prefijo}-${secuencia}-${Date.now()}@tests.local`;
}

export async function crearCuenta(
  datos: { email?: string; rol?: AccountRol; walletAddress?: string | null; verificada?: boolean } = {},
) {
  const cuenta = await prisma.account.create({
    data: {
      email: datos.email ?? correoUnico(),
      passwordHash: HASH_CLAVE,
      rol: datos.rol ?? "USER",
      walletAddress: datos.walletAddress ?? null,
      walletVinculadaEn: datos.walletAddress ? new Date() : null,
      emailVerificadoEn: datos.verificada === false ? null : new Date(),
    },
  });
  const token = signSession(cuenta);
  return { cuenta, token, headers: { authorization: `Bearer ${token}` } };
}

// ==== datos "on-chain" ya indexados ====

export function walletAleatoria() {
  return ethers.Wallet.createRandom().address;
}

export function hashAleatorio() {
  return ethers.hexlify(ethers.randomBytes(32));
}

const base = () => ({ registradoEn: new Date(), blockNumber: BigInt(1), txHash: hashAleatorio() });

export async function crearSeparador(wallet: string, ubicacion: { provincia?: Provincia; cantonId?: number } = {}) {
  return prisma.separador.create({
    data: {
      wallet,
      identidadHash: hashAleatorio(),
      provincia: ubicacion.provincia ?? "Heredia",
      cantonId: ubicacion.cantonId ?? 1,
      tipoSeparador: 0,
      ...base(),
    },
  });
}

export async function crearTransformador(wallet: string) {
  return prisma.transformador.create({
    data: {
      wallet,
      nombreHash: hashAleatorio(),
      cedulaHash: hashAleatorio(),
      provincia: "SanJose",
      cantonId: 1,
      verificado: true,
      ...base(),
    },
  });
}

export async function crearComprador(wallet: string, activo = true) {
  return prisma.comprador.create({
    data: { wallet, nombreHash: hashAleatorio(), cedulaHash: hashAleatorio(), activo, ...base() },
  });
}

// Emision con sus aportes (en GRAMOS, como TokenCustodia) y eslabones. El transformador tiene
// que existir antes (FK).
export async function crearEmision(datos: {
  id: number;
  transformador: string;
  material?: Material;
  kgTransformados: number;
  aportes: { separador: string; gramos: number }[];
  eslabones?: { direccion: string; mermaGramos: number }[];
}) {
  const id = BigInt(datos.id);
  const gramosAceptados = datos.aportes.reduce((acc, a) => acc + a.gramos, 0);
  await prisma.emision.create({
    data: {
      id,
      material: datos.material ?? "Plastico",
      transformadorWallet: datos.transformador,
      loteConsolidadoId: id,
      pesoConsumidoTotal: String(gramosAceptados),
      kgTransformadosOriginal: String(datos.kgTransformados),
      kgDisponiblesPrimario: String(datos.kgTransformados),
      pesoAceptadoOrigenTotal: String(gramosAceptados),
      mermaTransformador: "0",
      precioUSDTporKg: "1000000",
      blockNumber: BigInt(10),
      txHash: hashAleatorio(),
    },
  });
  for (const a of datos.aportes) {
    await prisma.emisionAporte.create({ data: { emisionId: id, separadorWallet: a.separador, kgAportado: String(a.gramos) } });
  }
  for (const e of datos.eslabones ?? []) {
    await prisma.emisionEslabon.create({ data: { emisionId: id, direccion: e.direccion, mermaKg: String(e.mermaGramos) } });
  }
}

export async function crearVenta(datos: { emisionId: number; comprador: string; kg: number; bloque: number; logIndex?: number }) {
  return prisma.ventaPrimaria.create({
    data: {
      emisionId: BigInt(datos.emisionId),
      compradorWallet: datos.comprador,
      cantidadKg: String(datos.kg),
      valorTotal: String(datos.kg * 1_000_000),
      blockNumber: BigInt(datos.bloque),
      txHash: hashAleatorio(),
      logIndex: datos.logIndex ?? 0,
    },
  });
}

// ==== logs y contratos falsos para los handlers del indexer ====

// Los handlers solo leen args (por posicion), blockNumber, index y transactionHash.
export function logDeEvento(
  args: unknown[],
  extra: { blockNumber?: number; index?: number; transactionHash?: string } = {},
) {
  return {
    args,
    blockNumber: extra.blockNumber ?? 100,
    index: extra.index ?? 0,
    transactionHash: extra.transactionHash ?? hashAleatorio(),
    blockHash: hashAleatorio(),
    address: walletAleatoria(),
  } as unknown as ethers.EventLog;
}

export function contratosFalsos(partes: { mercado?: Record<string, unknown>; custodia?: Record<string, unknown> }) {
  return { mercado: partes.mercado ?? {}, custodia: partes.custodia ?? {}, registro: {}, certificados: {} } as unknown as IndexedContracts;
}

// Proveedor minimo: getBlock con timestamp fijo y recibos que el test carga a mano.
export function proveedorFalso(recibos: Map<string, unknown> = new Map(), timestamp = 1_795_000_000) {
  return {
    getTransactionReceipt: async (hash: string) => recibos.get(hash.toLowerCase()) ?? null,
    getBlock: async () => ({ timestamp }),
  } as unknown as ethers.Provider;
}
