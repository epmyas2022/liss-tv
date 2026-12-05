FROM node:25.9.0-slim AS builder

WORKDIR /app

# Instalar herramientas de compilación necesarias para node-gyp (better-sqlite3)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./

RUN npm ci

COPY . .

ARG NEXT_PUBLIC_POCKETBASE_URL
ENV NEXT_PUBLIC_POCKETBASE_URL=$NEXT_PUBLIC_POCKETBASE_URL

ARG NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
ARG NEXT_PUBLIC_POSTHOG_HOST

ENV NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN=$NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
ENV NEXT_PUBLIC_POSTHOG_HOST=$NEXT_PUBLIC_POSTHOG_HOST

RUN npm run build
RUN npm prune --omit=dev

FROM node:25.9.0-slim AS runner

WORKDIR /app

ENV NODE_ENV=production

ARG NEXT_PUBLIC_POCKETBASE_URL
ENV NEXT_PUBLIC_POCKETBASE_URL=$NEXT_PUBLIC_POCKETBASE_URL

# Instalar el proxy para navegar en red tor y ffmpeg para normalización MPEG-TS en vivo
RUN apt-get update && apt-get install -y \
    tor \
    curl \
    ca-certificates \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

RUN echo "Log notice stdout" >> /etc/tor/torrc && \
    echo "SocksPort 127.0.0.1:9050" >> /etc/tor/torrc && \
    echo "ControlPort 127.0.0.1:9051" >> /etc/tor/torrc && \
    echo "CookieAuthentication 0" >> /etc/tor/torrc && \
    echo "MaxCircuitDirtiness 120" >> /etc/tor/torrc

RUN npx --yes playwright@1.62.1 install --with-deps chromium
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist/sync-urls.js ./sync-urls.js
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/config ./config

ENV PORT=8000

EXPOSE $PORT

RUN mkdir -p /app/data

VOLUME [ "/app/data" ]

CMD ["sh", "-c", "tor & HOSTNAME=0.0.0.0 PORT=$PORT node server.js"]
