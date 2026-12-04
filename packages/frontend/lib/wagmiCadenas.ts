import { http } from "wagmi";
import { hardhat, polygon, polygonAmoy } from "wagmi/chains";
import { RED, RPC_URL } from "./red";

// Cadenas y transportes que comparten la config del navegador (lib/wagmi.ts) y la del
// servidor (lib/wagmiServer.ts). Solo se habilita la red de esta instalacion (lib/red.ts); en
// desarrollo se suma "hardhat" (31337) para probar contra un nodo local.
const enDesarrollo = process.env.NODE_ENV === "development";

export const cadenasDeLaApp =
  RED === "polygon"
    ? enDesarrollo
      ? ([polygon, hardhat] as const)
      : ([polygon] as const)
    : enDesarrollo
      ? ([polygonAmoy, hardhat] as const)
      : ([polygonAmoy] as const);

// Un transporte por cada cadena posible (aunque esta instalacion use una sola): asi el tipo
// cubre cualquiera de las dos configuraciones. El RPC propio va solo a la red activa.
export const transportesDeLaApp = {
  [polygon.id]: http(RED === "polygon" ? RPC_URL : polygon.rpcUrls.default.http[0]),
  [polygonAmoy.id]: http(RED === "amoy" ? RPC_URL : polygonAmoy.rpcUrls.default.http[0]),
  [hardhat.id]: http(hardhat.rpcUrls.default.http[0]),
};
