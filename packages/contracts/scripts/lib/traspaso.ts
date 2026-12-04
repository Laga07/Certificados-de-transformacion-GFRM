// Traspaso de la administracion de los contratos del deployer a un Safe (plan de produccion,
// A5/A6). Lo usan scripts/traspasar-admin.ts y test/Traspaso.test.ts: la misma logica, para
// que lo probado sea exactamente lo que corre en la red.
//
// Orden, pensado para que nunca quede un contrato sin administrador:
//   1. Validar el Safe (tiene codigo en esta red, owners y threshold legibles) y las wallets.
//   2. Otorgar DEFAULT_ADMIN_ROLE al Safe en los tres proxies.
//   3. Otorgar VERIFIER_ROLE / PAUSER_ROLE a las wallets operativas, si se indicaron.
//   4. Apuntar `plataforma` (cobro del 15 %) a la direccion indicada, si se indico.
//   5. RELEER que el Safe es admin en los tres. Si falla en uno solo, se corta aca.
//   6. Recien ahi, el deployer renuncia a sus roles: los operativos solo si hay quien los
//      reemplace, y el de admin al final.
//
// DEFAULT_ADMIN_ROLE autoriza upgrades (_authorizeUpgrade), setPlataforma,
// desplegarCertificado y rescatarRemanente. Si el Safe estuviera mal (otra red, direccion con
// un error de tipeo) y el deployer renunciara, esos contratos quedarian sin administrador
// para siempre: por eso las validaciones del paso 1 y la relectura del paso 5.

const ABI_SAFE = [
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
];

export interface PlanTraspaso {
  safe: string;
  verifier?: string;
  pauser?: string;
  plataforma?: string;
}

export interface OpcionesTraspaso {
  // false = solo mostrar lo que haria (por defecto en el script, sin CONFIRMAR=si).
  ejecutar: boolean;
  log?: (linea: string) => void;
}

export interface ContratosAdministrados {
  registro: any;
  custodia: any;
  mercado: any;
}

export interface ResultadoTraspaso {
  safe: string;
  owners: string[];
  threshold: bigint;
  acciones: string[];
  advertencias: string[];
}

