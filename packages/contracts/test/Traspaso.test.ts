import { expect } from "chai";
import hre, { network } from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import { traspasarAdministracion } from "../scripts/lib/traspaso.js";

// Traspaso de la administracion a un Safe (scripts/traspasar-admin.ts). Se prueba la misma
// funcion que corre el script, contra un MockSafe que expone getOwners/getThreshold y ejecuta
// llamadas en nombre del Safe.

const connection = await network.create();
const { ethers } = connection;
const upgradesApi = await upgrades(hre, connection);

const silencio = () => {};

async function fixture() {
  const [deployer, firmante1, firmante2, firmante3, verifier, pauser, otraCuenta] = await ethers.getSigners();

  const registro = await upgradesApi.deployProxy(await ethers.getContractFactory("RegistroEntidades"), [deployer.address]);
  const custodia = await upgradesApi.deployProxy(await ethers.getContractFactory("TokenCustodia"), [
    deployer.address,
    await registro.getAddress(),
  ]);
  const usdt = await (await ethers.getContractFactory("MockUSDT")).deploy(deployer.address);
  const certImpl = await (await ethers.getContractFactory("CertificadoTransformacion")).deploy();
  const mercado = await upgradesApi.deployProxy(await ethers.getContractFactory("MercadoCertificados"), [
    deployer.address,
    await registro.getAddress(),
    await custodia.getAddress(),
    await usdt.getAddress(),
    await certImpl.getAddress(),
    deployer.address,
  ]);
  await custodia.connect(deployer).grantRole(await custodia.MERCADO_ROLE(), await mercado.getAddress());

  const safe = await (await ethers.getContractFactory("MockSafe")).deploy(
    [firmante1.address, firmante2.address, firmante3.address],
    2,
  );
  const safeAddress = await safe.getAddress();

  return {
    deployer,
    firmante1,
    verifier,
    pauser,
    otraCuenta,
    registro,
    custodia,
    mercado,
    safe,
    safeAddress,
    contratos: { registro, custodia, mercado },
  };
}

