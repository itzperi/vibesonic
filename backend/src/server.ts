import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { Server as SocketServer } from 'socket.io';
import dotenv from 'dotenv';

import { errorHandler } from '@/middleware/errorHandler';
import { notFoundHandler } from '@/middleware/notFoundHandler';
import { authMiddleware } from '@/middleware/auth';
import { validateEnv } from '@/config/env';
import { connectDatabase } from '@/database/connection';
import { connectRedis } from '@/config/redis';
import { logger } from '@/utils/logger';
import { setupMetrics } from '@/utils/metrics';

// Route imports
import authRoutes from '@/routes/auth';
import userRoutes from '@/routes/users';
import documentRoutes from '@/routes/documents';
import templateRoutes from '@/routes/templates';
import generationRoutes from '@/routes/generation';
import billingRoutes from '@/routes/billing';
import analyticsRoutes from '@/routes/analytics';
import adminRoutes from '@/routes/admin';
import healthRoutes from '@/routes/health';

// Socket handlers
import { setupSocketHandlers } from '@/services/socket';

// Load environment variables
dotenv.config();

class Application {
  public app: express.Application;
  public server: any;
  public io: SocketServer;
  
  constructor() {
    this.app = express();
    this.server = createServer(this.app);
    this.io = new SocketServer(this.server, {
      cors: {
        origin: process.env.FRONTEND_URL || 'http://localhost:3000',
        methods: ['GET', 'POST'],
        credentials: true,
      },
    });
    
    this.initializeEnvironment();
    this.initializeMiddleware();
    this.initializeRoutes();
    this.initializeSocket();
    this.initializeErrorHandling();
  }

  private initializeEnvironment(): void {
    try {
      validateEnv();
      logger.info('Environment variables validated successfully');
    } catch (error) {
      logger.error('Environment validation failed:', error);
      process.exit(1);
    }
  }

  private initializeMiddleware(): void {
    // Security middleware
    this.app.use(helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
          imgSrc: ["'self'", "data:", "https:"],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          mediaSrc: ["'self'"],
          frameSrc: ["'none'"],
        },
      },
    }));

    // CORS configuration
    this.app.use(cors({
      origin: (origin, callback) => {
        const allowedOrigins = [
          process.env.FRONTEND_URL || 'http://localhost:3000',
          'http://localhost:3000',
          'http://localhost:3001',
        ];
        
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Not allowed by CORS'));
        }
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key'],
    }));

    // Rate limiting
    const limiter = rateLimit({
      windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000'), // 15 minutes
      max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '100'),
      message: {
        error: 'Too many requests from this IP, please try again later.',
      },
      standardHeaders: true,
      legacyHeaders: false,
    });
    this.app.use('/api/', limiter);

    // Body parsing and compression
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '10mb' }));
    this.app.use(compression());

    // Logging
    this.app.use(morgan('combined', {
      stream: {
        write: (message: string) => {
          logger.info(message.trim());
        },
      },
    }));

    // Metrics
    setupMetrics(this.app);

    // Health check
    this.app.get('/health', (req, res) => {
      res.status(200).json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        environment: process.env.NODE_ENV,
      });
    });
  }

  private initializeRoutes(): void {
    // API routes
    this.app.use('/api/auth', authRoutes);
    this.app.use('/api/users', authMiddleware, userRoutes);
    this.app.use('/api/documents', authMiddleware, documentRoutes);
    this.app.use('/api/templates', authMiddleware, templateRoutes);
    this.app.use('/api/generate', authMiddleware, generationRoutes);
    this.app.use('/api/billing', authMiddleware, billingRoutes);
    this.app.use('/api/analytics', authMiddleware, analyticsRoutes);
    this.app.use('/api/admin', authMiddleware, adminRoutes);
    this.app.use('/api/health', healthRoutes);

    // API documentation
    this.app.get('/docs', (req, res) => {
      res.json({
        message: 'Writesonic Clone API Documentation',
        version: '1.0.0',
        endpoints: {
          auth: '/api/auth',
          users: '/api/users',
          documents: '/api/documents',
          templates: '/api/templates',
          generation: '/api/generate',
          billing: '/api/billing',
          analytics: '/api/analytics',
          admin: '/api/admin',
          health: '/api/health',
        },
        websocket: '/socket.io',
      });
    });
  }

  private initializeSocket(): void {
    setupSocketHandlers(this.io);
    logger.info('Socket.IO handlers initialized');
  }

  private initializeErrorHandling(): void {
    // 404 handler
    this.app.use(notFoundHandler);
    
    // Global error handler
    this.app.use(errorHandler);
  }

  public async initialize(): Promise<void> {
    try {
      // Connect to databases
      await connectDatabase();
      await connectRedis();
      
      logger.info('All database connections established');
    } catch (error) {
      logger.error('Failed to initialize application:', error);
      process.exit(1);
    }
  }

  public listen(): void {
    const port = process.env.PORT || 8000;
    
    this.server.listen(port, () => {
      logger.info(`🚀 Server running on port ${port}`);
      logger.info(`📚 API Documentation: http://localhost:${port}/docs`);
      logger.info(`🏥 Health Check: http://localhost:${port}/health`);
      logger.info(`🔌 Socket.IO: http://localhost:${port}/socket.io`);
      logger.info(`🌍 Environment: ${process.env.NODE_ENV}`);
    });

    // Graceful shutdown
    process.on('SIGTERM', this.gracefulShutdown.bind(this));
    process.on('SIGINT', this.gracefulShutdown.bind(this));
  }

  private gracefulShutdown(): void {
    logger.info('Received shutdown signal, closing server...');
    
    this.server.close(() => {
      logger.info('HTTP server closed');
      
      // Close database connections
      // This will be implemented in the database connection file
      
      process.exit(0);
    });

    // Force shutdown after 30 seconds
    setTimeout(() => {
      logger.error('Could not close connections in time, forcefully shutting down');
      process.exit(1);
    }, 30000);
  }
}

// Initialize and start the application
async function bootstrap() {
  const app = new Application();
  
  await app.initialize();
  app.listen();
}

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
  process.exit(1);
});

// Start the application
if (require.main === module) {
  bootstrap().catch((error) => {
    logger.error('Failed to start application:', error);
    process.exit(1);
  });
}

export default Application;