export async function traspasarAdministracion(
  ethers: any,
  admin: any,
  contratos: ContratosAdministrados,
  plan: PlanTraspaso,
  opciones: OpcionesTraspaso,
): Promise<ResultadoTraspaso> {
  const log = opciones.log ?? console.log;
  const { registro, custodia, mercado } = contratos;
  const acciones: string[] = [];
  const advertencias: string[] = [];

  // ---- 1. validaciones ----
  const safe = ethers.getAddress(plan.safe);
  const deployer = ethers.getAddress(admin.address);
  if (safe === deployer) throw new Error("El Safe no puede ser la misma wallet del deployer.");
  const codigo = await ethers.provider.getCode(safe);
  if (codigo === "0x") {
    throw new Error(
      `${safe} no tiene codigo en esta red: no es un Safe desplegado aca (¿otra red, o un error de tipeo?). No se toca nada.`,
    );
  }
  let owners: string[];
  let threshold: bigint;
  try {
    const contratoSafe = new ethers.Contract(safe, ABI_SAFE, ethers.provider);
    owners = (await contratoSafe.getOwners()).map((o: string) => ethers.getAddress(o));
    threshold = await contratoSafe.getThreshold();
  } catch {
    throw new Error(`${safe} tiene codigo pero no responde como un Safe (getOwners/getThreshold). No se toca nada.`);
  }
  log(`Safe ${safe}: ${threshold} de ${owners.length} firmas`);
  for (const o of owners) log(`  firmante ${o}`);
  if (threshold < 2n) advertencias.push(`El Safe pide ${threshold} firma(s): con 1 sola no es un multisig real.`);
  if (owners.includes(deployer)) advertencias.push("El deployer es uno de los firmantes del Safe: conviene sacarlo.");

  const verifier = plan.verifier ? ethers.getAddress(plan.verifier) : undefined;
  const pauser = plan.pauser ? ethers.getAddress(plan.pauser) : undefined;
  const plataforma = plan.plataforma ? ethers.getAddress(plan.plataforma) : undefined;
  for (const [nombre, w] of [
    ["VERIFIER_WALLET", verifier],
    ["PAUSER_WALLET", pauser],
  ] as const) {
    if (w && w === deployer) throw new Error(`${nombre} no puede ser el deployer: justamente se le quitan los roles.`);
  }

  const ADMIN = await registro.DEFAULT_ADMIN_ROLE();
  const VERIFIER = await registro.VERIFIER_ROLE();
  const PAUSER_CUSTODIA = await custodia.PAUSER_ROLE();
  const PAUSER_MERCADO = await mercado.PAUSER_ROLE();
  const proxies = [
    ["RegistroEntidades", registro],
    ["TokenCustodia", custodia],
    ["MercadoCertificados", mercado],
  ] as const;

  async function paso(descripcion: string, enviar: () => Promise<any>) {
    acciones.push(descripcion);
    if (!opciones.ejecutar) {
      log(`  [simulado] ${descripcion}`);
      return;
    }
    const tx = await enviar();
    await tx.wait();
    log(`  ${descripcion} (${tx.hash})`);
  }

  async function otorgar(nombre: string, contrato: any, rol: string, nombreRol: string, destino: string) {
    if (await contrato.hasRole(rol, destino)) {
      log(`  ${nombre}.${nombreRol} ya lo tiene ${destino}`);
      return;
    }
    await paso(`${nombre}: otorgar ${nombreRol} a ${destino}`, () => contrato.connect(admin).grantRole(rol, destino));
  }

  async function renunciar(nombre: string, contrato: any, rol: string, nombreRol: string) {
    if (!(await contrato.hasRole(rol, deployer))) return;
    await paso(`${nombre}: el deployer renuncia a ${nombreRol}`, () => contrato.connect(admin).renounceRole(rol, deployer));
  }

  for (const [nombre, contrato] of proxies) {
    if (!(await contrato.hasRole(ADMIN, deployer)) && !(await contrato.hasRole(ADMIN, safe))) {
      throw new Error(`${nombre}: el deployer no es admin y el Safe tampoco. Revisar a mano antes de seguir.`);
    }
  }

  log(opciones.ejecutar ? "Ejecutando:" : "Simulacion (sin CONFIRMAR=si no se envia nada):");

  // ---- 2. admin al Safe ----
  for (const [nombre, contrato] of proxies) await otorgar(nombre, contrato, ADMIN, "DEFAULT_ADMIN_ROLE", safe);

  // ---- 3. roles operativos ----
  if (verifier) await otorgar("RegistroEntidades", registro, VERIFIER, "VERIFIER_ROLE", verifier);
  if (pauser) {
    await otorgar("TokenCustodia", custodia, PAUSER_CUSTODIA, "PAUSER_ROLE", pauser);
    await otorgar("MercadoCertificados", mercado, PAUSER_MERCADO, "PAUSER_ROLE", pauser);
  }

  // ---- 4. plataforma ----
  if (plataforma) {
    const actual = ethers.getAddress(await mercado.plataforma());
    if (actual === plataforma) log(`  MercadoCertificados.plataforma ya es ${plataforma}`);
    else await paso(`MercadoCertificados: plataforma ${actual} -> ${plataforma}`, () => mercado.connect(admin).setPlataforma(plataforma));
  }

  if (!opciones.ejecutar) {
    // En la simulacion el Safe todavia no es admin: se listan las renuncias que vendrian.
    const renuncias: string[] = [];
    if (verifier && (await registro.hasRole(VERIFIER, deployer))) {
      renuncias.push("RegistroEntidades: el deployer renuncia a VERIFIER_ROLE");
    }
    if (pauser && (await custodia.hasRole(PAUSER_CUSTODIA, deployer))) {
      renuncias.push("TokenCustodia: el deployer renuncia a PAUSER_ROLE");
    }
    if (pauser && (await mercado.hasRole(PAUSER_MERCADO, deployer))) {
      renuncias.push("MercadoCertificados: el deployer renuncia a PAUSER_ROLE");
    }
    for (const [nombre, contrato] of proxies) {
      if (await contrato.hasRole(ADMIN, deployer)) renuncias.push(`${nombre}: el deployer renuncia a DEFAULT_ADMIN_ROLE`);
    }
    for (const r of renuncias) {
      acciones.push(r);
      log(`  [simulado] ${r}`);
    }
    if (!verifier && (await registro.hasRole(VERIFIER, deployer))) {
      advertencias.push("Sin VERIFIER_WALLET: el deployer conservaria VERIFIER_ROLE en RegistroEntidades.");
    }
    if (!pauser && ((await custodia.hasRole(PAUSER_CUSTODIA, deployer)) || (await mercado.hasRole(PAUSER_MERCADO, deployer)))) {
      advertencias.push("Sin PAUSER_WALLET: el deployer conservaria PAUSER_ROLE.");
    }
    return { safe, owners, threshold, acciones, advertencias: finalizar(advertencias, log) };
  }

  // ---- 5. releer ----
  for (const [nombre, contrato] of proxies) {
    if (!(await contrato.hasRole(ADMIN, safe))) {
      throw new Error(`${nombre}: el Safe NO figura como admin despues de otorgarlo. El deployer conserva sus roles.`);
    }
  }

  // ---- 6. renuncias del deployer ----
  if (verifier) await renunciar("RegistroEntidades", registro, VERIFIER, "VERIFIER_ROLE");
  else if (await registro.hasRole(VERIFIER, deployer)) {
    advertencias.push("Sin VERIFIER_WALLET: el deployer conserva VERIFIER_ROLE en RegistroEntidades.");
  }
  if (pauser) {
    await renunciar("TokenCustodia", custodia, PAUSER_CUSTODIA, "PAUSER_ROLE");
    await renunciar("MercadoCertificados", mercado, PAUSER_MERCADO, "PAUSER_ROLE");
  } else if ((await custodia.hasRole(PAUSER_CUSTODIA, deployer)) || (await mercado.hasRole(PAUSER_MERCADO, deployer))) {
    advertencias.push("Sin PAUSER_WALLET: el deployer conserva PAUSER_ROLE.");
  }
  for (const [nombre, contrato] of proxies) await renunciar(nombre, contrato, ADMIN, "DEFAULT_ADMIN_ROLE");

  return { safe, owners, threshold, acciones, advertencias: finalizar(advertencias, log) };
}

function finalizar(advertencias: string[], log: (linea: string) => void) {
  for (const a of advertencias) log(`ATENCION: ${a}`);
  return advertencias;
}
