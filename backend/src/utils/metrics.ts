import express from 'express';
import client from 'prom-client';
import { logInfo } from './logger';

// Create a Registry to register the metrics
const register = new client.Registry();

// Add default metrics
client.collectDefaultMetrics({
  register,
  prefix: 'writesonic_',
});

// Custom metrics
const httpRequestDuration = new client.Histogram({
  name: 'writesonic_http_request_duration_ms',
  help: 'Duration of HTTP requests in ms',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.1, 5, 15, 50, 100, 500, 1000],
});

const httpRequestsTotal = new client.Counter({
  name: 'writesonic_http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
});

const activeConnections = new client.Gauge({
  name: 'writesonic_active_connections',
  help: 'Number of active connections',
});

const databaseConnectionsActive = new client.Gauge({
  name: 'writesonic_database_connections_active',
  help: 'Number of active database connections',
});

const aiGenerationsTotal = new client.Counter({
  name: 'writesonic_ai_generations_total',
  help: 'Total number of AI generations',
  labelNames: ['provider', 'model', 'status'],
});

const aiGenerationDuration = new client.Histogram({
  name: 'writesonic_ai_generation_duration_ms',
  help: 'Duration of AI generations in ms',
  labelNames: ['provider', 'model'],
  buckets: [100, 500, 1000, 2000, 5000, 10000, 30000],
});

const aiTokensUsed = new client.Counter({
  name: 'writesonic_ai_tokens_used_total',
  help: 'Total tokens used for AI generations',
  labelNames: ['provider', 'model', 'type'],
});

const userRegistrations = new client.Counter({
  name: 'writesonic_user_registrations_total',
  help: 'Total number of user registrations',
  labelNames: ['method'], // email, google, github
});

const documentsCreated = new client.Counter({
  name: 'writesonic_documents_created_total',
  help: 'Total number of documents created',
  labelNames: ['template_id'],
});

const billingEvents = new client.Counter({
  name: 'writesonic_billing_events_total',
  help: 'Total number of billing events',
  labelNames: ['event_type', 'plan_type'],
});

// Register metrics
register.registerMetric(httpRequestDuration);
register.registerMetric(httpRequestsTotal);
register.registerMetric(activeConnections);
register.registerMetric(databaseConnectionsActive);
register.registerMetric(aiGenerationsTotal);
register.registerMetric(aiGenerationDuration);
register.registerMetric(aiTokensUsed);
register.registerMetric(userRegistrations);
register.registerMetric(documentsCreated);
register.registerMetric(billingEvents);

// Middleware to track HTTP metrics
export const metricsMiddleware = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const start = Date.now();
  
  // Track active connections
  activeConnections.inc();
  
  res.on('finish', () => {
    const duration = Date.now() - start;
    const route = req.route?.path || req.path;
    const method = req.method;
    const statusCode = res.statusCode.toString();
    
    // Record metrics
    httpRequestDuration
      .labels(method, route, statusCode)
      .observe(duration);
    
    httpRequestsTotal
      .labels(method, route, statusCode)
      .inc();
    
    // Decrease active connections
    activeConnections.dec();
  });
  
  next();
};

// Setup metrics endpoint
export const setupMetrics = (app: express.Application) => {
  // Metrics endpoint
  app.get('/metrics', async (req, res) => {
    try {
      res.set('Content-Type', register.contentType);
      const metrics = await register.metrics();
      res.end(metrics);
    } catch (error) {
      res.status(500).end(error);
    }
  });
  
  // Add metrics middleware
  app.use(metricsMiddleware);
  
  logInfo('Metrics collection initialized');
};

// Utility functions for recording custom metrics
export const recordAIGeneration = (
  provider: string,
  model: string,
  status: 'success' | 'error',
  duration: number,
  inputTokens: number = 0,
  outputTokens: number = 0
) => {
  aiGenerationsTotal.labels(provider, model, status).inc();
  aiGenerationDuration.labels(provider, model).observe(duration);
  
  if (inputTokens > 0) {
    aiTokensUsed.labels(provider, model, 'input').inc(inputTokens);
  }
  
  if (outputTokens > 0) {
    aiTokensUsed.labels(provider, model, 'output').inc(outputTokens);
  }
};

export const recordUserRegistration = (method: string) => {
  userRegistrations.labels(method).inc();
};

export const recordDocumentCreation = (templateId?: string) => {
  documentsCreated.labels(templateId || 'none').inc();
};

export const recordBillingEvent = (eventType: string, planType: string) => {
  billingEvents.labels(eventType, planType).inc();
};

export const updateDatabaseConnections = (count: number) => {
  databaseConnectionsActive.set(count);
};

// Health check metrics
export const getMetricsHealth = async () => {
  try {
    const metrics = await register.metrics();
    return {
      status: 'healthy',
      metricsCount: register.getMetricsAsJSON().length,
    };
  } catch (error) {
    return {
      status: 'unhealthy',
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
};

export { register };
export default {
  setupMetrics,
  metricsMiddleware,
  recordAIGeneration,
  recordUserRegistration,
  recordDocumentCreation,
  recordBillingEvent,
  updateDatabaseConnections,
  getMetricsHealth,
};
