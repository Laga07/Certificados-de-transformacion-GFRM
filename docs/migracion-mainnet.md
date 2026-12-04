# Paso a Polygon mainnet

Guía para pasar Valor Verde de la red de prueba (Polygon Amoy) a Polygon mainnet, donde el
USDT y los certificados tienen valor real. Escrita el 2026-12-04, con el código preparado y el
deploy ensayado sobre una copia local de mainnet. **Todavía no hay fecha**: el paso lo decide
Green Foot cuando estén listos los requisitos de la sección 1.

---

## 1. Requisitos antes de empezar

No pasar a mainnet sin estos cinco puntos. Los cinco son decisiones o trámites del dueño del
proyecto; el código ya está listo para cualquiera de las respuestas.

| # | Qué | Por qué |
|---|---|---|
| 1 | **Auditoría externa** de los contratos terminada y sus hallazgos corregidos. Alcance en `docs/auditoria-alcance.md`. | En mainnet un error del contrato cuesta dinero real y no se puede borrar. |
| 2 | **Términos y política de privacidad** revisados por un abogado para operar con valor real. | Los actuales están escritos para la fase de prueba (`app/terminos`, `app/privacidad`). |
| 3 | **Firmantes del Safe** decididos: quiénes son las tres personas o dispositivos y con cuántas firmas se aprueba (recomendado 2 de 3). | El Safe va a poder hacer upgrades, cambiar a dónde se cobra el 15 % y rescatar fondos. |
| 4 | **Wallets operativas nuevas** para verificar entidades y para pausar. Ninguna de las que se usaron en Amoy. | La clave del deployer de Amoy se compartió en un chat; las demás pasaron por la misma máquina. |
| 5 | **POL para el deploy** en una wallet de deploy nueva (ver costos). | Cada transacción del deploy paga gas en POL real. |

## 2. Costos

Medidos en el ensayo del 2026-12-04 sobre una copia de mainnet:

| Paso | Transacciones | Gas |
|---|---|---|
| Deploy completo (3 proxies, plantilla de certificados, 5 certificados, permisos) | 13 | ~11,3 millones |
| Traspaso de la administración al Safe | ~12 | menos de 1 millón |

El costo en POL es gas × precio del gas, que en Polygon varía mucho:

| Precio del gas | Costo aproximado del deploy |
|---|---|
| 50 gwei | 0,6 POL |
| 200 gwei | 2,3 POL |
| 500 gwei (pico de congestión) | 5,7 POL |

Recomendación: cargar **10 POL** en la wallet de deploy. Lo que sobre se devuelve al Safe.

## 3. Ensayo sin gastar nada (repetir antes del deploy real)

Corre todo el deploy contra una copia local de Polygon mainnet, con el USDT real:

```bash
cd packages/contracts
POLYGON_RPC_URL=https://polygon.drpc.org \
USDT_ADDRESS=0xc2132D05D31c914a87C6611C10748AEb04B58e8F \
PLATAFORMA_WALLET=0x<direccion del Safe> \
npx hardhat run scripts/deploy.ts --network polygonFork
rm deployments/polygonFork.json
```

Tiene que reconocer el USDT ("USDT0, 6 decimales"), desplegar todo e imprimir el gas total.

## 4. Paso a paso

### 4.1 Wallets y Safe

1. **Safe:** en app.safe.global, crear un Safe **en la red Polygon** con los tres firmantes y el
   umbral decidido. Anotar su dirección. Mandarle una transacción de prueba pequeña y
   confirmar que los firmantes pueden aprobarla.
2. **Wallet de deploy:** crear una wallet nueva, idealmente en una billetera de hardware.
   Guardar su clave en el keystore cifrado de Hardhat, no en `.env`:

   ```bash
   cd packages/contracts
   npx hardhat keystore set POLYGON_DEPLOYER_PRIVATE_KEY
   ```

3. **Wallets operativas:** una para verificar entidades (la usa el panel de administración) y
   otra para pausar en una emergencia. Guardar sus frases de respaldo fuera de la computadora.
4. Cargar 10 POL en la wallet de deploy.

### 4.2 Deploy

1. Confirmar otra vez la dirección del USDT oficial en polygonscan.com y en tether.to. El
   script rechaza cualquier otra dirección en mainnet.
2. Desplegar:

   ```bash
   cd packages/contracts
   POLYGON_RPC_URL=<RPC con cuenta: Alchemy o dRPC de pago> \
   USDT_ADDRESS=0xc2132D05D31c914a87C6611C10748AEb04B58e8F \
   PLATAFORMA_WALLET=0x<Safe> \
   npx hardhat run scripts/deploy.ts --network polygon
   ```

   Queda `deployments/polygon.json` con las direcciones y el bloque de inicio. Si una
   transacción se traba por el precio del gas, `scripts/reemplazar-tx.mjs` la reenvía.

