# Stage 1: Build Stage
FROM node:22-alpine AS build

# Set working directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY . .

# Build the application (without environment variables)
RUN npm run build

# Stage 2: Production Stage
FROM node:22-alpine

# Set working directory
WORKDIR /app

# serve hosts the static build, envsubst (gettext) writes the runtime config.
# serve is pinned so a rebuild never picks up a new major on its own; bump it by
# hand. NO_UPDATE_CHECK stops it looking for a newer version at start (it would
# write a cache file, and the root filesystem is read-only).
RUN npm install -g serve@14.2.8 && apk add --no-cache gettext
ENV NO_UPDATE_CHECK=1

# Copy built assets from build stage. Root owns them, the app only reads them.
COPY --from=build /app/dist ./dist

# Runtime configuration. The entrypoint renders the template below into
# dist/runtime/env.js, the only path it writes: the chart mounts an emptyDir there,
# so the rest of the filesystem can be read-only. index.html loads it from that
# path, added here at build time rather than by the entrypoint.
RUN mkdir dist/runtime && chown 1000:1000 dist/runtime && \
    sed -i 's|</head>|  <script src="/runtime/env.js"></script>\n  </head>|' dist/index.html

# Template for runtime environment injection (outside dist/, so it is not served)
RUN \
    echo 'window.ENV = {' > /app/env.template.js && \
    echo '  VITE_IDENTITY_PROVIDER: "${VITE_IDENTITY_PROVIDER}",' >> /app/env.template.js && \
    echo '  VITE_API_URL: "${VITE_API_URL}",' >> /app/env.template.js && \
    echo '  VITE_LOG_LEVEL: "${VITE_LOG_LEVEL}"' >> /app/env.template.js && \
    echo '};' >> /app/env.template.js

COPY --chmod=0755 docker-entrypoint.sh /docker-entrypoint.sh

# Run as the image's unprivileged "node" user (uid 1000), as the chart expects.
USER 1000:1000

# Expose port 3000
EXPOSE 3000

# Use the entrypoint script
ENTRYPOINT ["/docker-entrypoint.sh"]
