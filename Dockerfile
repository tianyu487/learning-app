# Little Scientist: the app plus its accounts/sync API in one container.
FROM node:24-slim

WORKDIR /app
ENV NODE_ENV=production

# Install production dependencies first, so this layer is cached between code changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY index.html ./
COPY server ./server
COPY 学习App ./学习App
COPY 化学项目库 ./化学项目库
COPY 读经典项目库 ./读经典项目库

# The SQLite database lives on a volume so it survives redeploys. Run as the unprivileged "node" user.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node

ENV PORT=3000 DB_PATH=/data/xkx.db
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
