FROM node:24-slim

ENV NODE_ENV=production SKINPEEK_CONFIG=data/config.json

WORKDIR /usr/app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY assets ./assets
COPY discord ./discord
COPY languages ./languages
COPY misc ./misc
COPY valorant ./valorant
COPY sharding.js SkinPeek.js ./
COPY docker-entrypoint.sh /usr/local/bin/

RUN chmod 755 /usr/local/bin/docker-entrypoint.sh && install -d -o node -g node -m 700 data

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "SkinPeek.js"]
