// Lote de transacciones en el formato que importa la app "Transaction Builder" del Safe
// (app.safe.global → Apps → Transaction Builder → arrastrar el .json). Cuando el admin de los
// contratos es un Safe, el deployer ya no puede ejecutar upgrades ni setPlataforma: los scripts
// preparan el lote, los firmantes lo revisan y lo aprueban en la app.

export interface TransaccionSafe {
  to: string;
  value?: string;
  data: string;
  descripcion?: string;
}

export function loteTransactionBuilder(datos: {
  chainId: bigint | number;
  nombre: string;
  descripcion: string;
  safe?: string;
  transacciones: TransaccionSafe[];
}) {
  return {
    version: "1.0",
    chainId: String(datos.chainId),
    createdAt: Date.now(),
    meta: {
      name: datos.nombre,
      description: datos.descripcion,
      txBuilderVersion: "1.16.5",
      createdFromSafeAddress: datos.safe ?? "",
      createdFromOwnerAddress: "",
    },
    transactions: datos.transacciones.map((t) => ({
      to: t.to,
      value: t.value ?? "0",
      data: t.data,
      contractMethod: null,
      contractInputsValues: null,
    })),
  };
}
