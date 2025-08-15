# Use Node 18
FROM node:18-alpine

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm i --omit=dev
COPY src ./src

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080
CMD ["node","src/server.js"]
