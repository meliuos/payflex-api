FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production PORT=3000

# Dependances de production uniquement (cache Docker optimise)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY src ./src

# Utilisateur non root
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=3 CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "src/server.js"]
