import { readFile } from "node:fs/promises";
import path from "node:path";
import { network } from "hardhat";
import { traspasarAdministracion } from "./lib/traspaso.js";

// Pasa la administracion de los contratos del deployer a un Safe (multisig) y le quita al
// deployer todos sus roles. Ver la logica y el orden de los pasos en scripts/lib/traspaso.ts.
//
// Uso:
//   SAFE_ADDRESS=0x...            (obligatorio) Safe que queda como admin de los 3 proxies
//   VERIFIER_WALLET=0x...         (recomendado) wallet que verifica entidades
//   PAUSER_WALLET=0x...           (recomendado) wallet que puede pausar en una emergencia
//   PLATAFORMA_WALLET=0x...       (opcional)    a donde va el 15 % de cada venta
//   npx hardhat run scripts/traspasar-admin.ts --network polygon
//
// Sin CONFIRMAR=si solo muestra lo que haria. Revisar esa simulacion (sobre todo la lista de
// firmantes del Safe) y recien despues repetir con CONFIRMAR=si. Es idempotente: si se corta a
// la mitad, se puede volver a correr.
async function main() {
  const connection = await network.create();
  const { ethers } = connection;
  const [admin] = await ethers.getSigners();

  const safe = process.env.SAFE_ADDRESS;
  if (!safe) throw new Error("Falta SAFE_ADDRESS.");

  const deploymentPath = path.join(import.meta.dirname, "..", "deployments", `${connection.networkName}.json`);
  const deployment = JSON.parse(await readFile(deploymentPath, "utf-8"));
  const contratos = {
    registro: await ethers.getContractAt("RegistroEntidades", deployment.contracts.RegistroEntidades.address),
    custodia: await ethers.getContractAt("TokenCustodia", deployment.contracts.TokenCustodia.address),
    mercado: await ethers.getContractAt("MercadoCertificados", deployment.contracts.MercadoCertificados.address),
  };

  const ejecutar = process.env.CONFIRMAR === "si";
  console.log(`Red ${connection.networkName} (chainId ${deployment.chainId}), deployer ${admin.address}`);

  const resultado = await traspasarAdministracion(
    ethers,
    admin,
    contratos,
    {
      safe,
      verifier: process.env.VERIFIER_WALLET,
      pauser: process.env.PAUSER_WALLET,
      plataforma: process.env.PLATAFORMA_WALLET,
    },
    { ejecutar },
  );

  if (!ejecutar) {
    console.log(`\n${resultado.acciones.length} accion(es) pendientes. Si todo es correcto, repetir con CONFIRMAR=si.`);
  } else {
    console.log("\nListo. Desde ahora los upgrades y setPlataforma se firman en el Safe (ver scripts/upgrade.ts).");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
