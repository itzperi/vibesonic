import { Router } from 'express';
import { getDatabaseClient } from '@/database/connection';
import { asyncHandler } from '@/middleware/errorHandler';
import { authMiddleware } from '@/middleware/auth';

const router = Router();

// Get user analytics overview
router.get('/overview', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const days = parseInt(req.query.days as string) || 30;
  
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  
  const prisma = getDatabaseClient();
  
  // Get basic stats
  const [
    totalDocuments,
    totalGenerations,
    totalTokens,
    recentActivity,
    usageByDay,
    topTemplates,
  ] = await Promise.all([
    // Total documents
    prisma.document.count({
      where: { authorId: userId },
    }),
    
    // Total generations
    prisma.generation.count({
      where: { userId },
    }),
    
    // Total tokens used
    prisma.generation.aggregate({
      where: { userId },
      _sum: { totalTokens: true },
    }),
    
    // Recent activity (last 7 days)
    prisma.generation.count({
      where: {
        userId,
        createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      },
    }),
    
    // Usage by day
    prisma.$queryRaw`
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as generations,
        SUM(total_tokens) as tokens,
        SUM(cost) as cost
      FROM generations 
      WHERE user_id = ${userId} 
        AND created_at >= ${startDate}
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `,
    
    // Top templates
    prisma.generation.groupBy({
      by: ['templateId'],
      where: {
        userId,
        templateId: { not: null },
        createdAt: { gte: startDate },
      },
      _count: { templateId: true },
      orderBy: { _count: { templateId: 'desc' } },
      take: 5,
    }),
  ]);
  
  // Get template details for top templates
  const templateIds = topTemplates.map(t => t.templateId).filter(Boolean);
  const templateDetails = await prisma.template.findMany({
    where: { id: { in: templateIds as string[] } },
    select: { id: true, name: true, category: true },
  });
  
  const topTemplatesWithDetails = topTemplates.map(t => ({
    ...t,
    template: templateDetails.find(td => td.id === t.templateId),
  }));
  
  res.json({
    success: true,
    data: {
      overview: {
        totalDocuments,
        totalGenerations,
        totalTokens: totalTokens._sum.totalTokens || 0,
        recentActivity,
      },
      usageByDay,
      topTemplates: topTemplatesWithDetails,
      period: {
        days,
        startDate,
        endDate: new Date(),
      },
    },
  });
}));

// Get detailed usage statistics
router.get('/usage', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const days = parseInt(req.query.days as string) || 30;
  const groupBy = req.query.groupBy as string || 'day'; // day, week, month
  
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  
  const prisma = getDatabaseClient();
  
  // Usage by provider and model
  const usageByProvider = await prisma.generation.groupBy({
    by: ['provider', 'model'],
    where: {
      userId,
      createdAt: { gte: startDate },
    },
    _count: { id: true },
    _sum: { totalTokens: true, cost: true },
    orderBy: { _count: { id: 'desc' } },
  });
  
  // Usage by template category
  const usageByCategory = await prisma.$queryRaw`
    SELECT 
      t.category,
      COUNT(g.id) as generations,
      SUM(g.total_tokens) as tokens,
      SUM(g.cost) as cost
    FROM generations g
    JOIN templates t ON g.template_id = t.id
    WHERE g.user_id = ${userId} 
      AND g.created_at >= ${startDate}
    GROUP BY t.category
    ORDER BY generations DESC
  `;
  
  // Success rate
  const statusStats = await prisma.generation.groupBy({
    by: ['status'],
    where: {
      userId,
      createdAt: { gte: startDate },
    },
    _count: { status: true },
  });
  
  // Average response time
  const avgResponseTime = await prisma.generation.aggregate({
    where: {
      userId,
      createdAt: { gte: startDate },
      status: 'COMPLETED',
    },
    _avg: { duration: true },
  });
  
  res.json({
    success: true,
    data: {
      usageByProvider,
      usageByCategory,
      statusStats,
      avgResponseTime: avgResponseTime._avg.duration,
      period: {
        days,
        startDate,
        endDate: new Date(),
      },
    },
  });
}));

