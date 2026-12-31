# Cómo trabajamos

Usamos [desarrollo basado en la rama principal](https://dora.dev/capabilities/trunk-based-development/). `master` siempre debe estar lista para publicarse.

1. Sal de `master` con una rama corta, de un solo cambio pequeño. Lo ideal es que dure unas horas y no más de un día.
2. Abre un pull request. Las pruebas corren solas (`npm test`, sin token ni conexión).
3. Con las pruebas en verde, únelo con "Squash and merge" y borra la rama.
4. Si `master` se rompe, arreglarla va antes que cualquier otra cosa. Si no sale rápido, revierte el cambio.

No tengas más de tres ramas activas a la vez.

## Arreglos urgentes

Empieza el título del pull request con `hotfix:`, o usa el botón "Revert" de GitHub. Las métricas usan ese título para saber que el despliegue anterior falló.

## Librerías

Dependabot abre un pull request cuando sale una versión nueva: cada día para npm, y cada semana para Docker y GitHub Actions. Las pruebas arrancan el bot completo contra un Discord y un Riot simulados, así que avisan si una actualización lo rompe. En las versiones mayores, lee también las notas del cambio.

## Métricas

El workflow "DORA" calcula cada lunes las [métricas DORA](https://dora.dev/guides/dora-metrics) de los últimos 30 días, a partir de los despliegues a producción registrados en GitHub. El resultado sale en el resumen de cada ejecución. Sirven para ver si mejoramos, no como meta.
