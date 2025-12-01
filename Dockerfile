# Working Dockerfile for Vapi-RingCentral Bridge
FROM node:20-alpine

# Create app directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install all dependencies (including dev for build)
RUN npm install && npm cache clean --force

# Copy source code and build
COPY . .

# Clean up dev dependencies after build
RUN npm prune --production && npm cache clean --force

# Set production environment
ENV NODE_ENV=production
ENV LOG_LEVEL=error

# Expose port
EXPOSE 3000

# Add healthcheck for Cloud Run
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/api', (res) => { process.exit(res.statusCode === 200 ? 0 : 1) })"

# Run the application
CMD ["npm","start"]