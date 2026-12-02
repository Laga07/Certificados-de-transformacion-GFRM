import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { crearApp, hashAleatorio, prisma, usarBaseLimpia, type App } from "./helpers.js";

usarBaseLimpia();

let app: App;
before(async () => {
  app = await crearApp();
});
after(() => app.close());

// /health es lo que mira UptimeRobot: tiene que dar 503 cuando el indexer se traba, si no la
// alerta no llega (paso del 13 al 16 de noviembre de 2026).
describe("salud de la API", () => {
  it("/health/live responde sin mirar base ni red", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health/live" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { status: "ok" });
  });

  it("/health da 503 si el indexer nunca arranco", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.json().problemas, ["indexer sin estado"]);
  });

  it("/health da 200 con el indexer al dia", async () => {
    await prisma.indexerState.create({ data: { chainId: 80002, lastBlockNumber: BigInt(100), lastBlockHash: hashAleatorio() } });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().status, "ok");
  });

  it("/health da 503 si el indexer lleva mas de 15 minutos sin avanzar", async () => {
    await prisma.indexerState.create({ data: { chainId: 80002, lastBlockNumber: BigInt(100), lastBlockHash: hashAleatorio() } });
    await prisma.$executeRaw`UPDATE indexer_state SET "updatedAt" = now() - interval '20 minutes'`;
    const res = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.json().problemas, ["indexer atrasado"]);
  });
});
