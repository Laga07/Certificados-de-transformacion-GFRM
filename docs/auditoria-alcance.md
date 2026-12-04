# Alcance para la auditoría externa de los contratos

Documento para mandar a las firmas o auditores independientes al pedir cotización. Resume qué
auditar, cómo funciona el sistema, qué se asume y qué preguntas concretas queremos que
respondan. Preparado el 2026-12-04.

**Repositorio:** github.com/Laga07/Certificados-de-transformacion-GFRM (público).
**Commit a auditar:** se fija al contratar, con una etiqueta `auditoria-v1`. Cualquier cambio
posterior a ese commit queda fuera del informe.

---

## 1. Qué se audita

Carpeta `packages/contracts/contracts/`, Solidity 0.8.24, OpenZeppelin 5, compilado con
`viaIR` y `evmVersion: cancun`.

| Contrato | Líneas de código* | Qué hace |
|---|---|---|
| `RegistroEntidades.sol` | 278 | Registro de separadores, intermediarios, transformadores y compradores; verificación y desactivación por `VERIFIER_ROLE`. Proxy UUPS. |
| `TokenCustodia.sol` | 488 | Lotes de material como ERC-1155 no transferible: entregas, traspaso en dos pasos con merma, unión, división y consumo al transformar. Guarda aportes por separador y merma por eslabón. Proxy UUPS. |
| `MercadoCertificados.sol` | 307 | Registra la transformación, emite los certificados, vende en USDT con reparto automático (35/20/30/15 con cascada de merma) en un ledger de saldos con retiro permisionless, y quema certificados al retirarlos para una declaración. Proxy UUPS. |
| `CertificadoTransformacion.sol` | 32 | ERC-20 por material, clonado (EIP-1167); solo MercadoCertificados puede acuñar y quemar. |
| `TiposComunes.sol` | 5 | Enums compartidos. |

\* Sin líneas en blanco ni comentarios. Total: ~1.100.

**Fuera de alcance:** `mocks/` (MockUSDT y MockSafe, solo pruebas), el backend y el frontend.
Si la firma ofrece una revisión de la aplicación web, cotizarla aparte.

## 2. Cómo funciona

```
separador ──entrega──▶ intermediario ──traspaso (2 pasos, con merma)──▶ … ──▶ transformador
                         (lote ERC-1155 no transferible: peso, aportes por separador, merma)
transformador ──registrarTransformacion──▶ emisión (kg transformados disponibles para venta)
comprador ──comprarCertificado (USDT)──▶ acuña certificados ERC-20 al comprador
                                     └─▶ reparto en saldos pendientes ──retirarPago──▶ cada participante
comprador ──retirarCertificado(material, kg, informeRef, periodo)──▶ quema + evento para la constancia
```

Diseño completo y decisiones: `docs/arquitectura-certificado-transformacion.md` (las
secciones 0.1 a 0.3 listan los ajustes hechos durante la implementación).

## 3. Roles y supuestos de confianza

| Rol | Quién | Puede |
|---|---|---|
| `DEFAULT_ADMIN_ROLE` | Safe multisig en mainnet (`scripts/traspasar-admin.ts`) | Upgrades, `setPlataforma`, `desplegarCertificado`, `rescatarRemanente`, otorgar y revocar roles |
| `VERIFIER_ROLE` | Wallet operativa de Green Foot | Verificar, desactivar, reactivar y revocar entidades |
| `PAUSER_ROLE` | Wallet operativa de Green Foot | Pausar y reanudar TokenCustodia y MercadoCertificados |
| `MERCADO_ROLE` (en TokenCustodia) | El contrato MercadoCertificados | Consumir lotes al transformar |

Supuestos:

- El admin y el verificador son de confianza. Interesa saber qué daño puede hacer cada uno si
  su clave se compromete.
- **Los pesos los declaran los participantes.** Que un intermediario reporte un peso falso es
  un problema del mundo físico, fuera de alcance. Sí está en alcance que nadie pueda crear peso
  o merma más allá de lo que las reglas del contrato permiten.
