import { getDeploymentAddresses } from "@/lib/addresses.server";
import { PausaContratos } from "./PausaContratos";

export const metadata = { title: "Freno de emergencia" };

// Solo cuentas ADMIN (proxy.ts protege /admin). Ademas, cada boton exige que la wallet
// conectada tenga PAUSER_ROLE en ese contrato.
export default function EmergenciaPage() {
  const deployment = getDeploymentAddresses();
  if (!deployment) {
    return <p className="text-neutral-500">Los contratos aún no están desplegados en esta red.</p>;
  }

  return (
    <div className="flex flex-col gap-6 max-w-4xl">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold text-navy">Freno de emergencia</h1>
        <p className="text-sm text-foreground/70 max-w-2xl">
          Ante cualquier sospecha de un error o un ataque en los contratos, pausá los dos. Pausar no
          borra nada y se deshace con el mismo botón. Después seguí el procedimiento del runbook de
          incidentes.
        </p>
        <p className="text-sm text-foreground/70 max-w-2xl">
          <strong>Lo que la pausa no detiene:</strong> el retiro de pagos ya acreditados (nadie queda
          con su dinero atrapado) y los registros de entidades. Para sacar a una entidad puntual,
          desactivala desde la revisión de entidades.
        </p>
      </div>
      <PausaContratos custodiaAddress={deployment.TokenCustodia} mercadoAddress={deployment.MercadoCertificados} />
    </div>
  );
}