// Get document analytics
router.get('/documents', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const days = parseInt(req.query.days as string) || 30;
  
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  
  const prisma = getDatabaseClient();
  
  // Document creation over time
  const documentsByDay = await prisma.$queryRaw`
    SELECT 
      DATE(created_at) as date,
      COUNT(*) as documents
    FROM documents 
    WHERE author_id = ${userId} 
      AND created_at >= ${startDate}
    GROUP BY DATE(created_at)
    ORDER BY date ASC
  `;
  
  // Documents by visibility
  const documentsByVisibility = await prisma.document.groupBy({
    by: ['visibility'],
    where: {
      authorId: userId,
      createdAt: { gte: startDate },
    },
    _count: { visibility: true },
  });
  
  // Word count statistics
  const wordCountStats = await prisma.document.aggregate({
    where: {
      authorId: userId,
      createdAt: { gte: startDate },
    },
    _avg: { wordCount: true },
    _sum: { wordCount: true },
    _max: { wordCount: true },
    _min: { wordCount: true },
  });
  
  // Most active documents (by comments/updates)
  const activeDocuments = await prisma.document.findMany({
    where: {
      authorId: userId,
      createdAt: { gte: startDate },
    },
    select: {
      id: true,
      title: true,
      updatedAt: true,
      _count: {
        select: {
          comments: true,
          collaborators: true,
        },
      },
    },
    orderBy: [
      { updatedAt: 'desc' },
    ],
    take: 10,
  });
  
  res.json({
    success: true,
    data: {
      documentsByDay,
      documentsByVisibility,
      wordCountStats,
      activeDocuments,
      period: {
        days,
        startDate,
        endDate: new Date(),
      },
    },
  });
}));

// Get collaboration analytics
router.get('/collaboration', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const days = parseInt(req.query.days as string) || 30;
  
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  
  const prisma = getDatabaseClient();
  
  // Comments given and received
  const commentsGiven = await prisma.comment.count({
    where: {
      authorId: userId,
      createdAt: { gte: startDate },
    },
  });
  
  const commentsReceived = await prisma.comment.count({
    where: {
      document: { authorId: userId },
      authorId: { not: userId },
      createdAt: { gte: startDate },
    },
  });
  
  // Documents shared
  const documentsShared = await prisma.document.count({
    where: {
      authorId: userId,
      collaborators: { some: {} },
      createdAt: { gte: startDate },
    },
  });
  
  // Collaborations (documents user has access to but doesn't own)
  const collaborations = await prisma.documentCollaborator.count({
    where: {
      userId,
      addedAt: { gte: startDate },
    },
  });
  
  // Team activity
  const teamActivity = await prisma.teamMember.findMany({
    where: { userId },
    select: {
      team: {
        select: {
          id: true,
          name: true,
          _count: {
            select: {
              documents: {
                where: { createdAt: { gte: startDate } },
              },
              members: true,
            },
          },
        },
      },
    },
  });
  
  res.json({
    success: true,
    data: {
      commentsGiven,
      commentsReceived,
      documentsShared,
      collaborations,
      teamActivity,
      period: {
        days,
        startDate,
        endDate: new Date(),
      },
    },
  });
}));

// Export analytics data
router.get('/export', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const format = req.query.format as string || 'json';
  const startDate = req.query.startDate ? new Date(req.query.startDate as string) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const endDate = req.query.endDate ? new Date(req.query.endDate as string) : new Date();
  
  const prisma = getDatabaseClient();
  
  // Get all user data
  const [generations, documents, usageRecords] = await Promise.all([
    prisma.generation.findMany({
      where: {
        userId,
        createdAt: { gte: startDate, lte: endDate },
      },
      select: {
        id: true,
        prompt: true,
        model: true,
        provider: true,
        status: true,
        totalTokens: true,
        cost: true,
        duration: true,
        createdAt: true,
        template: {
          select: { name: true, category: true },
        },
      },
    }),
    
    prisma.document.findMany({
      where: {
        authorId: userId,
        createdAt: { gte: startDate, lte: endDate },
      },
      select: {
        id: true,
        title: true,
        visibility: true,
        wordCount: true,
        readTime: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: {
            comments: true,
            collaborators: true,
          },
        },
      },
    }),
    
    prisma.usageRecord.findMany({
      where: {
        userId,
        createdAt: { gte: startDate, lte: endDate },
      },
    }),
  ]);
  
  const exportData = {
    metadata: {
      userId,
      exportDate: new Date().toISOString(),
      period: { startDate, endDate },
    },
    generations,
    documents,
    usageRecords,
  };
  
  if (format === 'csv') {
    // Convert to CSV format (simplified)
    let csv = 'Type,Date,Description,Tokens,Cost\n';
    
    generations.forEach(g => {
      csv += `Generation,${g.createdAt},${g.template?.name || 'Custom'},${g.totalTokens},${g.cost}\n`;
    });
    
    documents.forEach(d => {
      csv += `Document,${d.createdAt},${d.title},${d.wordCount},0\n`;
    });
    
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=analytics.csv');
    res.send(csv);
  } else {
    res.json({
      success: true,
      data: exportData,
    });
  }
}));

export default router;
