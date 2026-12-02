import { construirApp, CORS_ORIGINS } from "./app.js";
import { logger } from "./lib/logger.js";

const PORT = Number(process.env.PORT ?? 4001);
const ES_PRODUCCION = process.env.NODE_ENV === "production";

async function main() {
  const app = await construirApp();
  await app.listen({ port: PORT, host: "0.0.0.0" });
  logger.info(
    `API escuchando en http://localhost:${PORT}${ES_PRODUCCION ? "" : " (docs en /docs)"} -- CORS: ${CORS_ORIGINS.join(", ")}`,
  );
}

main().catch((error) => {
  logger.error({ error }, "Fallo fatal al iniciar la API");
  process.exitCode = 1;
});
