import { polygon, polygonAmoy } from "wagmi/chains";

// Red en la que corre esta instalacion. Se fija al construir (NEXT_PUBLIC_NETWORK) y cambia
// todo lo que depende de la red: la cadena de la wallet, el RPC, el archivo de direcciones
// (packages/contracts/deployments/<red>.json), los avisos de "red de prueba" y el faucet.
// Sin la variable, Amoy: la instalacion actual no cambia.
//
// Las variables se leen con su nombre literal para que Next las incruste en el navegador.
export type Red = "amoy" | "polygon";

export const RED: Red = process.env.NEXT_PUBLIC_NETWORK === "polygon" ? "polygon" : "amoy";

export const ES_RED_DE_PRUEBA = RED === "amoy";

export const CADENA = RED === "polygon" ? polygon : polygonAmoy;

export const NOMBRE_RED = ES_RED_DE_PRUEBA ? "Polygon Amoy" : "Polygon";

// NEXT_PUBLIC_AMOY_RPC_URL queda como respaldo SOLO en Amoy: en mainnet apuntaria a otra red.
export const RPC_URL =
  process.env.NEXT_PUBLIC_RPC_URL ||
  (ES_RED_DE_PRUEBA ? process.env.NEXT_PUBLIC_AMOY_RPC_URL : undefined) ||
  CADENA.rpcUrls.default.http[0];
