import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import hre, { network } from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";

// Uso:
//   Redes de prueba: npx hardhat run scripts/deploy.ts --network amoy
//     (despliega MockUSDT con faucet; plataforma = deployer salvo PLATAFORMA_WALLET)
//   Polygon mainnet: USDT_ADDRESS=0xc2132D05D31c914a87C6611C10748AEb04B58e8F PLATAFORMA_WALLET=0x<Safe> \
//                    npx hardhat run scripts/deploy.ts --network polygon
//   Ensayo sobre una copia local de mainnet (no gasta nada): mismas variables y --network polygonFork
// Pasos completos y orden en docs/migracion-mainnet.md.

const POLYGON_MAINNET = BigInt(137);
// USDT oficial de Polygon PoS. Conservo la direccion al pasar a USDT0 (2025). Confirmarla otra
// vez en polygonscan.com y en tether.to antes del deploy real.
const USDT_POLYGON = "0xc2132D05D31c914a87C6611C10748AEb04B58e8F";

// Catalogo inicial de materiales (Material enum en TiposComunes.sol) -- orden fijo, append-only.
const MATERIALES = [
  { indice: 0, nombre: "Certificado Plastico", simbolo: "CERT-PLAST" },
  { indice: 1, nombre: "Certificado Carton y Papel", simbolo: "CERT-CART" },
  { indice: 2, nombre: "Certificado Tetrapack", simbolo: "CERT-TETRA" },
  { indice: 3, nombre: "Certificado Vidrio", simbolo: "CERT-VIDRIO" },
  { indice: 4, nombre: "Certificado Metales", simbolo: "CERT-METAL" },
];

