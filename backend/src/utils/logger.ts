import winston from 'winston';
import { getEnv, isDevelopment } from '@/config/env';

// Define log levels
const levels = {
  error: 0,
  warn: 1,
  info: 2,
  http: 3,
  debug: 4,
};

// Define colors for each level
const colors = {
  error: 'red',
  warn: 'yellow',
  info: 'green',
  http: 'magenta',
  debug: 'white',
};

// Tell winston about our colors
winston.addColors(colors);

// Define log format
const format = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss:ms' }),
  winston.format.colorize({ all: true }),
  winston.format.printf(
    (info) => `${info.timestamp} ${info.level}: ${info.message}`
  )
);

// Define production format (no colors, JSON structured)
const productionFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

// Define which logs to print based on environment
const level = () => {
  const env = getEnv();
  return env.LOG_LEVEL || (isDevelopment() ? 'debug' : 'warn');
};

// Define transports
const transports = [
  // Console transport
  new winston.transports.Console({
    format: isDevelopment() ? format : productionFormat,
  }),
  
  // File transport for errors
  new winston.transports.File({
    filename: 'logs/error.log',
    level: 'error',
    format: productionFormat,
  }),
  
  // File transport for all logs
  new winston.transports.File({
    filename: 'logs/combined.log',
    format: productionFormat,
  }),
];

// Create the logger
export const logger = winston.createLogger({
  level: level(),
  levels,
  format: isDevelopment() ? format : productionFormat,
  transports,
  // Don't exit on handled exceptions
  exitOnError: false,
});

// Custom log methods for common patterns
export const logError = (message: string, error?: Error | unknown, metadata?: any) => {
  const errorDetails = error instanceof Error 
    ? { message: error.message, stack: error.stack, name: error.name }
    : error;
    
  logger.error(message, {
    error: errorDetails,
    metadata,
    timestamp: new Date().toISOString(),
  });
};

export const logInfo = (message: string, metadata?: any) => {
  logger.info(message, {
    metadata,
    timestamp: new Date().toISOString(),
  });
};

export const logWarn = (message: string, metadata?: any) => {
  logger.warn(message, {
    metadata,
    timestamp: new Date().toISOString(),
  });
};

export const logDebug = (message: string, metadata?: any) => {
  logger.debug(message, {
    metadata,
    timestamp: new Date().toISOString(),
  });
};

export const logHttp = (message: string, metadata?: any) => {
  logger.http(message, {
    metadata,
    timestamp: new Date().toISOString(),
  });
};

// Request logging helper
export const logRequest = (req: any, res: any, responseTime?: number) => {
  const { method, url, ip, headers } = req;
  const { statusCode } = res;
  
  logHttp(`${method} ${url}`, {
    ip,
    statusCode,
    responseTime: responseTime ? `${responseTime}ms` : undefined,
    userAgent: headers['user-agent'],
    contentLength: headers['content-length'],
  });
};

// Database operation logging
export const logDatabase = (operation: string, table: string, duration?: number, error?: Error) => {
  if (error) {
    logError(`Database ${operation} failed on ${table}`, error, { duration });
  } else {
    logDebug(`Database ${operation} on ${table}`, { duration: duration ? `${duration}ms` : undefined });
  }
};

// AI operation logging
export const logAI = (provider: string, model: string, tokens?: number, cost?: number, error?: Error) => {
  if (error) {
    logError(`AI generation failed`, error, { provider, model, tokens, cost });
  } else {
    logInfo(`AI generation completed`, { provider, model, tokens, cost });
  }
};

// Authentication logging
export const logAuth = (action: string, userId?: string, ip?: string, success: boolean = true, error?: Error) => {
  const level = success ? 'info' : 'warn';
  const message = `Auth ${action} ${success ? 'successful' : 'failed'}`;
  
  logger[level](message, {
    userId,
    ip,
    action,
    success,
    error: error ? { message: error.message, name: error.name } : undefined,
    timestamp: new Date().toISOString(),
  });
};

// Payment logging
export const logPayment = (action: string, amount?: number, currency?: string, customerId?: string, error?: Error) => {
  if (error) {
    logError(`Payment ${action} failed`, error, { amount, currency, customerId });
  } else {
    logInfo(`Payment ${action} successful`, { amount, currency, customerId });
  }
};

// Security event logging
export const logSecurity = (event: string, severity: 'low' | 'medium' | 'high', details?: any) => {
  const level = severity === 'high' ? 'error' : severity === 'medium' ? 'warn' : 'info';
  
  logger[level](`Security event: ${event}`, {
    severity,
    details,
    timestamp: new Date().toISOString(),
  });
};

// Create logs directory if it doesn't exist
import fs from 'fs';
import path from 'path';

const logsDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

export default logger;
