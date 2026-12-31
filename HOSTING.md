# Cómo hostear SkinPeek

Precios consultados el 31 de diciembre de 2026.

## Qué opción elegir

| Opción | Costo | A favor | En contra |
|---|---|---|---|
| **Tu PC con Docker** (empieza aquí) | 0 | Riot ve la conexión de tu casa. Las cookies no salen de tu PC. | Solo funciona con la PC encendida y sin suspender. |
| **Fly.io** (siguiente paso para 24/7) | Unos 3,84 USD al mes, dentro de los 5 USD de uso mensual gratis | No administras un servidor. Tiene disco persistente. | Pide tarjeta. Si te pasas de 5 USD, empieza a cobrar. Riot podría bloquear su IP. |
| Cloudflare Containers | Unos 7 a 12 USD al mes (estimado, incluye el plan de 5 USD) | Usa la misma imagen. | El disco se borra en cada reinicio: hay que añadir almacenamiento externo y un Worker que lo mantenga encendido. Riot podría bloquear su IP. |
| Vercel Daemons (beta) | 20 USD al mes (plan Pro) | Usa la misma imagen. | El plan gratis se detiene hacia el día 17 de cada mes. El disco se borra en cada reinicio. Riot podría bloquear su IP. |
| Oracle Cloud Always Free | 0 | Servidor completo. | Pide tarjeta. Oracle puede quitarte el servidor si parece inactivo, y este bot casi no usa CPU. Riot podría bloquear su IP. |
| Hetzner | Desde unos 5,49 EUR al mes | Servidor completo. | La guía de SkinPeek lo nombra como proveedor con IPs bloqueadas por Riot. |

La [guía de SkinPeek](https://github.com/giorgi-o/SkinPeek/wiki/SkinPeek-Admin-Guide) avisa que Riot bloquea las IPs de algunos proveedores (error 403/1020). No hemos probado ninguna de las opciones en la nube. Por eso conviene probar primero en casa: si ahí funciona y en Fly.io no, el problema es la IP.

Vercel Functions y Cloudflare Workers, sin contenedores, no sirven tal cual: el bot mantiene una conexión permanente con Discord y esas funciones no están pensadas para eso. Habría que reescribir cómo recibe los comandos.

Fuentes: [Fly.io](https://docs.fly.io/about/pricing), [Cloudflare](https://developers.cloudflare.com/containers/platform/pricing), [Vercel](https://vercel.com/kb/guide/background-workers-on-vercel), [Oracle](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), [Hetzner](https://cloudverg.com/tools/server-prices/hetzner) (precio de un tercero).

## Antes de empezar

1. Crea el bot en el [portal de Discord](https://discord.com/developers/applications), copia su token e invítalo a tu servidor con los permisos `bot` y `applications.commands`.
2. Copia tu ID de Discord: activa el modo desarrollador en Ajustes > Avanzado, haz clic derecho en tu usuario y elige "Copiar ID de usuario".
3. Copia `.env.example` como `.env` y completa los dos valores.

`SKINPEEK_OWNER_ID` decide quién puede usar los comandos de administrador (`@bot !...`). Si lo dejas vacío, nadie puede usarlos.

## Opción 1: tu PC con Docker

Necesitas [Docker Desktop](https://docs.docker.com/desktop/). En la carpeta del proyecto:

```
docker compose up -d --build
docker compose logs -f
```

El bot vuelve a arrancar solo si falla o si reinicias Docker. Para que siga tras reiniciar la PC, activa en Docker Desktop el inicio automático al iniciar sesión.

- Detenerlo: `docker compose down` (conserva los datos).
- Actualizarlo: `git pull` y luego `docker compose up -d --build`.
- **`docker compose down -v` borra las cuentas guardadas.**

Copia de seguridad, en la carpeta `backup`:

```
docker compose cp bot:/usr/app/data ./backup
```

## Opción 2: Fly.io

Detén antes el bot de tu PC, porque dos copias con el mismo token responden a los mismos comandos.

1. Instala [flyctl](https://fly.io/docs/flyctl/install/) y entra con `fly auth login`.
2. Elige un nombre único y cámbialo en la línea `app` de `fly.toml`.
3. Crea la app con ese nombre: `fly apps create TU-NOMBRE`
4. Sube el token y tu ID como secretos:
   - PowerShell: `Get-Content .env | fly secrets import`
   - Linux o macOS: `fly secrets import < .env`
5. Publica una sola máquina: `fly deploy --ha=false`
6. Mira los registros: `fly logs`

Entra con `/cookies` y luego usa `/shop`. Si ves un error 403 o 1020, Riot está bloqueando esa IP y conviene volver a la opción 1.

Para borrar todo, incluidas las cuentas guardadas: `fly apps destroy TU-NOMBRE`.

## Seguridad

- La carpeta `data` contiene cookies de Riot **sin cifrar**. Quien la copie puede entrar a esas cuentas. No la compartas ni la subas a GitHub, y trata igual las copias de seguridad.
- El token se lee del entorno y no se escribe en `data/config.json`.
- Deja `storePasswords` en `false`: esa opción solo codifica las contraseñas, no las cifra.
- El proceso corre con un usuario sin privilegios y no abre ningún puerto.
