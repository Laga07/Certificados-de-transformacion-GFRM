"use client";

import { useEffect } from "react";
import { useAccount } from "wagmi";
import {
  mercadoCertificadosAbi,
  tokenCustodiaAbi,
  useReadMercadoCertificadosHasRole,
  useReadMercadoCertificadosPaused,
  useReadMercadoCertificadosPauserRole,
  useReadTokenCustodiaHasRole,
  useReadTokenCustodiaPaused,
  useReadTokenCustodiaPauserRole,
} from "@/lib/generated";
import { TxButton } from "@/components/TxButton";
import { useEscribir } from "@/lib/useEscribir";
import { useTxReceipt } from "@/lib/useTxReceipt";

// Freno de emergencia (docs/runbook-incidentes.md, 4.3). Lo usa la wallet con PAUSER_ROLE; no
// depende de que los contratos esten verificados en Polygonscan.

export function PausaContratos({
  custodiaAddress,
  mercadoAddress,
}: {
  custodiaAddress: `0x${string}`;
  mercadoAddress: `0x${string}`;
}) {
  const { isConnected } = useAccount();
  if (!isConnected) {
    return <p className="text-sm text-neutral-500">Conectá la wallet de pausa para ver y cambiar el estado.</p>;
  }
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <PausaCustodia address={custodiaAddress} />
      <PausaMercado address={mercadoAddress} />
    </div>
  );
}

function PausaCustodia({ address }: { address: `0x${string}` }) {
  const { address: cuenta } = useAccount();
  const pausado = useReadTokenCustodiaPaused({ address, query: { refetchInterval: 15_000 } });
  const rol = useReadTokenCustodiaPauserRole({ address });
  const tieneRol = useReadTokenCustodiaHasRole({
    address,
    args: rol.data && cuenta ? ([rol.data, cuenta] as const) : undefined,
    query: { enabled: Boolean(rol.data && cuenta) },
  });
  const pausar = useEscribir(tokenCustodiaAbi, "pause");
  const reanudar = useEscribir(tokenCustodiaAbi, "unpause");
  return (
    <TarjetaPausa
      nombre="TokenCustodia"
      detiene="Entregas, traspasos, unir y dividir lotes, y el consumo de lotes al transformar."
      pausado={pausado.data}
      tieneRol={tieneRol.data}
      refrescar={() => pausado.refetch()}
      pausar={{ ...pausar, enviar: () => pausar.enviar(address, []) }}
      reanudar={{ ...reanudar, enviar: () => reanudar.enviar(address, []) }}
    />
  );
}

function PausaMercado({ address }: { address: `0x${string}` }) {
  const { address: cuenta } = useAccount();
  const pausado = useReadMercadoCertificadosPaused({ address, query: { refetchInterval: 15_000 } });
  const rol = useReadMercadoCertificadosPauserRole({ address });
  const tieneRol = useReadMercadoCertificadosHasRole({
    address,
    args: rol.data && cuenta ? ([rol.data, cuenta] as const) : undefined,
    query: { enabled: Boolean(rol.data && cuenta) },
  });
  const pausar = useEscribir(mercadoCertificadosAbi, "pause");
  const reanudar = useEscribir(mercadoCertificadosAbi, "unpause");
  return (
    <TarjetaPausa
      nombre="MercadoCertificados"
      detiene="Transformaciones, compras de certificados y retiros de certificados para declaraciones."
      pausado={pausado.data}
      tieneRol={tieneRol.data}
      refrescar={() => pausado.refetch()}
      pausar={{ ...pausar, enviar: () => pausar.enviar(address, []) }}
      reanudar={{ ...reanudar, enviar: () => reanudar.enviar(address, []) }}
    />
  );
}

interface Accion {
  enviar: () => void;
  data: `0x${string}` | undefined;
  isPending: boolean;
  error: Error | null;
}

function TarjetaPausa({
  nombre,
  detiene,
  pausado,
  tieneRol,
  refrescar,
  pausar,
  reanudar,
}: {
  nombre: string;
  detiene: string;
  pausado: boolean | undefined;
  tieneRol: boolean | undefined;
  refrescar: () => void;
  pausar: Accion;
  reanudar: Accion;
}) {
  const accion = pausado ? reanudar : pausar;
  const recibo = useTxReceipt(accion.data);

  useEffect(() => {
    if (recibo.isSuccess) refrescar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recibo.isSuccess]);

  return (
    <section
      className={`border-2 p-5 flex flex-col gap-3 ${pausado ? "border-red-500 bg-red-50" : "border-neutral-300 bg-white"}`}
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading font-semibold text-navy">{nombre}</h2>
        <span
          className={`label-mono px-2 py-0.5 border ${pausado ? "border-red-600 text-red-700" : "border-forest text-forest"}`}
        >
          {pausado === undefined ? "Consultando…" : pausado ? "Pausado" : "Operando"}
        </span>
      </div>
      <p className="text-sm text-foreground/70">
        <strong>Pausar detiene:</strong> {detiene}
      </p>
      {tieneRol === false ? (
        <p className="text-sm text-amber-800">
          La wallet conectada no tiene PAUSER_ROLE en este contrato. Conectá la wallet de pausa.
        </p>
      ) : (
        <TxButton
          onClick={accion.enviar}
          isPending={accion.isPending}
          isConfirming={recibo.isConfirming}
          isSuccess={recibo.isSuccess}
          error={accion.error ?? recibo.revertedError}
          disabled={pausado === undefined || tieneRol !== true}
        >
          {pausado ? `Reanudar ${nombre}` : `Pausar ${nombre}`}
        </TxButton>
      )}
    </section>
  );
}
