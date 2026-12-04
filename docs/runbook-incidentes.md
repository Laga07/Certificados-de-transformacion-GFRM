# Runbook de incidentes

Qué hacer cuando algo falla en Valor Verde, en orden y sin tener que pensar de cero. Escrito
el 2026-12-04 para la instalación en Polygon Amoy; las secciones marcadas "mainnet" aplican
después del paso a mainnet (`docs/migracion-mainnet.md`).

Regla general: **primero contener, después entender, después arreglar, al final contar**. Ante
cualquier duda sobre los contratos, pausar no cuesta nada y se deshace con un clic.

---

## 1. Quién tiene qué

Completar los nombres y mantener esta tabla al día. Sin esto, en una emergencia nadie sabe a
quién llamar.

| Recurso | Quién | Dónde está la credencial |
|---|---|---|
| Wallet de pausa (`PAUSER_ROLE`) | _completar_ | _completar_ |
| Wallet verificadora (`VERIFIER_ROLE`) | _completar_ | _completar_ |
| Firmantes del Safe (mainnet) | _completar los tres_ | cada uno su billetera |
| Acceso SSH al servidor (`deploy@45.77.196.153`) | Aarón | llave `~/.ssh/certificado_vultr` en su PC |
| Cuenta de Vultr (consola del servidor) | Aarón | gestor de contraseñas |
| Cloudflare (DNS, dominio, R2) | Aarón | gestor de contraseñas |
| Resend (correo) | Aarón | gestor de contraseñas |
| Reown (WalletConnect) | Aarón | gestor de contraseñas |
| UptimeRobot (alertas) | Aarón | gestor de contraseñas |
| `deploy/.env.prod` (secretos del servidor) | Aarón | servidor + **copia en el gestor de contraseñas** |

`IDENTITY_PEPPER` y `JWT_SECRET` viven en `deploy/.env.prod`. Si el servidor se pierde y no hay
copia de ese archivo, el pepper se pierde con él (ver 4.7).

## 2. Gravedad

| Nivel | Ejemplo | Respuesta |
|---|---|---|
| **Crítico** | Sospecha de bug o ataque en los contratos; clave con rol comprometida | Pausar ya, avisar a los firmantes, investigar |
| **Alto** | Sitio caído; indexer trabado; base de datos dañada | Restablecer en la hora |
| **Medio** | Correos que no llegan; una función de la página falla | Resolver en el día |
| **Bajo** | Texto equivocado, detalle visual | Próximo deploy |

## 3. Comandos de siempre

En el servidor (`ssh -i ~/.ssh/certificado_vultr deploy@45.77.196.153`, después `cd /opt/certificado`):

```bash
dc() { docker compose --env-file deploy/.env.prod -f docker-compose.prod.yml "$@"; }
dc ps                         # estado de los contenedores
dc logs --tail 100 api        # últimos logs de la API (o indexer, web, caddy, postgres)
dc restart indexer            # reiniciar un servicio
./deploy/deploy.sh            # traer lo último de main, reconstruir y reiniciar
./deploy/backup.sh            # respaldo manual (base + documentos, local y R2)
curl -s https://valorverde.org/api/health    # estado real: base e indexer
```

## 4. Escenarios

### 4.1 El sitio no carga (alerta de UptimeRobot)

1. Abrir https://valorverde.org y https://valorverde.org/api/health/live desde otra red.
2. Si no responde nada: entrar por SSH. Si SSH tampoco responde, abrir la consola web en
   Vultr y revisar si el servidor está encendido; reiniciarlo desde ahí.
3. Con SSH: `dc ps`. Si un contenedor no está "running" o "healthy", `dc logs --tail 100 <servicio>`
   y `dc up -d`.
4. Si el disco está lleno (`df -h`): borrar imágenes viejas con `docker image prune -f`.
5. Si nada de eso alcanza: `./deploy/deploy.sh`.

### 4.2 `/api/health` responde 503 "indexer atrasado"

La página carga pero los datos nuevos no aparecen.

1. `dc logs --tail 100 indexer`.
2. **Errores de red** (timeout, 403, 429, ENOTFOUND): el RPC falla. Cambiar `RPC_URL` en
   `deploy/.env.prod` por otro proveedor y `dc up -d indexer`. Alternativas probadas: publicnode,
   dRPC.
3. **Errores de base de datos** (códigos `P2003`, `P2002`, "violates foreign key"): es un bug del
   indexer, como el del 2026-11-25. El indexer se queda reintentando el mismo evento. Copiar el
   error completo y corregir el handler; mientras tanto el resto del sitio funciona.
4. Después del arreglo, confirmar en `/api/health` que `blocksBehind` baja a unas decenas.

### 4.3 Sospecha de bug o ataque en los contratos (CRÍTICO)

Señales: pagos que no cuadran, compras o retiros que nadie reconoce, un reporte de un
investigador de seguridad.

1. **Pausar** los dos contratos con la wallet de pausa: en la plataforma, Administración →
   **Freno de emergencia** (`/admin/emergencia`), conectar la wallet de pausa y tocar los dos
   botones. Si la plataforma no carga: en Polygonscan, en cada contrato (TokenCustodia y
   MercadoCertificados) → "Contract" → "Write as Proxy" → conectar la wallet → `pause()`. Esa
   vía exige que los contratos estén verificados. Direcciones en
   `packages/contracts/deployments/<red>.json`.
