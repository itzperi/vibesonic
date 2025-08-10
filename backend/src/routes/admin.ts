import { Router } from 'express';
import { z } from 'zod';
import { getDatabaseClient } from '@/database/connection';
import { asyncHandler, ValidationError, NotFoundError, AuthorizationError } from '@/middleware/errorHandler';
import { authMiddleware, requireRole } from '@/middleware/auth';

const router = Router();

// Admin middleware - only allow admin/enterprise users
const adminMiddleware = requireRole('ENTERPRISE', 'PRO'); // Assuming admin features for higher tiers

// Get platform statistics
router.get('/stats', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const prisma = getDatabaseClient();
  
  const [
    totalUsers,
    activeUsers,
    totalDocuments,
    totalGenerations,
    totalTokensUsed,
    recentSignups,
    planDistribution,
    usageStats,
  ] = await Promise.all([
    // Total users
    prisma.user.count(),
    
    // Active users (logged in within last 30 days)
    prisma.user.count({
      where: {
        lastLoginAt: {
          gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        },
      },
    }),
    
    // Total documents
    prisma.document.count(),
    
    // Total generations
    prisma.generation.count(),
    
    // Total tokens used
    prisma.generation.aggregate({
      _sum: { totalTokens: true },
    }),
    
    // Recent signups (last 30 days)
    prisma.user.count({
      where: {
        createdAt: {
          gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        },
      },
    }),
    
    // Plan distribution
    prisma.user.groupBy({
      by: ['planType'],
      _count: { planType: true },
    }),
    
    // Usage statistics by day (last 30 days)
    prisma.$queryRaw`
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as generations,
        SUM(total_tokens) as tokens,
        SUM(cost) as revenue
      FROM generations 
      WHERE created_at >= NOW() - INTERVAL '30 days'
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `,
  ]);
  
  res.json({
    success: true,
    data: {
      overview: {
        totalUsers,
        activeUsers,
        totalDocuments,
        totalGenerations,
        totalTokensUsed: totalTokensUsed._sum.totalTokens || 0,
        recentSignups,
      },
      planDistribution,
      usageStats,
    },
  });
}));

// Get user list with filters
router.get('/users', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 25, 100);
  const search = req.query.search as string;
  const planType = req.query.planType as string;
  const isActive = req.query.isActive as string;
  const sortBy = req.query.sortBy as string || 'createdAt';
  const sortOrder = req.query.sortOrder as string || 'desc';
  
  const skip = (page - 1) * limit;
  
  const where: any = {};
  
  if (search) {
    where.OR = [
      { email: { contains: search, mode: 'insensitive' } },
      { firstName: { contains: search, mode: 'insensitive' } },
      { lastName: { contains: search, mode: 'insensitive' } },
      { username: { contains: search, mode: 'insensitive' } },
    ];
  }
  
  if (planType) {
    where.planType = planType;
  }
  
  if (isActive !== undefined) {
    where.isActive = isActive === 'true';
  }
  
  const orderBy: any = {};
  orderBy[sortBy] = sortOrder;
  
  const prisma = getDatabaseClient();
  
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy,
      skip,
      take: limit,
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        planType: true,
        planStatus: true,
        isActive: true,
        tokensUsed: true,
        tokensLimit: true,
        requestsUsed: true,
        requestsLimit: true,
        createdAt: true,
        lastLoginAt: true,
        _count: {
          select: {
            documents: true,
            generations: true,
            ownedTeams: true,
          },
        },
      },
    }),
    prisma.user.count({ where }),
  ]);
  
  res.json({
    success: true,
    data: {
      users,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    },
  });
}));

// Get single user details
router.get('/users/:id', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  
  const prisma = getDatabaseClient();
  
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      ownedTeams: {
        select: {
          id: true,
          name: true,
          planType: true,
          _count: { select: { members: true } },
        },
      },
      teamMemberships: {
        select: {
          role: true,
          team: {
            select: {
              id: true,
              name: true,
              planType: true,
            },
          },
        },
      },
      _count: {
        select: {
          documents: true,
          generations: true,
          usageRecords: true,
        },
      },
    },
  });
  
  if (!user) {
    throw new NotFoundError('User not found');
  }
  
  // Get recent activity
  const recentGenerations = await prisma.generation.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: {
      id: true,
      model: true,
      provider: true,
      status: true,
      totalTokens: true,
      cost: true,
      createdAt: true,
    },
  });
  
  const recentDocuments = await prisma.document.findMany({
    where: { authorId: userId },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: {
      id: true,
      title: true,
      visibility: true,
      wordCount: true,
      createdAt: true,
    },
  });
  
  // Remove sensitive data
  const { password, ...userWithoutPassword } = user as any;
  
  res.json({
    success: true,
    data: {
      user: userWithoutPassword,
      recentGenerations,
      recentDocuments,
    },
  });
}));

// Update user (admin action)
router.put('/users/:id', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const updateData = req.body;
  
  // Validate allowed fields for admin update
  const allowedFields = [
    'isActive',
    'planType',
    'planStatus',
    'tokensLimit',
    'requestsLimit',
    'emailVerified',
  ];
  
  const filteredData = Object.keys(updateData)
    .filter(key => allowedFields.includes(key))
    .reduce((obj: any, key) => {
      obj[key] = updateData[key];
      return obj;
    }, {});
  
  if (Object.keys(filteredData).length === 0) {
    throw new ValidationError('No valid fields provided for update');
  }
  
  const prisma = getDatabaseClient();
  
  const updatedUser = await prisma.user.update({
    where: { id: userId },
    data: filteredData,
    select: {
      id: true,
      email: true,
      planType: true,
      planStatus: true,
      isActive: true,
      tokensLimit: true,
      requestsLimit: true,
      emailVerified: true,
      updatedAt: true,
    },
  });
  
  res.json({
    success: true,
    message: 'User updated successfully',
    data: { user: updatedUser },
  });
}));

