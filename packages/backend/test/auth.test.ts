import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ethers } from "ethers";
import { CLAVE, crearApp, crearCuenta, correoUnico, prisma, usarBaseLimpia, type App } from "./helpers.js";

usarBaseLimpia();

// Una app por bloque: el limite de /auth/login (10 por minuto por IP) vive en memoria de cada
// instancia, y un solo bloque ya hace casi 10 intentos.
let app: App;
function appPropia() {
  before(async () => {
    app = await crearApp();
  });
  after(() => app.close());
}

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

function login(email: string, password: string) {
  return app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
}

describe("registro e inicio de sesion", () => {
  appPropia();

  it("registra, devuelve una sesion valida y no admite el mismo correo dos veces", async () => {
    const email = correoUnico("registro");
    const res = await app.inject({ method: "POST", url: "/api/auth/register", payload: { email, password: CLAVE } });
    assert.equal(res.statusCode, 200, res.body);
    const { token, cuenta } = res.json();
    assert.equal(cuenta.email, email);
    assert.equal(cuenta.rol, "USER");
    assert.equal(cuenta.emailVerificado, false);

    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { authorization: `Bearer ${token}` } });
    assert.equal(me.statusCode, 200);

    const otra = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: email.toUpperCase(), password: CLAVE },
    });
    assert.equal(otra.statusCode, 409);
  });

  it("los correos de ADMIN_EMAILS nacen como admin", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: "admin-inicial@tests.local", password: CLAVE },
    });
    assert.equal(res.json().cuenta.rol, "ADMIN");
  });

  it("rechaza contrasenas cortas", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/register", payload: { email: correoUnico(), password: "corta" } });
    assert.equal(res.statusCode, 400);
  });

  it("inicia sesion con la clave correcta y da el mismo error si la cuenta no existe", async () => {
    const { cuenta } = await crearCuenta();
    assert.equal((await login(cuenta.email, CLAVE)).statusCode, 200);
    const mala = await login(cuenta.email, "otra-clave-123");
    const inexistente = await login("nadie@tests.local", "otra-clave-123");
    assert.equal(mala.statusCode, 401);
    assert.equal(inexistente.statusCode, 401);
    assert.equal(mala.json().message, inexistente.json().message);
  });

  it("bloquea la cuenta 15 minutos tras 5 intentos fallidos, aun con la clave correcta", async () => {
    const { cuenta } = await crearCuenta();
    for (let i = 0; i < 5; i++) assert.equal((await login(cuenta.email, "otra-clave-123")).statusCode, 401);
    const bloqueada = await login(cuenta.email, CLAVE);
    assert.equal(bloqueada.statusCode, 429);
    const fila = await prisma.account.findUniqueOrThrow({ where: { id: cuenta.id } });
    assert.ok(fila.bloqueadoHasta && fila.bloqueadoHasta.getTime() > Date.now() + 14 * 60_000);
  });
});

describe("sesiones", () => {
  appPropia();

  it("rechaza un token falsificado o de una cuenta borrada", async () => {
    const falso = await app.inject({ method: "GET", url: "/api/auth/me", headers: { authorization: "Bearer abc.def.ghi" } });
    assert.equal(falso.statusCode, 401);

    const { cuenta, headers } = await crearCuenta();
    await prisma.account.delete({ where: { id: cuenta.id } });
    assert.equal((await app.inject({ method: "GET", url: "/api/auth/me", headers })).statusCode, 401);
  });

  it("acepta la sesion en la cookie 'session' (asi la reenvian los Server Components)", async () => {
    const { token } = await crearCuenta();
    const res = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: `otra=1; session=${token}` } });
    assert.equal(res.statusCode, 200);
  });
});

