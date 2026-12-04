import { getDefaultConfig } from "@rainbow-me/rainbowkit";
import { cookieStorage, createConfig, createStorage, injected } from "wagmi";
import { metaMask } from "wagmi/connectors";
import { cadenasDeLaApp, transportesDeLaApp } from "./wagmiCadenas";

const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;

// Nota sobre el gas minimo de Polygon: se intento fijar `chain.fees.defaultPriorityFee` aca,
// pero no aplica -- para una wallet inyectada (MetaMask) via wagmi, viem trata la cuenta como
// "json-rpc account" y se salta su propia preparacion/estimacion de fees, delegandole el gas
// entero a la wallet. El fix real esta en lib/useEscribir.ts: estima gas y precio con el RPC
// del sitio y los pasa explicitos en cada transaccion de los formularios.

// La red (Amoy o Polygon) sale de lib/red.ts; ver lib/wagmiCadenas.ts.
const chains = cadenasDeLaApp;

// Cookie storage: necesario para que wagmi hidrate correctamente el estado de conexion
// entre servidor y cliente (ver app/layout.tsx + app/providers.tsx, que pasan `initialState`
// calculado con cookieToInitialState). Sin esto, `ssr: true` por si solo no evita carreras
// de reconexion al navegar entre paginas.
const storage = createStorage({ storage: cookieStorage });

const transports = transportesDeLaApp;

// Sin NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID, RainbowKit no puede habilitar WalletConnect v2
// (getDefaultConfig lanza un error). En ese caso usamos conectores explicitos (MetaMask +
// generico inyectado) en vez del `injected()` desnudo: RainbowKit los reconoce mejor en su
// modal de conexion.
export const wagmiConfig = projectId
  ? getDefaultConfig({
      appName: "DAPP Certificado de Transformación",
      projectId,
      chains,
      transports,
      storage,
      ssr: true,
    })
  : createConfig({
      chains,
      connectors: [metaMask(), injected()],
      transports,
      storage,
      ssr: true,
    });