- **USDT en Polygon** (`0xc2132D05D31c914a87C6611C10748AEb04B58e8F`, USDT0, 6 decimales) es
  actualizable y Tether puede congelar direcciones. El contrato usa `SafeERC20` y el modelo de
  retiro individual, para que una dirección congelada no bloquee a las demás.

## 4. Invariantes que el sistema debe cumplir

1. En cada venta, lo acreditado nunca supera lo cobrado (`totalAcreditado <= valorTotal`,
   verificado con `require`), y la diferencia queda en `remanenteNoAcreditado`.
2. Los certificados se acuñan al comprador en la venta primaria (1 kg = 1e18 unidades) y
   nunca más de los kg transformados de la emisión: `kgDisponiblesPrimario` baja con cada
   venta. El suministro solo baja al quemar en `retirarCertificado`.
3. La custodia ERC-1155 solo se mueve con `declararEnvio` + `confirmarRecepcion`; cualquier
   transferencia estándar revierte.
4. Unir y dividir lotes conserva el peso, el peso aceptado en origen y los aportes, sin pérdidas
   por redondeo.
5. Ninguna operación supera el límite de gas por transacción de Polygon: topes de 60
   separadores por lote, 120 separadores por pieza al dividir y 20 eslabones (sección 0.3 de la
   arquitectura; medido en `test/Gas.test.ts`).
6. Una wallet tiene a lo sumo un rol.
7. Los upgrades conservan el layout de almacenamiento (validado por el plugin de OpenZeppelin;
   el historial está en `.openzeppelin/`).

## 5. Decisiones de diseño a revisar

- **`retirarPago` no se puede pausar.** Garantiza que nadie quede con su dinero atrapado, pero
  impide frenar el retiro de un saldo inflado por un bug. ¿Es aceptable o conviene una pausa
  separada para retiros?
- **`RegistroEntidades` no tiene pausa.** Para sacar a una entidad se usa `desactivarEntidad`.
- **Redondeo del reparto** en `_repartirVenta`: multiplicar antes de dividir, `Math.ceilDiv`
  para la merma y el residuo al remanente. Hay líneas marcadas `slither-disable-next-line
  divide-before-multiply`; queremos confirmación independiente de que el orden es correcto.
- **Remanente:** `rescatarRemanente` le permite al admin retirar lo no acreditado. Confirmar que
  no puede tocar saldos de terceros.
- **Certificados fungibles:** on-chain no se liga un retiro a una emisión; el origen de cada
  constancia se calcula fuera de la cadena (FIFO por comprador).

## 6. Trabajo previo

- 60 tests de contratos (`npm run contracts:test`), incluidos casos borde de merma, la tabla de
  reparto del documento de diseño, topes de gas y el traspaso de la administración a un Safe.
- Slither en CI, bloqueante para hallazgos medios o altos. Hallazgos aceptados, marcados en el
  código con su justificación.
- Bug de unidades gramos/kilos en el reparto encontrado por Slither y tests, corregido el
  2026-11-20 (sección 0.2 de la arquitectura).
- Ciclo completo validado en Polygon Amoy con wallets de prueba (2026-11-25).
- Ensayo del deploy de mainnet sobre una copia local de Polygon con el USDT real (2026-12-04).

## 7. Preguntas concretas

1. ¿Hay forma de acreditar más de lo pagado, o de dejar USDT atrapado sin contabilizar?
2. ¿Puede alguien crear peso, aportes o merma que no correspondan, combinando unir, dividir y
   traspasar?
3. ¿Hay vectores de bloqueo (DoS) para un comprador, un transformador o un lote ajeno?
4. ¿Hay riesgo de reentrada alrededor de los movimientos de USDT y de la quema de certificados?
5. ¿Es seguro el esquema de upgrades UUPS con el admin en un Safe, y la inicialización de los
   clones?
6. ¿Qué puede hacer cada rol si su clave se compromete, y cómo se limita?

## 8. Qué esperamos recibir

Informe con hallazgos por severidad, prueba de concepto de los graves, recomendaciones, y una
revisión de las correcciones antes de publicar el informe final. Pedir dos o tres cotizaciones;
el tamaño (~1.100 líneas) es chico a mediano.
