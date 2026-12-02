import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { hashCedula } from "../src/lib/identidad.js";
import { crearApp, crearCuenta, prisma, usarBaseLimpia, type App } from "./helpers.js";

usarBaseLimpia();

let app: App;
before(async () => {
  app = await crearApp();
});
after(() => app.close());

const perfilValido = {
  tipo: "INTERMEDIARIO",
  razonSocial: "Acopio Heredia S.A.",
  cedula: "3-101-123456",
  representante: "Ana Mora",
  telefono: "8888-8888",
  correoContacto: "",
  direccion: "Barrio Fatima",
  provinciaId: 3,
  cantonId: 1,
  subtipo: 1,
  descripcion: null,
};

async function guardarPerfil(headers: Record<string, string>, cambios: object = {}) {
  const res = await app.inject({ method: "PUT", url: "/api/perfil", headers, payload: { ...perfilValido, ...cambios } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().perfil as { id: number; estadoRevision: string; cedulaHash: string; notasRevisor: string | null; provincia: string };
}

async function revisar(headers: Record<string, string>, perfilId: number, estado: string, notas?: string) {
  return app.inject({ method: "POST", url: `/api/admin/perfiles/${perfilId}/revision`, headers, payload: { estado, notas } });
}

function documento(contenido: string, nombre: string, tipo: string) {
  const form = new FormData();
  form.append("archivo", new Blob([contenido], { type: tipo }), nombre);
  return form;
}

describe("perfil de la entidad", () => {
  it("se crea PENDIENTE, con el hash de la cedula calculado en el servidor", async () => {
    const { headers } = await crearCuenta();
    const perfil = await guardarPerfil(headers);
    assert.equal(perfil.estadoRevision, "PENDIENTE");
    assert.equal(perfil.cedulaHash, hashCedula("3-101-123456"));
    assert.equal(perfil.provincia, "Heredia");
  });

  it("aprobado, sigue aprobado si cambia el telefono, y vuelve a revision si cambia la razon social", async () => {
    const { headers } = await crearCuenta();
    const admin = await crearCuenta({ rol: "ADMIN" });
    const perfil = await guardarPerfil(headers);
    assert.equal((await revisar(admin.headers, perfil.id, "APROBADO", "Documentos en regla")).statusCode, 200);

    assert.equal((await guardarPerfil(headers, { telefono: "7777-7777" })).estadoRevision, "APROBADO");
    const cambiado = await guardarPerfil(headers, { razonSocial: "Otra Empresa S.A." });
    assert.equal(cambiado.estadoRevision, "PENDIENTE");
    assert.equal(cambiado.notasRevisor, null);
  });

  it("acepta PDF, rechaza otros tipos, y solo el duenio o un admin pueden descargar", async () => {
    const duenio = await crearCuenta();
    const otra = await crearCuenta();
    const admin = await crearCuenta({ rol: "ADMIN" });
    await guardarPerfil(duenio.headers);

    const texto = await app.inject({
      method: "POST",
      url: "/api/perfil/documentos",
      headers: duenio.headers,
      payload: documento("hola", "notas.txt", "text/plain"),
    });
    assert.equal(texto.statusCode, 400);

    const pdf = await app.inject({
      method: "POST",
      url: "/api/perfil/documentos",
      headers: duenio.headers,
      payload: documento("%PDF-1.4 prueba", "cedula.pdf", "application/pdf"),
    });
    assert.equal(pdf.statusCode, 200, pdf.body);
    const id = pdf.json().documento.id;

    const url = `/api/perfil/documentos/${id}`;
    assert.equal((await app.inject({ method: "GET", url, headers: otra.headers })).statusCode, 403);
    const delAdmin = await app.inject({ method: "GET", url, headers: admin.headers });
    assert.equal(delAdmin.statusCode, 200);
    assert.equal(delAdmin.body, "%PDF-1.4 prueba");
    assert.equal((await app.inject({ method: "DELETE", url, headers: otra.headers })).statusCode, 403);
    assert.equal((await app.inject({ method: "DELETE", url, headers: duenio.headers })).statusCode, 200);
  });

  it("subir un documento a un perfil rechazado lo devuelve a la cola de revision", async () => {
    const { headers } = await crearCuenta();
    const admin = await crearCuenta({ rol: "ADMIN" });
    const perfil = await guardarPerfil(headers);
    await revisar(admin.headers, perfil.id, "RECHAZADO", "Falta la personeria");

    await app.inject({
      method: "POST",
      url: "/api/perfil/documentos",
      headers,
      payload: documento("%PDF-1.4 personeria", "personeria.pdf", "application/pdf"),
    });
    const fila = await prisma.entidadPerfil.findUniqueOrThrow({ where: { id: perfil.id } });
    assert.equal(fila.estadoRevision, "PENDIENTE");
  });
});

describe("panel de administracion", () => {
  it("exige sesion de admin", async () => {
    const usuario = await crearCuenta();
    assert.equal((await app.inject({ method: "GET", url: "/api/admin/perfiles" })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/api/admin/perfiles", headers: usuario.headers })).statusCode, 403);
    assert.equal((await revisar(usuario.headers, 1, "APROBADO")).statusCode, 403);
  });

  it("filtra perfiles por estado", async () => {
    const admin = await crearCuenta({ rol: "ADMIN" });
    const a = await crearCuenta();
    const b = await crearCuenta();
    const perfilA = await guardarPerfil(a.headers);
    await guardarPerfil(b.headers, { cedula: "3-101-654321" });
    await revisar(admin.headers, perfilA.id, "APROBADO");

    const res = await app.inject({ method: "GET", url: "/api/admin/perfiles?estado=PENDIENTE", headers: admin.headers });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().data.length, 1);
    assert.equal(res.json().data[0].account.email, b.cuenta.email);
  });

  it("nombra admins, pero nadie puede quitarse el rol a si mismo", async () => {
    const admin = await crearCuenta({ rol: "ADMIN" });
    const otra = await crearCuenta();
    const url = (id: number) => `/api/admin/cuentas/${id}/rol`;

    const nombrar = await app.inject({ method: "POST", url: url(otra.cuenta.id), headers: admin.headers, payload: { rol: "ADMIN" } });
    assert.equal(nombrar.json().cuenta.rol, "ADMIN");
    const quitarse = await app.inject({ method: "POST", url: url(admin.cuenta.id), headers: admin.headers, payload: { rol: "USER" } });
    assert.equal(quitarse.statusCode, 400);
  });

  it("responde 404 para una cuenta o un perfil que no existen", async () => {
    const admin = await crearCuenta({ rol: "ADMIN" });
    const rol = await app.inject({ method: "POST", url: "/api/admin/cuentas/999999/rol", headers: admin.headers, payload: { rol: "ADMIN" } });
    assert.equal(rol.statusCode, 404);
    assert.equal((await revisar(admin.headers, 999999, "APROBADO")).statusCode, 404);
  });
});
