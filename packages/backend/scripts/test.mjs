#!/usr/bin/env node
// Corre los tests del backend contra una base SEPARADA. Los tests vacian todas las tablas
// entre caso y caso, asi que este script se niega a usar una base cuyo nombre no termine en
// "_test" (la de desarrollo y la de produccion quedan a salvo aunque alguien se equivoque de
// variable).
//
// Base: TEST_DATABASE_URL si esta definida; si no, la misma DATABASE_URL del .env con el
// nombre de la base terminado en "_test" (certificado_transformacion -> certificado_transformacion_test).
// La crea si no existe y le aplica las migraciones antes de correr.
//
// Uso: npm test                       (todos)
//      npm test -- test/auth.test.ts  (uno o varios archivos)

/* global process, console, URL */

import "dotenv/config";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";

function urlDeTests() {
  if (process.env.TEST_DATABASE_URL) return new URL(process.env.TEST_DATABASE_URL);
  if (!process.env.DATABASE_URL) {
    console.error("Falta TEST_DATABASE_URL (o DATABASE_URL en packages/backend/.env para derivarla).");
    process.exit(1);
  }
  const url = new URL(process.env.DATABASE_URL);
  const nombre = url.pathname.slice(1);
  url.pathname = `/${nombre.endsWith("_test") ? nombre : `${nombre}_test`}`;
  return url;
}

const url = urlDeTests();
const nombreBase = url.pathname.slice(1);
if (!/^[a-z0-9_]+_test$/.test(nombreBase)) {
  console.error(`La base de tests debe llamarse algo_test (solo minusculas, numeros y _). Recibido: "${nombreBase}"`);
  process.exit(1);
}

// 1) Crear la base si no existe (conectando a la base "postgres" del mismo servidor).
const admin = new URL(url);
admin.pathname = "/postgres";
admin.search = "";
const cliente = new pg.Client({ connectionString: admin.toString() });
await cliente.connect();
const existe = await cliente.query("SELECT 1 FROM pg_database WHERE datname = $1", [nombreBase]);
if (existe.rowCount === 0) {
  await cliente.query(`CREATE DATABASE "${nombreBase}"`);
  console.log(`Base de tests creada: ${nombreBase}`);
}
await cliente.end();

const env = {
  ...process.env,
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  DATABASE_URL: url.toString(),
  JWT_SECRET: "secreto-solo-para-tests",
  IDENTITY_PEPPER: "pepper-de-pruebas-solo-para-tests-0123456789",
  ADMIN_EMAILS: "admin-inicial@tests.local",
  APP_URL: "http://localhost:3001",
  UPLOADS_DIR: mkdtempSync(path.join(tmpdir(), "certificado-uploads-")),
  // Vacios a proposito: ningun test sale a la red ni manda correos reales. dotenv no pisa una
  // variable ya definida, aunque este vacia.
  RPC_URL: "",
  AMOY_RPC_URL: "",
  SMTP_URL: "",
  RESEND_API_KEY: "",
};

// 2) Migraciones.
const migrar = spawnSync("npx", ["prisma", "migrate", "deploy"], { env, stdio: "inherit", shell: true });
if (migrar.status !== 0) process.exit(migrar.status ?? 1);

// 3) Tests, de a un archivo por vez (comparten la base).
const archivos = process.argv.slice(2);
const tests = spawnSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "--test",
    "--test-concurrency=1",
    "--test-reporter=spec",
    ...(archivos.length ? archivos : ["test/**/*.test.ts"]),
  ],
  { env, stdio: "inherit" },
);
process.exit(tests.status ?? 1);
