import { cookieStorage, createConfig, createStorage } from "wagmi";
import { cadenasDeLaApp, transportesDeLaApp } from "./wagmiCadenas";

// Config "liviana" -- SOLO para decodificar la cookie de wagmi en el servidor
// (app/layout.tsx, un Server Component). No puede importar nada de RainbowKit:
// getDefaultConfig() es client-only en esta version de Next, y layout.tsx revienta
// si un Server Component la ejecuta directo (aunque sea solo para leer wagmiConfig.storage).
//
// cookieToInitialState() solo necesita las chains y el storage para parsear el estado
// inicial -- no le importan los conectores -- asi que esta version sin conectores basta.
// La config real (con RainbowKit) sigue viviendo en lib/wagmi.ts, usada unicamente por
// app/providers.tsx (client component), donde SSR de RainbowKit si esta soportado.
export const wagmiServerConfig = createConfig({
  chains: cadenasDeLaApp,
  connectors: [],
  transports: transportesDeLaApp,
  storage: createStorage({ storage: cookieStorage }),
  ssr: true,
});
