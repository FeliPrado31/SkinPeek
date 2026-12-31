# Cómo hostear SkinPeek

Precios consultados el 31 de diciembre de 2026.

## Opciones

| Opción | Costo | A favor | En contra |
|---|---|---|---|
| **Vercel** (elegida) | 20 USD al mes con el plan Pro. El plan gratis alcanza para unos 17 días al mes. | Código y base de datos en el mismo panel. | Función en beta. El disco se borra en cada reinicio, por eso las cuentas van a una base de datos. |
| Tu PC con Docker | 0 | Usa la conexión de tu casa. | Solo funciona con la PC encendida y sin suspender. |
| Fly.io | Unos 3,84 USD al mes, dentro de los 5 USD de uso mensual gratis | Tiene disco persistente. | Pide tarjeta y cobra si te pasas de 5 USD. |

La [guía de SkinPeek](https://github.com/giorgi-o/SkinPeek/wiki/SkinPeek-Admin-Guide) avisa que Riot bloquea las IPs de algunos proveedores (error 403/1020). Todavía no hemos probado ninguna nube.

Fuentes: [Vercel](https://vercel.com/docs/daemons/limits), [Fly.io](https://docs.fly.io/about/pricing).

## Antes de empezar

1. Crea el bot en el [portal de Discord](https://discord.com/developers/applications), copia su token e invítalo a tu servidor con los permisos `bot` y `applications.commands`.
2. Copia tu ID de Discord: activa el modo desarrollador en Ajustes > Avanzado, haz clic derecho en tu usuario y elige "Copiar ID de usuario".
3. Copia `.env.example` como `.env` y completa los dos valores.

`SKINPEEK_OWNER_ID` decide quién puede usar los comandos de administrador (`@bot !...`). Si lo dejas vacío, nadie puede usarlos.

## Opción 1: Vercel

`vercel.json` ya declara el bot como un [daemon](https://vercel.com/docs/daemons), un proceso que está siempre encendido. Solo corre en producción, es decir, con lo que esté en la rama principal.

1. En Vercel, importa este repositorio como proyecto nuevo.
2. En la pestaña **Storage** del proyecto, crea una base de datos **Neon** con el plan gratis y conéctala. Eso añade `DATABASE_URL` por ti.
3. Genera la clave de cifrado en tu PC:
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
4. En **Settings > Environment Variables**, añade estas variables para Production, marcadas como **Sensitive**:
   - `SKINPEEK_TOKEN`: el token del bot
   - `SKINPEEK_OWNER_ID`: tu ID de Discord
   - `SKINPEEK_ENCRYPTION_KEY`: la clave del paso anterior
5. Detén cualquier otra copia del bot, porque dos copias con el mismo token responden a los mismos comandos.
6. Vuelve a desplegar y mira los registros en **Daemons > bot**. Debe aparecer `Logged in as ...`.
7. En Discord, entra con `/cookies` y prueba `/shop`. Si sale un error 403 o 1020, Riot está bloqueando la IP de Vercel.

En el plan gratis, Vercel detiene el bot al agotar la cuota mensual y vuelve a arrancarlo el día 1. No cobra por ello.

En cada reinicio se pierden las estadísticas de la tienda y los cambios hechos con `@bot !config` o `!status`. Las cuentas, las alertas y los ajustes de cada usuario se conservan.

## Opción 2: tu PC con Docker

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

## Opción 3: Fly.io

Detén antes el bot de tu PC, porque dos copias con el mismo token responden a los mismos comandos.

1. Instala [flyctl](https://fly.io/docs/flyctl/install/) y entra con `fly auth login`.
2. Elige un nombre único y cámbialo en la línea `app` de `fly.toml`.
3. Crea la app con ese nombre: `fly apps create TU-NOMBRE`
4. Sube el token y tu ID como secretos:
   - PowerShell: `Get-Content .env | fly secrets import`
   - Linux o macOS: `fly secrets import < .env`
5. Publica una sola máquina: `fly deploy --ha=false`
6. Mira los registros: `fly logs`

Entra con `/cookies` y luego usa `/shop`. Si ves un error 403 o 1020, Riot está bloqueando esa IP y conviene usar tu PC.

Para borrar todo, incluidas las cuentas guardadas: `fly apps destroy TU-NOMBRE`.

## Cuánto dura la sesión de Riot

- El token de acceso dura una hora y el bot lo renueva solo con las cookies.
- Riot no publica cuánto duran las cookies. En [pruebas de la comunidad](https://valapidocs.techchrism.me/endpoint/cookie-reauth) aguantaron unas tres semanas guardándolas todas, y una semana guardando solo `ssid`. Por eso conviene pegarlas todas en `/cookies`.
- Cuando vencen, el bot borra esa sesión y conserva tus alertas. Si tienes alertas o la tienda diaria activadas, te avisa en ese canal para que vuelvas a usar `/cookies`.

## Seguridad

- Con `DATABASE_URL`, todos los datos de cada usuario se guardan cifrados con AES-256-GCM, y su ID de Discord se guarda como un hash. La clave no está en la base de datos, así que una copia de la base no basta para leerlos.
- Quien tenga acceso a tu cuenta de Vercel podría llegar a la clave y a los datos. Activa la verificación en dos pasos.
- Si pierdes o cambias la clave, el bot no arranca con los datos anteriores. Habría que vaciar la tabla `skinpeek_users` y volver a entrar con `/cookies`.
- Sin `DATABASE_URL`, la carpeta `data` contiene las cookies de Riot **sin cifrar**. Quien la copie puede entrar a esas cuentas.
- El token del bot se lee del entorno y no se escribe en disco.
- Deja `storePasswords` en `false`.
- El proceso corre con un usuario sin privilegios y no abre ningún puerto.
