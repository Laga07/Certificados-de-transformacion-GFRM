import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { RED } from "./red";

// packages/contracts/deployments/<network>.json es la fuente de verdad para direcciones
// desplegadas (generado por packages/contracts/scripts/deploy.ts). Solo se lee del lado
// del servidor: los Server Components pasan las direcciones como props a Client Components.
const DEPLOYMENTS_DIR = path.join(process.cwd(), "..", "contracts", "deployments");

// El archivo de la red de esta instalacion (lib/red.ts): amoy.json o polygon.json. En
// desarrollo, si aun no existe, caemos a un deploy local ("localhost.json", de
// `npx hardhat node` + `npm run deploy:amoy -- --network localhost`) para poder probar la
// interfaz completa sin credenciales.
const DEPLOYMENT_CANDIDATES =
  process.env.NODE_ENV === "development" ? [`${RED}.json`, "localhost.json"] : [`${RED}.json`];

// Simbolos del catalogo inicial de certificados (ver packages/contracts/scripts/deploy.ts) --
// coincide 1 a 1 con el enum Material (indice = posicion en este arreglo).
export const MATERIAL_SIMBOLOS = [
  "CERT-PLAST",
  "CERT-CART",
  "CERT-TETRA",
  "CERT-VIDRIO",
  "CERT-METAL",
] as const;

export interface DeploymentAddresses {
  chainId: number;
  startBlock: number;
  // USDT con el que se pagan los certificados: el real en mainnet, MockUSDT (con faucet) en Amoy.
  USDT: `0x${string}`;
  usdtEsMock: boolean;
  RegistroEntidades: `0x${string}`;
  TokenCustodia: `0x${string}`;
  MercadoCertificados: `0x${string}`;
  // Direccion del clon de CertificadoTransformacion por indice de Material (0=Plastico...4=Metales).
  Certificados: (`0x${string}` | undefined)[];
}

export function getDeploymentAddresses(): DeploymentAddresses | null {
  for (const fileName of DEPLOYMENT_CANDIDATES) {
    try {
      const raw = readFileSync(path.join(DEPLOYMENTS_DIR, fileName), "utf-8");
      const deployment = JSON.parse(raw) as {
        chainId: number;
        startBlock: number;
        contracts: Record<string, unknown>;
      };
      const contratos = deployment.contracts;
      const direccion = (nombre: string) => (contratos[nombre] as { address: `0x${string}` }).address;

      const certificadosMap = contratos.Certificados as Record<string, `0x${string}`> | undefined;
      // Los deploys anteriores al 2026-12-04 solo traen MockUSDT.
      const usdt = contratos.USDT as { address: `0x${string}`; mock: boolean } | undefined;
      const mockUsdt = contratos.MockUSDT as { address: `0x${string}` } | undefined;
      const usdtAddress = usdt?.address ?? mockUsdt?.address;
      if (!usdtAddress) continue;

      return {
        chainId: deployment.chainId,
        startBlock: deployment.startBlock,
        USDT: usdtAddress,
        usdtEsMock: usdt?.mock ?? true,
        RegistroEntidades: direccion("RegistroEntidades"),
        TokenCustodia: direccion("TokenCustodia"),
        MercadoCertificados: direccion("MercadoCertificados"),
        Certificados: MATERIAL_SIMBOLOS.map((simbolo) => certificadosMap?.[simbolo]),
      };
    } catch {
      continue;
    }
  }

  return null;
}
