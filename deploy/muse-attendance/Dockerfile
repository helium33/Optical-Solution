FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN chmod 0644 package.json package-lock.json && npm ci --omit=dev --no-audit --no-fund
COPY sync-muse-attendance.mjs attendance-outbox.mjs ./
RUN chmod 0644 sync-muse-attendance.mjs attendance-outbox.mjs
USER node
ENTRYPOINT ["node", "/app/sync-muse-attendance.mjs"]
CMD ["ecommerce-f2834", "store-b8644", "--check-access"]
