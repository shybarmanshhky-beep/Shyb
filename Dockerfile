FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3001
ENV DATABASE_PATH=/data/openbattle.sqlite
ENV COOKIE_SECURE=true

EXPOSE 3001
CMD ["npm", "start"]
