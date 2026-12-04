import { getDeploymentAddresses } from "@/lib/addresses.server";
import { RoleGate } from "@/components/RoleGate";
import { RegistrarEntregaForm } from "./RegistrarEntregaForm";

export default async function RegistrarEntregaPage({ searchParams }: { searchParams: Promise<{ lote?: string }> }) {
  const deployment = getDeploymentAddresses();
  const { lote } = await searchParams;

  if (!deployment) {
    return <p className="text-neutral-500">Los contratos aún no están desplegados en esta red.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold text-navy">Registrar entrega</h1>
      <p className="text-sm text-neutral-500 max-w-md">
        Quien recibe el material (intermediario o transformador verificado) registra la
        entrega y paga el gas. El separador no paga nada por sus entregas; solo necesitó un poco
        de POL una vez, para registrarse.
      </p>
      <RoleGate role={["intermediario", "transformador"]} registroAddress={deployment.RegistroEntidades}>
        <RegistrarEntregaForm
          custodiaAddress={deployment.TokenCustodia}
          loteInicial={lote && /^\d+$/.test(lote) ? lote : "0"}
        />
      </RoleGate>
    </div>
  );
}
