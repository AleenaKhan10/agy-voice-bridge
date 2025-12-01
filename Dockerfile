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
EXPOSE 8080

# Add healthcheck for Cloud Run
# HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
#   CMD node -e "const http = require('http'); const port = process.env.PORT || 8080; http.get('http://localhost:' + port + '/health', res => { process.exit(res.statusCode === 200 ? 0 : 1); }).on('error', () => process.exit(1));"
# Run the application
CMD ["npm","start"]