import { Router } from 'express';
import { checkDatabaseHealth } from '@/database/connection';
import RedisService from '@/config/redis';
import { asyncHandler } from '@/middleware/errorHandler';

const router = Router();

// Basic health check
router.get('/', asyncHandler(async (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV,
  });
}));

// Detailed health check
router.get('/detailed', asyncHandler(async (req, res) => {
  const checks = {
    server: true,
    database: false,
    redis: false,
  };

  try {
    // Check database
    checks.database = await checkDatabaseHealth();
  } catch (error) {
    checks.database = false;
  }

  try {
    // Check Redis
    const redis = new RedisService();
    await redis.ping();
    checks.redis = true;
  } catch (error) {
    checks.redis = false;
  }

  const isHealthy = Object.values(checks).every(Boolean);

  res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? 'healthy' : 'unhealthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV,
    checks,
  });
}));

// Readiness probe (for Kubernetes)
router.get('/ready', asyncHandler(async (req, res) => {
  const isReady = await checkDatabaseHealth();
  
  res.status(isReady ? 200 : 503).json({
    status: isReady ? 'ready' : 'not ready',
    timestamp: new Date().toISOString(),
  });
}));

// Liveness probe (for Kubernetes)
router.get('/live', asyncHandler(async (req, res) => {
  res.json({
    status: 'alive',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
}));

export default router;
