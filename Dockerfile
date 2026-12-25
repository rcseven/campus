FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY study.ts ./
COPY src ./src
COPY migrations ./migrations
USER node
CMD ["node", "study.ts", "web"]
