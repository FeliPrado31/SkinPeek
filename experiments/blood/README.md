# SkinPeek en Blood (experimento)

Prueba de [Blood](https://github.com/anomalyco/blood) 0.0.26. No reemplaza al bot: no tiene la parte de Discord.
Blood está en pre-alfa y sus autores piden no usarlo en producción.

- `tienda/`: entra con las cookies de Riot y muestra la tienda y el mercado nocturno en la terminal.
- `benchmark/`: el paso de `valorant/shop.js` que convierte la respuesta de Riot en la caché, en Node y en Blood.

## Usarlo (Linux x86-64 o WSL, con Clang 16+ y OpenSSL 3)

```sh
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh && sh install.sh --version 0.0.26
export PATH="$HOME/.blood/bin:$PATH"
cd experiments/blood/tienda
blood build -o skinpeek
./skinpeek cookies.txt   # las mismas cookies que pide /cookies, en una línea
```

`cookies.txt` da acceso a la cuenta: no lo compartas ni lo subas a git.

## Probarlo sin Riot

```sh
cd experiments/blood/benchmark && node mock.mjs 8099 storefront.json &
echo "ssid=good" > /tmp/c.txt
SKINPEEK_MOCK=http://127.0.0.1:8099 experiments/blood/tienda/skinpeek /tmp/c.txt
```

## Medir

```sh
cd experiments/blood/benchmark && blood build -o shop-blood && python3 measure.py
```

Los datos de `storefront.json` son inventados, con la forma de la respuesta de Riot.