describe("tokens de un solo uso", () => {
  appPropia();

  async function token(accountId: number, tipo: "VERIFICAR_EMAIL" | "RESET_PASSWORD", minutos = 60) {
    const valor = "a".repeat(32) + Math.random().toString(16).slice(2);
    await prisma.authToken.create({
      data: { accountId, tipo, tokenHash: sha256(valor), expiraEn: new Date(Date.now() + minutos * 60_000) },
    });
    return valor;
  }

  it("verifica el correo una sola vez", async () => {
    const { cuenta } = await crearCuenta({ verificada: false });
    const t = await token(cuenta.id, "VERIFICAR_EMAIL");
    const res = await app.inject({ method: "POST", url: "/api/auth/verificar-email", payload: { token: t } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().cuenta.emailVerificado, true);
    const repetido = await app.inject({ method: "POST", url: "/api/auth/verificar-email", payload: { token: t } });
    assert.equal(repetido.statusCode, 400);
  });

  it("no acepta un token vencido ni uno de otro tipo", async () => {
    const { cuenta } = await crearCuenta({ verificada: false });
    const vencido = await token(cuenta.id, "VERIFICAR_EMAIL", -1);
    const deReset = await token(cuenta.id, "RESET_PASSWORD");
    for (const t of [vencido, deReset]) {
      const res = await app.inject({ method: "POST", url: "/api/auth/verificar-email", payload: { token: t } });
      assert.equal(res.statusCode, 400);
    }
  });

  it("restablecer la contrasena cambia la clave, desbloquea la cuenta y verifica el correo", async () => {
    const { cuenta } = await crearCuenta({ verificada: false });
    await prisma.account.update({ where: { id: cuenta.id }, data: { bloqueadoHasta: new Date(Date.now() + 600_000) } });
    const t = await token(cuenta.id, "RESET_PASSWORD");
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/restablecer-contrasena",
      payload: { token: t, password: "nueva-clave-456" },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().cuenta.emailVerificado, true);
    assert.equal((await login(cuenta.email, "nueva-clave-456")).statusCode, 200);
    assert.equal((await login(cuenta.email, CLAVE)).statusCode, 401);
  });

  it("'olvide mi contrasena' responde igual exista o no la cuenta", async () => {
    const { cuenta } = await crearCuenta();
    const existe = await app.inject({ method: "POST", url: "/api/auth/olvide-contrasena", payload: { email: cuenta.email } });
    const noExiste = await app.inject({ method: "POST", url: "/api/auth/olvide-contrasena", payload: { email: "nadie@tests.local" } });
    assert.equal(existe.statusCode, 200);
    assert.deepEqual(existe.json(), noExiste.json());
    assert.equal(await prisma.authToken.count({ where: { accountId: cuenta.id, tipo: "RESET_PASSWORD" } }), 1);
  });
});

describe("vinculo de wallet por firma", () => {
  appPropia();

  async function vincular(headers: Record<string, string>, wallet: ethers.HDNodeWallet, firmante = wallet) {
    const nonce = await app.inject({ method: "GET", url: `/api/auth/wallet/nonce?address=${wallet.address}`, headers });
    assert.equal(nonce.statusCode, 200);
    const signature = await firmante.signMessage(nonce.json().mensaje);
    return app.inject({ method: "POST", url: "/api/auth/wallet/vincular", headers, payload: { address: wallet.address, signature } });
  }

  it("vincula la wallet cuando la firma es de esa direccion", async () => {
    const { headers } = await crearCuenta();
    const wallet = ethers.Wallet.createRandom();
    const res = await vincular(headers, wallet);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().cuenta.wallet, wallet.address);
  });

  it("rechaza la firma de otra wallet", async () => {
    const { headers } = await crearCuenta();
    const res = await vincular(headers, ethers.Wallet.createRandom(), ethers.Wallet.createRandom());
    assert.equal(res.statusCode, 400);
  });

  it("una wallet no puede quedar vinculada a dos cuentas", async () => {
    const wallet = ethers.Wallet.createRandom();
    await crearCuenta({ walletAddress: wallet.address });
    const { headers } = await crearCuenta();
    const res = await vincular(headers, wallet);
    assert.equal(res.statusCode, 409);
  });

  it("el nonce sirve una sola vez", async () => {
    const { headers } = await crearCuenta();
    const wallet = ethers.Wallet.createRandom();
    const nonce = await app.inject({ method: "GET", url: `/api/auth/wallet/nonce?address=${wallet.address}`, headers });
    const signature = await wallet.signMessage(nonce.json().mensaje);
    const payload = { address: wallet.address, signature };
    assert.equal((await app.inject({ method: "POST", url: "/api/auth/wallet/vincular", headers, payload })).statusCode, 200);
    assert.equal((await app.inject({ method: "POST", url: "/api/auth/wallet/vincular", headers, payload })).statusCode, 400);
  });
});

describe("limite de intentos por IP en el login", () => {
  appPropia();

  it("despues de 10 intentos en un minuto responde 429 aunque cambie el correo", async () => {
    for (let i = 0; i < 10; i++) {
      assert.equal((await login(`nadie-${i}@tests.local`, "otra-clave-123")).statusCode, 401);
    }
    assert.equal((await login("otro@tests.local", "otra-clave-123")).statusCode, 429);
  });
});