### 4.3 Verificar el código en Polygonscan

Con `ETHERSCAN_API_KEY` en `packages/contracts/.env` (cuenta gratis en etherscan.io; la misma
clave sirve para Polygon):

```bash
npx hardhat verify --network polygon <direccion de cada implementacion y del certificado>
```

Los proxies se marcan como proxy en la pestaña "Contract" de Polygonscan ("Is this a proxy?").
Sin verificar, ningún comprador puede leer el código: es parte de la confianza del producto.

### 4.4 Traspaso de la administración al Safe

Primero la simulación, que no envía nada. Revisar sobre todo la lista de firmantes:

```bash
SAFE_ADDRESS=0x<Safe> VERIFIER_WALLET=0x<verificador> PAUSER_WALLET=0x<pausa> \
npx hardhat run scripts/traspasar-admin.ts --network polygon
```

Si todo es correcto, repetir con `CONFIRMAR=si`. El script le da el control al Safe, reparte
los roles operativos, relee que el Safe quedó como administrador en los tres contratos y recién
entonces le quita todos los roles al deployer. Desde ese momento:

- Los **upgrades** se preparan con `CONTRACT=<nombre> npx hardhat run scripts/upgrade.ts --network polygon`,
  que despliega la implementación nueva y deja en `upgrades-safe/` un archivo para importar en
  el Transaction Builder del Safe. Los firmantes lo revisan y lo aprueban.
- **Pausar** lo hace la wallet de pausa; **verificar entidades**, la wallet verificadora.

### 4.5 Publicar las direcciones

```bash
npm run contracts:export
npm run frontend:generate
git add packages/contracts/deployments/polygon.json packages/contracts/exported packages/contracts/.openzeppelin
git commit -m "deploy: contratos en Polygon mainnet"
```

`.openzeppelin/` guarda el historial de implementaciones de mainnet; sin ese archivo no se
pueden validar los upgrades futuros. Va en git.

### 4.6 Staging en Amoy

Antes de cambiar producción, la instalación actual de Amoy pasa a ser el ambiente de pruebas
en `staging.valorverde.org`:

1. Crear un servidor chico aparte (~6 USD/mes) con `deploy/setup-servidor.sh`.
2. Copiar el `.env.prod` actual con `APP_DOMAIN=staging.valorverde.org`, restaurar ahí el
   último respaldo de la base, y agregar el registro DNS en Cloudflare.
3. Agregar `https://staging.valorverde.org` a la lista de dominios de Reown.

Desde ahí, todo cambio se prueba primero en staging (Amoy) y después pasa a producción.

### 4.7 Cambiar producción a mainnet

1. Respaldo manual antes de tocar nada: `./deploy/backup.sh`.
2. En `deploy/.env.prod` del servidor de producción:

   ```
   NETWORK_NAME=polygon
   RPC_URL=<RPC con cuenta para Polygon>
   INDEXER_START_BLOCK=<startBlock de deployments/polygon.json>
   INDEXER_CONFIRMATIONS=15
   NEXT_PUBLIC_RPC_URL=<RPC para el navegador>
   ```

3. Vaciar lo que viene de Amoy y no tiene sentido en mainnet: los datos indexados y las
   declaraciones de prueba, que están atadas a transacciones de Amoy. Cuentas, perfiles y
   documentos se conservan:

   ```bash
   dc() { docker compose --env-file deploy/.env.prod -f docker-compose.prod.yml "$@"; }
   dc stop api indexer
   dc run --rm api node scripts/reset-indexed.mjs --yes --incluir-declaraciones
   ```

4. `./deploy/deploy.sh`. El frontend se reconstruye con la red nueva: sin avisos de prueba ni
   faucet, y la wallet pide Polygon.
5. Revisar `/api/health` hasta que el indexer esté al día.

Lo que se conserva: cuentas, perfiles y documentos. Lo que hay que rehacer: cada entidad se
registra otra vez on-chain en mainnet, y Green Foot vuelve a verificar a intermediarios y
transformadores con la wallet verificadora.

### 4.8 Prueba real y apertura

1. Un ciclo completo con wallets propias de Green Foot y montos mínimos: registro, entrega,
   traspaso, transformación, compra de 1 kg, retiro de pagos y una declaración.
2. Revisar la constancia y su verificación pública.
3. Anunciar a los usuarios: fecha, qué cambia, que deben registrarse de nuevo on-chain.

## 5. Si algo sale mal

- **Antes del traspaso al Safe:** el deployer todavía controla todo; se puede pausar o volver
  a desplegar.
- **Después de abrir al público:** procedimientos en `docs/runbook-incidentes.md`. Lo primero
  ante cualquier sospecha sobre los contratos es pausar con la wallet de pausa.
