FROM node:24-slim

ENV NODE_ENV=production SKINPEEK_CONFIG=data/config.json

WORKDIR /usr/app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY assets ./assets
COPY discord ./discord
COPY languages ./languages
COPY misc ./misc
COPY valorant ./valorant
COPY scripts/check-riot.js ./scripts/
COPY sharding.js SkinPeek.js supervisor.js ./
COPY docker-entrypoint.sh /usr/local/bin/

RUN chmod 755 /usr/local/bin/docker-entrypoint.sh && install -d -o node -g node -m 700 data

# only shown in the status of the container, supervisor.js is what restarts the bot
HEALTHCHECK --interval=60s --timeout=10s --start-period=60s CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.SKINPEEK_HEALTH_PORT || 8080)).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "supervisor.js"]