2. Qué detiene la pausa: entregas, traspasos, unir y dividir lotes, transformaciones, compras y
   retiros de certificados. **Qué no detiene:** el retiro de pagos ya acreditados
   (`retirarPago`): nadie queda con su dinero atrapado, pero tampoco se puede frenar un retiro
   si el bug inflara un saldo. RegistroEntidades no tiene pausa: se puede desactivar a una
   entidad puntual (4.4).
3. Avisar a los firmantes del Safe y a quien mantiene el código.
4. Investigar con los eventos en Polygonscan y las tablas del indexer (`pagos_acreditados`,
   `ventas_primarias`).
5. Corregir con un upgrade: `scripts/upgrade.ts` prepara la implementación y, en mainnet, el
   lote para el Safe. Probar primero en staging.
6. Reanudar desde la misma página, con la misma wallet.
7. Contar a los usuarios qué pasó (sección 5).

### 4.4 Una entidad hace trampa (pesos inflados, documentos falsos)

1. Panel de administración → la entidad → **Rechazar** con una nota.
2. On-chain, con la wallet verificadora: `desactivarEntidad(wallet)` la saca del sistema;
   `revocarVerificacion(wallet)` la devuelve a "sin verificar". Las dos se pueden deshacer
   (`reactivarEntidad`).
3. Lo ya registrado on-chain no se borra: queda como evidencia.

### 4.5 Una clave quedó expuesta

| Clave | Qué hacer |
|---|---|
| Wallet de pausa o verificadora | Mainnet: el Safe revoca el rol (`revokeRole`) y lo otorga a una wallet nueva. Amoy: lo hace la wallet admin. |
| Un firmante del Safe | Los otros firmantes lo reemplazan en el Safe (Settings → Owners). Con 2 de 3, una sola clave no alcanza para hacer nada. |
| Wallet de deploy (después del traspaso) | No tiene roles: no hace falta nada más que dejar de usarla. |
| Llave SSH del servidor | Desde la consola de Vultr, quitarla de `/home/deploy/.ssh/authorized_keys` y agregar una nueva. |
| `JWT_SECRET` | Cambiarlo en `deploy/.env.prod` y `./deploy/deploy.sh`. Cierra la sesión de todos los usuarios. |
| `IDENTITY_PEPPER` | Grave: con el pepper se pueden probar cédulas contra los hashes públicos. No se puede cambiar sin migrar todos los registros: evaluar con quien mantiene el código. |
| Token de R2, clave de Resend | Crear uno nuevo en el panel del proveedor, reemplazarlo en el servidor y borrar el viejo. |

### 4.6 La base de datos se dañó o se borró

1. Detener la API y el indexer: `dc stop api indexer`.
2. Restaurar el último respaldo. Local:

   ```bash
   gunzip -c /var/backups/certificado/db-AAAAMMDD-HHMM.sql.gz | dc exec -T postgres \
     psql -U postgres -d certificado_transformacion
   ```

   Si el servidor no tiene respaldos, bajarlo de R2: `rclone copy r2:certificado-backups/db-AAAAMMDD-HHMM.sql.gz /tmp/`.
3. `dc up -d`. El indexer completa solo lo que falte desde la cadena.
4. Lo que se pierde entre el último respaldo (03:15) y el daño: cuentas, perfiles y
   declaraciones creadas en ese lapso. Los datos on-chain se recuperan solos.

### 4.7 Se perdió el servidor completo

1. Crear un servidor nuevo en Vultr y correr `deploy/setup-servidor.sh` (ver `docs/despliegue.md`).
2. Restaurar `deploy/.env.prod` desde el gestor de contraseñas. **Sin el `IDENTITY_PEPPER`
   original, los hashes nuevos de cédula no coinciden con los registrados on-chain.**
3. Configurar rclone con el token de R2, bajar el último respaldo y restaurarlo (4.6).
4. Restaurar los documentos: `rclone copy r2:certificado-backups/uploads-AAAAMMDD-HHMM.tar.gz /tmp/`
   y descomprimirlo en el volumen `uploads`.
5. Apuntar el DNS de Cloudflare a la IP nueva.

### 4.8 Los correos no llegan

1. Resend → Emails: ver si el envío salió y por qué rebotó.
2. Resend → Domains: el dominio tiene que seguir "Verified". Si no, revisar los registros DNS en
   Cloudflare.
3. `dc logs api | grep -i correo` para ver errores del lado de la API.

## 5. Comunicar

Avisar pronto y en simple, aunque todavía no se sepa todo. Modelo:

> Detectamos un problema en [qué parte] el [fecha y hora]. Como precaución, [pausamos las
> operaciones / el sitio no está disponible]. Los fondos acreditados [están seguros y se pueden
> retirar / no se vieron afectados]. Vamos a informar otra vez a las [hora].

Al cerrar el incidente, escribir en `docs/incidentes/AAAA-MM-DD-titulo.md`: qué pasó, cómo se
detectó, qué se hizo, qué se cambia para que no se repita.