async function main() {
  const connection = await network.create();
  const { ethers } = connection;
  const upgradesApi = await upgrades(hre, connection);

  const [deployer] = await ethers.getSigners();
  console.log(`Desplegando en la red "${connection.networkName}" con la cuenta ${deployer.address}`);

  // Se toma ANTES de la primera transaccion, no despues de la ultima -- el indexer arranca
  // su backfill en este bloque, y varios eventos de dominio (CertificadoDesplegado) se
  // emiten durante este mismo script (el loop de abajo). Tomarlo al final (como estaba
  // antes) hacia que el indexer arrancara justo donde termino el deploy y se perdiera todo
  // lo que paso durante el -- paso real en el primer deploy a Amoy (4 de 5
  // CertificadoDesplegado nunca se indexaron).
  const startBlock = await ethers.provider.getBlockNumber();
  const chainId = (await ethers.provider.getNetwork()).chainId;
  const esMainnet = chainId === POLYGON_MAINNET;

  // Mainnet: el USDT real y una wallet de plataforma explicita (el Safe de la empresa). Nunca
  // MockUSDT (cualquiera podria "acuñar" USDT de mentira y comprar certificados con eso) ni el
  // deployer como plataforma.
  if (esMainnet && !process.env.USDT_ADDRESS) {
    throw new Error(`En Polygon mainnet hay que pasar USDT_ADDRESS (USDT oficial: ${USDT_POLYGON}).`);
  }
  if (esMainnet && !process.env.PLATAFORMA_WALLET) {
    throw new Error("En Polygon mainnet hay que pasar PLATAFORMA_WALLET (el Safe que cobra el 15 %).");
  }
  const plataforma = process.env.PLATAFORMA_WALLET ? ethers.getAddress(process.env.PLATAFORMA_WALLET) : deployer.address;

  // 1) USDT: el real (USDT_ADDRESS) o MockUSDT con faucet en redes de prueba
  let usdtAddress: string;
  let usdtEsMock: boolean;
  if (process.env.USDT_ADDRESS) {
    usdtAddress = ethers.getAddress(process.env.USDT_ADDRESS);
    if ((await ethers.provider.getCode(usdtAddress)) === "0x") {
      throw new Error(`USDT_ADDRESS ${usdtAddress} no tiene codigo en esta red.`);
    }
    const erc20 = new ethers.Contract(
      usdtAddress,
      ["function decimals() view returns (uint8)", "function symbol() view returns (string)"],
      ethers.provider,
    );
    const [decimales, simbolo] = await Promise.all([erc20.decimals(), erc20.symbol()]);
    // El contrato asume 6 decimales (precios en USDT con 6 decimales, igual que MockUSDT).
    if (Number(decimales) !== 6) throw new Error(`${usdtAddress} tiene ${decimales} decimales; se esperaban 6.`);
    if (esMainnet && usdtAddress !== ethers.getAddress(USDT_POLYGON)) {
      throw new Error(`USDT_ADDRESS no es el USDT oficial de Polygon (${USDT_POLYGON}).`);
    }
    usdtEsMock = false;
    console.log(`USDT existente: ${usdtAddress} (${simbolo}, ${decimales} decimales)`);
  } else {
    const MockUSDT = await ethers.getContractFactory("MockUSDT");
    const usdt = await MockUSDT.deploy(deployer.address);
    await usdt.waitForDeployment();
    usdtAddress = await usdt.getAddress();
    usdtEsMock = true;
    console.log(`MockUSDT desplegado en ${usdtAddress}`);
  }

  // 2) RegistroEntidades (proxy UUPS)
  const RegistroEntidades = await ethers.getContractFactory("RegistroEntidades");
  const registro = await upgradesApi.deployProxy(RegistroEntidades, [deployer.address]);
  await registro.waitForDeployment();
  const registroAddress = await registro.getAddress();
  console.log(`RegistroEntidades (proxy) desplegado en ${registroAddress}`);

  // 3) TokenCustodia (proxy UUPS)
  const TokenCustodia = await ethers.getContractFactory("TokenCustodia");
  const tokenCustodia = await upgradesApi.deployProxy(TokenCustodia, [deployer.address, registroAddress]);
  await tokenCustodia.waitForDeployment();
  const tokenCustodiaAddress = await tokenCustodia.getAddress();
  console.log(`TokenCustodia (proxy) desplegado en ${tokenCustodiaAddress}`);

  // 4) CertificadoTransformacion -- implementacion unica que se clona por material (EIP-1167).
  // No es un proxy UUPS: es la plantilla que MercadoCertificados.desplegarCertificado() clona.
  const CertificadoTransformacion = await ethers.getContractFactory("CertificadoTransformacion");
  const certificadoImpl = await CertificadoTransformacion.deploy();
  await certificadoImpl.waitForDeployment();
  const certificadoImplAddress = await certificadoImpl.getAddress();
  console.log(`CertificadoTransformacion (implementacion para clones) desplegado en ${certificadoImplAddress}`);

  // 5) MercadoCertificados (proxy UUPS)
  const MercadoCertificados = await ethers.getContractFactory("MercadoCertificados");
  const mercado = await upgradesApi.deployProxy(MercadoCertificados, [
    deployer.address,
    registroAddress,
    tokenCustodiaAddress,
    usdtAddress,
    certificadoImplAddress,
    plataforma, // PLATAFORMA_WALLET, o el deployer en redes de prueba
  ]);
  await mercado.waitForDeployment();
  const mercadoAddress = await mercado.getAddress();
  console.log(`MercadoCertificados (proxy) desplegado en ${mercadoAddress}`);

  // 6) Wiring de roles: sin esto, MercadoCertificados no puede consumir lotes al transformar.
  const MERCADO_ROLE = await tokenCustodia.MERCADO_ROLE();
  const wireTx = await tokenCustodia.connect(deployer).grantRole(MERCADO_ROLE, mercadoAddress);
  await wireTx.wait();
  console.log(`MERCADO_ROLE otorgado a MercadoCertificados (${mercadoAddress}) en TokenCustodia`);

  // 7) Desplegar el clone de certificado para cada material del catalogo inicial.
  const direccionesCertificados: Record<string, string> = {};
  for (const material of MATERIALES) {
    const tx = await mercado.connect(deployer).desplegarCertificado(material.indice, material.nombre, material.simbolo);
    const receipt = await tx.wait();
    const evento = receipt?.logs
      .map((log: any) => {
        try {
          return mercado.interface.parseLog(log);
        } catch {
          return null;
        }
      })
      .find((parsed: any) => parsed?.name === "CertificadoDesplegado");
    const cloneAddress = evento?.args?.clone as string;
    direccionesCertificados[material.simbolo] = cloneAddress;
    console.log(`Certificado ${material.simbolo} (material ${material.indice}) desplegado en ${cloneAddress}`);
  }

  const output = {
    network: connection.networkName,
    chainId: Number(chainId),
    deployer: deployer.address,
    startBlock,
    contracts: {
      // USDT es la clave que leen backend y frontend; MockUSDT se mantiene en redes de prueba
      // para la pagina del faucet y por compatibilidad con deployments anteriores.
      USDT: { address: usdtAddress, mock: usdtEsMock },
      ...(usdtEsMock ? { MockUSDT: { address: usdtAddress } } : {}),
      RegistroEntidades: { address: registroAddress },
      TokenCustodia: { address: tokenCustodiaAddress },
      CertificadoTransformacionImpl: { address: certificadoImplAddress },
      MercadoCertificados: { address: mercadoAddress },
      Certificados: direccionesCertificados,
    },
  };

  const deploymentsDir = path.join(import.meta.dirname, "..", "deployments");
  await mkdir(deploymentsDir, { recursive: true });
  const outputPath = path.join(deploymentsDir, `${connection.networkName}.json`);
  await writeFile(outputPath, JSON.stringify(output, null, 2));
  console.log(`Direcciones guardadas en ${outputPath}`);
  // Gas total del deploy (para presupuestar el POL de mainnet): todas las transacciones que el
  // deployer mando desde startBlock.
  const ultimo = await ethers.provider.getBlockNumber();
  let gasTotal = BigInt(0);
  let costoTotal = BigInt(0);
  let transacciones = 0;
  for (let b = startBlock + 1; b <= ultimo; b++) {
    const bloque = await ethers.provider.getBlock(b, true);
    for (const tx of bloque?.prefetchedTransactions ?? []) {
      if (tx.from.toLowerCase() !== deployer.address.toLowerCase()) continue;
      const recibo = await ethers.provider.getTransactionReceipt(tx.hash);
      if (!recibo) continue;
      transacciones += 1;
      gasTotal += recibo.gasUsed;
      costoTotal += recibo.gasUsed * (recibo.gasPrice ?? BigInt(0));
    }
  }
  console.log(`Gas del deploy: ${gasTotal} en ${transacciones} transacciones (${ethers.formatEther(costoTotal)} POL a los precios pagados)`);

  if (esMainnet) {
    console.log(
      "IMPORTANTE: el deployer todavia tiene todos los roles. Siguiente paso, antes de operar: " +
        "scripts/traspasar-admin.ts con SAFE_ADDRESS, VERIFIER_WALLET y PAUSER_WALLET (ver docs/migracion-mainnet.md).",
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
