import { getDeploymentAddresses } from "@/lib/addresses.server";
import { RoleGate } from "@/components/RoleGate";
import { TransformarForm } from "./TransformarForm";

export default async function TransformarPage({ searchParams }: { searchParams: Promise<{ lotes?: string }> }) {
  const deployment = getDeploymentAddresses();
  const { lotes } = await searchParams;

  if (!deployment) {
    return <p className="text-neutral-500">Los contratos aún no están desplegados en esta red.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold text-navy">Registrar transformación</h1>
      <p className="text-sm text-neutral-500 max-w-md">
        Consumís los lotes que tenés en custodia y declarás cuántos kg transformaste
        efectivamente — la diferencia es tu propia merma. Esto acuña el Certificado de
        Transformación disponible para la venta primaria, al precio que fijes acá.
      </p>
      <RoleGate role="transformador" registroAddress={deployment.RegistroEntidades}>
        <TransformarForm
          mercadoAddress={deployment.MercadoCertificados}
          lotesInicial={lotes && /^[\d,\s]+$/.test(lotes) ? lotes : ""}
        />
      </RoleGate>
    </div>
  );
}
