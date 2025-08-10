import { z } from 'zod';

const envSchema = z.object({
  // Application
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.string().default('8000'),
  
  // Database
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  
  // Authentication
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  
  // OAuth
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  
  // AI Providers
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default('gpt-4'),
  AZURE_OPENAI_ENDPOINT: z.string().optional(),
  AZURE_OPENAI_API_KEY: z.string().optional(),
  AZURE_OPENAI_DEPLOYMENT: z.string().optional(),
  
  // Stripe
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  
  // File Storage
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().default('us-east-1'),
  AWS_S3_BUCKET: z.string().optional(),
  
  // Email
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  FROM_EMAIL: z.string().optional(),
  
  // URLs
  FRONTEND_URL: z.string().default('http://localhost:3000'),
  BACKEND_URL: z.string().default('http://localhost:8000'),
  
  // Rate Limiting
  RATE_LIMIT_WINDOW_MS: z.string().default('900000'), // 15 minutes
  RATE_LIMIT_MAX_REQUESTS: z.string().default('100'),
  
  // Monitoring
  SENTRY_DSN: z.string().optional(),
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
});

export type EnvConfig = z.infer<typeof envSchema>;

let env: EnvConfig;

export function validateEnv(): EnvConfig {
  try {
    env = envSchema.parse(process.env);
    return env;
  } catch (error) {
    if (error instanceof z.ZodError) {
      const errorMessages = error.errors.map(
        (issue) => `${issue.path.join('.')}: ${issue.message}`
      );
      throw new Error(
        `Environment validation failed:\n${errorMessages.join('\n')}`
      );
    }
    throw error;
  }
}

export function getEnv(): EnvConfig {
  if (!env) {
    env = validateEnv();
  }
  return env;
}

// Helper functions for specific configurations
export const isDevelopment = () => getEnv().NODE_ENV === 'development';
export const isProduction = () => getEnv().NODE_ENV === 'production';
export const isTest = () => getEnv().NODE_ENV === 'test';

export const getPort = () => parseInt(getEnv().PORT, 10);

export const getDatabaseUrl = () => getEnv().DATABASE_URL;
export const getRedisUrl = () => getEnv().REDIS_URL;

export const getJwtConfig = () => ({
  secret: getEnv().JWT_SECRET,
  refreshSecret: getEnv().JWT_REFRESH_SECRET,
  expiresIn: getEnv().JWT_EXPIRES_IN,
  refreshExpiresIn: getEnv().JWT_REFRESH_EXPIRES_IN,
});

export const getOAuthConfig = () => ({
  google: {
    clientId: getEnv().GOOGLE_CLIENT_ID,
    clientSecret: getEnv().GOOGLE_CLIENT_SECRET,
  },
  github: {
    clientId: getEnv().GITHUB_CLIENT_ID,
    clientSecret: getEnv().GITHUB_CLIENT_SECRET,
  },
});

export const getAIConfig = () => ({
  openai: {
    apiKey: getEnv().OPENAI_API_KEY,
    model: getEnv().OPENAI_MODEL,
  },
  azure: {
    endpoint: getEnv().AZURE_OPENAI_ENDPOINT,
    apiKey: getEnv().AZURE_OPENAI_API_KEY,
    deployment: getEnv().AZURE_OPENAI_DEPLOYMENT,
  },
});

export const getStripeConfig = () => ({
  secretKey: getEnv().STRIPE_SECRET_KEY,
  publishableKey: getEnv().STRIPE_PUBLISHABLE_KEY,
  webhookSecret: getEnv().STRIPE_WEBHOOK_SECRET,
});

export const getStorageConfig = () => ({
  aws: {
    accessKeyId: getEnv().AWS_ACCESS_KEY_ID,
    secretAccessKey: getEnv().AWS_SECRET_ACCESS_KEY,
    region: getEnv().AWS_REGION,
    bucket: getEnv().AWS_S3_BUCKET,
  },
});

export const getEmailConfig = () => ({
  smtp: {
    host: getEnv().SMTP_HOST,
    port: getEnv().SMTP_PORT ? parseInt(getEnv().SMTP_PORT!, 10) : undefined,
    user: getEnv().SMTP_USER,
    pass: getEnv().SMTP_PASS,
  },
  from: getEnv().FROM_EMAIL,
});

export const getRateLimitConfig = () => ({
  windowMs: parseInt(getEnv().RATE_LIMIT_WINDOW_MS, 10),
  maxRequests: parseInt(getEnv().RATE_LIMIT_MAX_REQUESTS, 10),
});

export const getUrlConfig = () => ({
  frontend: getEnv().FRONTEND_URL,
  backend: getEnv().BACKEND_URL,
});
