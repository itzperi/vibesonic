import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { JsonWebTokenError, TokenExpiredError } from 'jsonwebtoken';
import { logError } from '@/utils/logger';
import { isDevelopment } from '@/config/env';

export interface AppError extends Error {
  statusCode?: number;
  isOperational?: boolean;
  code?: string;
}

export class CustomError extends Error implements AppError {
  public statusCode: number;
  public isOperational: boolean;
  public code?: string;

  constructor(message: string, statusCode: number = 500, isOperational: boolean = true, code?: string) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    this.code = code;

    Error.captureStackTrace(this, this.constructor);
  }
}

// Specific error classes
export class ValidationError extends CustomError {
  constructor(message: string, details?: any) {
    super(message, 400, true, 'VALIDATION_ERROR');
    this.name = 'ValidationError';
  }
}

export class AuthenticationError extends CustomError {
  constructor(message: string = 'Authentication required') {
    super(message, 401, true, 'AUTHENTICATION_ERROR');
    this.name = 'AuthenticationError';
  }
}

export class AuthorizationError extends CustomError {
  constructor(message: string = 'Insufficient permissions') {
    super(message, 403, true, 'AUTHORIZATION_ERROR');
    this.name = 'AuthorizationError';
  }
}

export class NotFoundError extends CustomError {
  constructor(message: string = 'Resource not found') {
    super(message, 404, true, 'NOT_FOUND_ERROR');
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends CustomError {
  constructor(message: string = 'Resource already exists') {
    super(message, 409, true, 'CONFLICT_ERROR');
    this.name = 'ConflictError';
  }
}

export class RateLimitError extends CustomError {
  constructor(message: string = 'Rate limit exceeded') {
    super(message, 429, true, 'RATE_LIMIT_ERROR');
    this.name = 'RateLimitError';
  }
}

export class InternalServerError extends CustomError {
  constructor(message: string = 'Internal server error') {
    super(message, 500, false, 'INTERNAL_SERVER_ERROR');
    this.name = 'InternalServerError';
  }
}

// Error response formatter
const formatErrorResponse = (error: AppError, req: Request) => {
  const response: any = {
    success: false,
    error: {
      message: error.message,
      code: error.code || 'UNKNOWN_ERROR',
      statusCode: error.statusCode || 500,
    },
    timestamp: new Date().toISOString(),
    path: req.path,
    method: req.method,
  };

  // Add request ID if available
  if (req.headers['x-request-id']) {
    response.requestId = req.headers['x-request-id'];
  }

  // Add stack trace in development
  if (isDevelopment() && error.stack) {
    response.error.stack = error.stack;
  }

  // Add validation details for validation errors
  if (error instanceof ZodError) {
    response.error.details = error.errors.map(err => ({
      field: err.path.join('.'),
      message: err.message,
      code: err.code,
    }));
  }

  return response;
};

// Handle different types of errors
const handlePrismaError = (error: Prisma.PrismaClientKnownRequestError): AppError => {
  switch (error.code) {
    case 'P2002':
      return new ConflictError(
        `Unique constraint violation: ${error.meta?.target || 'unknown field'}`
      );
    case 'P2014':
      return new ValidationError(
        'Invalid ID provided for the related record'
      );
    case 'P2003':
      return new ValidationError(
        'Foreign key constraint violation'
      );
    case 'P2025':
      return new NotFoundError('Record not found');
    default:
      return new InternalServerError(
        isDevelopment() ? error.message : 'Database operation failed'
      );
  }
};

const handleJWTError = (error: JsonWebTokenError): AppError => {
  if (error instanceof TokenExpiredError) {
    return new AuthenticationError('Token has expired');
  }
  return new AuthenticationError('Invalid token');
};

const handleZodError = (error: ZodError): AppError => {
  const message = error.errors
    .map(err => `${err.path.join('.')}: ${err.message}`)
    .join(', ');
  
  return new ValidationError(`Validation failed: ${message}`);
};

// Main error handler middleware
export const errorHandler = (
  error: Error,
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  let appError: AppError;

  // Convert known errors to AppError instances
  if (error instanceof CustomError) {
    appError = error;
  } else if (error instanceof Prisma.PrismaClientKnownRequestError) {
    appError = handlePrismaError(error);
  } else if (error instanceof Prisma.PrismaClientValidationError) {
    appError = new ValidationError('Invalid data provided');
  } else if (error instanceof JsonWebTokenError) {
    appError = handleJWTError(error);
  } else if (error instanceof ZodError) {
    appError = handleZodError(error);
  } else {
    // Unknown error
    appError = new InternalServerError(
      isDevelopment() ? error.message : 'Something went wrong'
    );
  }

  // Log the error
  logError(
    `${appError.name}: ${appError.message}`,
    error,
    {
      url: req.url,
      method: req.method,
      ip: req.ip,
      userAgent: req.get('User-Agent'),
      userId: (req as any).user?.id,
      statusCode: appError.statusCode,
    }
  );

  // Send error response
  const errorResponse = formatErrorResponse(appError, req);
  res.status(appError.statusCode || 500).json(errorResponse);
};

// Async error wrapper
export const asyncHandler = (
  fn: (req: Request, res: Response, next: NextFunction) => Promise<any>
) => {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

// 404 handler for unmatched routes
export const notFoundHandler = (req: Request, res: Response, next: NextFunction) => {
  const error = new NotFoundError(`Route ${req.method} ${req.path} not found`);
  next(error);
};

// Global unhandled rejection handler
process.on('unhandledRejection', (reason: any, promise: Promise<any>) => {
  logError('Unhandled Rejection', new Error(reason), { promise });
  
  // In production, you might want to gracefully shutdown
  if (!isDevelopment()) {
    process.exit(1);
  }
});

// Global uncaught exception handler
process.on('uncaughtException', (error: Error) => {
  logError('Uncaught Exception', error);
  
  // Always exit on uncaught exceptions
  process.exit(1);
});

export default errorHandler;