describe("Traspaso de la administracion a un Safe", function () {
  it("la simulacion lista las acciones y no cambia nada", async function () {
    const f = await fixture();
    const ADMIN = await f.registro.DEFAULT_ADMIN_ROLE();

    const r = await traspasarAdministracion(
      ethers,
      f.deployer,
      f.contratos,
      { safe: f.safeAddress, verifier: f.verifier.address, pauser: f.pauser.address },
      { ejecutar: false, log: silencio },
    );

    expect(r.threshold).to.equal(2n);
    expect(r.owners).to.have.length(3);
    expect(r.acciones.filter((a) => a.includes("otorgar DEFAULT_ADMIN_ROLE"))).to.have.length(3);
    expect(r.acciones.filter((a) => a.includes("renuncia a DEFAULT_ADMIN_ROLE"))).to.have.length(3);
    expect(await f.mercado.hasRole(ADMIN, f.safeAddress)).to.equal(false);
    expect(await f.mercado.hasRole(ADMIN, f.deployer.address)).to.equal(true);
  });

  it("deja al Safe como unico admin y al deployer sin ningun rol", async function () {
    const f = await fixture();
    await traspasarAdministracion(
      ethers,
      f.deployer,
      f.contratos,
      { safe: f.safeAddress, verifier: f.verifier.address, pauser: f.pauser.address, plataforma: f.safeAddress },
      { ejecutar: true, log: silencio },
    );

    const ADMIN = await f.registro.DEFAULT_ADMIN_ROLE();
    for (const c of [f.registro, f.custodia, f.mercado]) {
      expect(await c.hasRole(ADMIN, f.safeAddress)).to.equal(true);
      expect(await c.hasRole(ADMIN, f.deployer.address)).to.equal(false);
    }
    expect(await f.registro.hasRole(await f.registro.VERIFIER_ROLE(), f.deployer.address)).to.equal(false);
    expect(await f.registro.hasRole(await f.registro.VERIFIER_ROLE(), f.verifier.address)).to.equal(true);
    expect(await f.custodia.hasRole(await f.custodia.PAUSER_ROLE(), f.deployer.address)).to.equal(false);
    expect(await f.mercado.hasRole(await f.mercado.PAUSER_ROLE(), f.pauser.address)).to.equal(true);
    expect(await f.mercado.plataforma()).to.equal(f.safeAddress);
    // MercadoCertificados sigue pudiendo consumir lotes.
    expect(await f.custodia.hasRole(await f.custodia.MERCADO_ROLE(), await f.mercado.getAddress())).to.equal(true);

    // El deployer ya no puede nada; la wallet de pausa si puede pausar.
    await expect(f.mercado.connect(f.deployer).setPlataforma(f.deployer.address)).to.be.revertedWithCustomError(
      f.mercado,
      "AccessControlUnauthorizedAccount",
    );
    await expect(f.mercado.connect(f.deployer).pause()).to.be.revertedWithCustomError(
      f.mercado,
      "AccessControlUnauthorizedAccount",
    );
    await f.mercado.connect(f.pauser).pause();
    expect(await f.mercado.paused()).to.equal(true);
  });

  it("despues del traspaso, los upgrades solo salen desde el Safe", async function () {
    const f = await fixture();
    await traspasarAdministracion(
      ethers,
      f.deployer,
      f.contratos,
      { safe: f.safeAddress, verifier: f.verifier.address, pauser: f.pauser.address },
      { ejecutar: true, log: silencio },
    );
    const mercadoAddress = await f.mercado.getAddress();
    const Factory = await ethers.getContractFactory("MercadoCertificados");

    // El deployer (camino directo de scripts/upgrade.ts) es rechazado.
    let rechazado = false;
    try {
      await upgradesApi.upgradeProxy(mercadoAddress, Factory);
    } catch {
      rechazado = true;
    }
    expect(rechazado).to.equal(true);

    // Camino del Safe: prepareUpgrade + upgradeToAndCall ejecutado por el Safe.
    const impl = String(await upgradesApi.prepareUpgrade(mercadoAddress, Factory, { kind: "uups" }));
    const data = f.mercado.interface.encodeFunctionData("upgradeToAndCall", [impl, "0x"]);
    await f.safe.connect(f.firmante1).ejecutar(mercadoAddress, data);
    expect(await upgradesApi.erc1967.getImplementationAddress(mercadoAddress)).to.equal(impl);

    // Y el Safe puede mover la plataforma.
    const setData = f.mercado.interface.encodeFunctionData("setPlataforma", [f.otraCuenta.address]);
    await f.safe.connect(f.firmante1).ejecutar(mercadoAddress, setData);
    expect(await f.mercado.plataforma()).to.equal(f.otraCuenta.address);
  });

  it("rechaza una direccion sin codigo (no es un Safe) sin tocar nada", async function () {
    const f = await fixture();
    let error = "";
    try {
      await traspasarAdministracion(ethers, f.deployer, f.contratos, { safe: f.otraCuenta.address }, { ejecutar: true, log: silencio });
    } catch (e) {
      error = (e as Error).message;
    }
    expect(error).to.match(/no tiene codigo/);
    expect(await f.mercado.hasRole(await f.mercado.DEFAULT_ADMIN_ROLE(), f.deployer.address)).to.equal(true);
  });

  it("rechaza un contrato que no responde como Safe", async function () {
    const f = await fixture();
    let error = "";
    try {
      await traspasarAdministracion(
        ethers,
        f.deployer,
        f.contratos,
        { safe: await f.registro.getAddress() },
        { ejecutar: true, log: silencio },
      );
    } catch (e) {
      error = (e as Error).message;
    }
    expect(error).to.match(/no responde como un Safe/);
  });

  it("sin wallets operativas, el deployer conserva verificar y pausar, y lo advierte", async function () {
    const f = await fixture();
    const r = await traspasarAdministracion(ethers, f.deployer, f.contratos, { safe: f.safeAddress }, { ejecutar: true, log: silencio });

    expect(await f.mercado.hasRole(await f.mercado.DEFAULT_ADMIN_ROLE(), f.deployer.address)).to.equal(false);
    expect(await f.registro.hasRole(await f.registro.VERIFIER_ROLE(), f.deployer.address)).to.equal(true);
    expect(await f.mercado.hasRole(await f.mercado.PAUSER_ROLE(), f.deployer.address)).to.equal(true);
    expect(r.advertencias.join(" ")).to.match(/VERIFIER_ROLE/).and.match(/PAUSER_ROLE/);
  });

  it("se puede volver a correr: la segunda vez no hay nada que hacer", async function () {
    const f = await fixture();
    const plan = { safe: f.safeAddress, verifier: f.verifier.address, pauser: f.pauser.address };
    await traspasarAdministracion(ethers, f.deployer, f.contratos, plan, { ejecutar: true, log: silencio });

    // Ya sin roles, el deployer solo puede comprobar que todo quedo bien.
    const r = await traspasarAdministracion(ethers, f.deployer, f.contratos, plan, { ejecutar: true, log: silencio });
    expect(r.acciones).to.deep.equal([]);
  });
});