// Get templates for moderation
router.get('/templates', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 25, 100);
  const visibility = req.query.visibility as string;
  const category = req.query.category as string;
  const featured = req.query.featured as string;
  
  const skip = (page - 1) * limit;
  
  const where: any = {};
  
  if (visibility) {
    where.visibility = visibility;
  }
  
  if (category) {
    where.category = category;
  }
  
  if (featured !== undefined) {
    where.isFeatured = featured === 'true';
  }
  
  const prisma = getDatabaseClient();
  
  const [templates, total] = await Promise.all([
    prisma.template.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      include: {
        author: {
          select: {
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        _count: {
          select: {
            generations: true,
          },
        },
      },
    }),
    prisma.template.count({ where }),
  ]);
  
  res.json({
    success: true,
    data: {
      templates,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    },
  });
}));

// Update template (moderation)
router.put('/templates/:id', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const templateId = req.params.id;
  const { isFeatured, visibility, isPublic } = req.body;
  
  const updateData: any = {};
  
  if (isFeatured !== undefined) {
    updateData.isFeatured = isFeatured;
  }
  
  if (visibility !== undefined) {
    updateData.visibility = visibility;
  }
  
  if (isPublic !== undefined) {
    updateData.isPublic = isPublic;
  }
  
  if (Object.keys(updateData).length === 0) {
    throw new ValidationError('No valid fields provided for update');
  }
  
  const prisma = getDatabaseClient();
  
  const updatedTemplate = await prisma.template.update({
    where: { id: templateId },
    data: updateData,
    include: {
      author: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
        },
      },
    },
  });
  
  res.json({
    success: true,
    message: 'Template updated successfully',
    data: { template: updatedTemplate },
  });
}));

// Delete template (moderation)
router.delete('/templates/:id', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const templateId = req.params.id;
  
  const prisma = getDatabaseClient();
  
  await prisma.template.delete({
    where: { id: templateId },
  });
  
  res.json({
    success: true,
    message: 'Template deleted successfully',
  });
}));

// Get system health and metrics
router.get('/health', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const prisma = getDatabaseClient();
  
  // Database health check
  const dbHealth = await prisma.$queryRaw`SELECT 1 as health`
    .then(() => ({ status: 'healthy', latency: Date.now() }))
    .catch(error => ({ status: 'unhealthy', error: error.message }));
  
  // Recent error count
  const recentErrors = await prisma.generation.count({
    where: {
      status: 'FAILED',
      createdAt: {
        gte: new Date(Date.now() - 24 * 60 * 60 * 1000), // Last 24 hours
      },
    },
  });
  
  // Average response time
  const avgResponseTime = await prisma.generation.aggregate({
    where: {
      status: 'COMPLETED',
      createdAt: {
        gte: new Date(Date.now() - 24 * 60 * 60 * 1000),
      },
    },
    _avg: { duration: true },
  });
  
  // System load metrics
  const systemMetrics = {
    uptime: process.uptime(),
    memoryUsage: process.memoryUsage(),
    cpuUsage: process.cpuUsage(),
  };
  
  res.json({
    success: true,
    data: {
      database: dbHealth,
      errorRate: recentErrors,
      avgResponseTime: avgResponseTime._avg.duration,
      system: systemMetrics,
      timestamp: new Date().toISOString(),
    },
  });
}));

// Export system data
router.get('/export', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const type = req.query.type as string; // users, templates, analytics
  const format = req.query.format as string || 'json';
  const startDate = req.query.startDate ? new Date(req.query.startDate as string) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const endDate = req.query.endDate ? new Date(req.query.endDate as string) : new Date();
  
  const prisma = getDatabaseClient();
  
  let data: any = {};
  
  switch (type) {
    case 'users':
      data = await prisma.user.findMany({
        where: {
          createdAt: { gte: startDate, lte: endDate },
        },
        select: {
          id: true,
          email: true,
          planType: true,
          isActive: true,
          createdAt: true,
          _count: {
            select: {
              documents: true,
              generations: true,
            },
          },
        },
      });
      break;
      
    case 'templates':
      data = await prisma.template.findMany({
        where: {
          createdAt: { gte: startDate, lte: endDate },
        },
        select: {
          id: true,
          name: true,
          category: true,
          visibility: true,
          useCount: true,
          rating: true,
          createdAt: true,
        },
      });
      break;
      
    case 'analytics':
      data = await prisma.generation.findMany({
        where: {
          createdAt: { gte: startDate, lte: endDate },
        },
        select: {
          provider: true,
          model: true,
          status: true,
          totalTokens: true,
          cost: true,
          duration: true,
          createdAt: true,
        },
      });
      break;
      
    default:
      throw new ValidationError('Invalid export type');
  }
  
  if (format === 'csv' && Array.isArray(data)) {
    // Convert to CSV (simplified)
    const headers = Object.keys(data[0] || {});
    let csv = headers.join(',') + '\n';
    
    data.forEach(row => {
      const values = headers.map(header => JSON.stringify(row[header] || ''));
      csv += values.join(',') + '\n';
    });
    
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=${type}_export.csv`);
    res.send(csv);
  } else {
    res.json({
      success: true,
      data: {
        type,
        period: { startDate, endDate },
        records: data,
      },
    });
  }
}));

export default router;
