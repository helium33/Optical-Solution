FROM node:24-bookworm-slim
WORKDIR /app
COPY --chmod=0644 package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --chmod=0644 sync-muse-attendance.mjs ./
USER node
ENTRYPOINT ["node", "/app/sync-muse-attendance.mjs"]
CMD ["ecommerce-f2834", "store-b8644", "--check-access"]
