# AGY Voice Bridge - Multi-stage Dockerfile
# Optimized for production deployment

# =============================================================================
# Stage 1: Dependencies
# =============================================================================
FROM node:20-alpine AS deps

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm ci --only=production && npm cache clean --force

# =============================================================================
# Stage 2: Production
# =============================================================================
FROM node:20-alpine AS production

# Add labels for container registry
LABEL org.opencontainers.image.title="AGY Voice Bridge"
LABEL org.opencontainers.image.description="Voice-to-LLM bridge for trucking dispatch"
LABEL org.opencontainers.image.version="5.9.0"

# Create non-root user for security
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

WORKDIR /app

# Copy dependencies from deps stage
COPY --from=deps /app/node_modules ./node_modules

# Copy application code
COPY --chown=nodejs:nodejs . .

# Remove development files
RUN rm -rf __tests__ src/**/__tests__ .eslintrc.json .prettierrc jest.config.js

# Set environment
ENV NODE_ENV=production
ENV PORT=3000

# Expose port
EXPOSE 3000

# Switch to non-root user
USER nodejs

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# Start application
CMD ["node", "index.js"]

# =============================================================================
# Stage 3: Development (optional)
# =============================================================================
FROM node:20-alpine AS development

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install all dependencies including dev
RUN npm ci

# Copy application code
COPY . .

# Set environment
ENV NODE_ENV=development
ENV PORT=3000

# Expose port
EXPOSE 3000

# Start with watch mode
CMD ["npm", "run", "dev"]
