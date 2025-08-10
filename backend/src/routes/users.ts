import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { getDatabaseClient } from '@/database/connection';
import { asyncHandler, ValidationError, NotFoundError, ConflictError } from '@/middleware/errorHandler';
import { authMiddleware } from '@/middleware/auth';

const router = Router();

// Validation schemas
const updateProfileSchema = z.object({
  firstName: z.string().min(1, 'First name is required').optional(),
  lastName: z.string().min(1, 'Last name is required').optional(),
  username: z.string().min(3, 'Username must be at least 3 characters').optional(),
  bio: z.string().max(500, 'Bio must be less than 500 characters').optional(),
  avatar: z.string().url('Invalid avatar URL').optional(),
  timezone: z.string().optional(),
  language: z.string().optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
});

const updatePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

const updatePreferencesSchema = z.object({
  timezone: z.string().optional(),
  language: z.string().optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
  emailNotifications: z.boolean().optional(),
  marketingEmails: z.boolean().optional(),
});

// Get user profile
router.get('/profile', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      username: true,
      firstName: true,
      lastName: true,
      avatar: true,
      bio: true,
      timezone: true,
      language: true,
      theme: true,
      planType: true,
      planStatus: true,
      tokensUsed: true,
      tokensLimit: true,
      requestsUsed: true,
      requestsLimit: true,
      emailVerified: true,
      createdAt: true,
      lastLoginAt: true,
      ownedTeams: {
        select: {
          id: true,
          name: true,
          slug: true,
          planType: true,
        },
      },
      teamMemberships: {
        select: {
          role: true,
          team: {
            select: {
              id: true,
              name: true,
              slug: true,
              planType: true,
            },
          },
        },
      },
    },
  });
  
  if (!user) {
    throw new NotFoundError('User not found');
  }
  
  res.json({
    success: true,
    data: { user },
  });
}));

// Update user profile
router.put('/profile', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const validatedData = updateProfileSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  
  // Check if username is taken (if provided)
  if (validatedData.username) {
    const existingUser = await prisma.user.findFirst({
      where: {
        username: validatedData.username,
        NOT: { id: userId },
      },
    });
    
    if (existingUser) {
      throw new ConflictError('Username already taken');
    }
  }
  
  // Update user
  const updatedUser = await prisma.user.update({
    where: { id: userId },
    data: validatedData,
    select: {
      id: true,
      email: true,
      username: true,
      firstName: true,
      lastName: true,
      avatar: true,
      bio: true,
      timezone: true,
      language: true,
      theme: true,
      updatedAt: true,
    },
  });
  
  res.json({
    success: true,
    message: 'Profile updated successfully',
    data: { user: updatedUser },
  });
}));

// Update password
router.put('/password', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const validatedData = updatePasswordSchema.parse(req.body);
  const { currentPassword, newPassword } = validatedData;
  
  const prisma = getDatabaseClient();
  
  // Get current user with password
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { password: true },
  });
  
  if (!user || !user.password) {
    throw new NotFoundError('User not found');
  }
  
  // Verify current password
  const isValidPassword = await bcrypt.compare(currentPassword, user.password);
  if (!isValidPassword) {
    throw new ValidationError('Current password is incorrect');
  }
  
  // Hash new password
  const hashedPassword = await bcrypt.hash(newPassword, 12);
  
  // Update password
  await prisma.user.update({
    where: { id: userId },
    data: { password: hashedPassword },
  });
  
  res.json({
    success: true,
    message: 'Password updated successfully',
  });
}));

// Get user usage statistics
router.get('/usage', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  
  // Get current usage
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      tokensUsed: true,
      tokensLimit: true,
      requestsUsed: true,
      requestsLimit: true,
      planType: true,
    },
  });
  
  if (!user) {
    throw new NotFoundError('User not found');
  }
  
  // Get usage history (last 30 days)
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  
  const usageHistory = await prisma.usageRecord.findMany({
    where: {
      userId,
      createdAt: { gte: thirtyDaysAgo },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  
  // Get recent generations
  const recentGenerations = await prisma.generation.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: {
      id: true,
      prompt: true,
      model: true,
      provider: true,
      totalTokens: true,
      cost: true,
      status: true,
      createdAt: true,
      template: {
        select: {
          name: true,
          category: true,
        },
      },
    },
  });
  
  res.json({
    success: true,
    data: {
      currentUsage: {
        tokens: {
          used: user.tokensUsed,
          limit: user.tokensLimit,
          percentage: Math.round((user.tokensUsed / user.tokensLimit) * 100),
        },
        requests: {
          used: user.requestsUsed,
          limit: user.requestsLimit,
          percentage: Math.round((user.requestsUsed / user.requestsLimit) * 100),
        },
        planType: user.planType,
      },
      history: usageHistory,
      recentGenerations,
    },
  });
}));

// Get user documents
router.get('/documents', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
  const search = req.query.search as string;
  const visibility = req.query.visibility as string;
  const isArchived = req.query.archived === 'true';
  
  const skip = (page - 1) * limit;
  
  const where: any = {
    authorId: userId,
    isArchived,
  };
  
  if (search) {
    where.OR = [
      { title: { contains: search, mode: 'insensitive' } },
      { excerpt: { contains: search, mode: 'insensitive' } },
    ];
  }
  
  if (visibility) {
    where.visibility = visibility;
  }
  
  const prisma = getDatabaseClient();
  
  const [documents, total] = await Promise.all([
    prisma.document.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip,
      take: limit,
      select: {
        id: true,
        title: true,
        slug: true,
        excerpt: true,
        visibility: true,
        wordCount: true,
        readTime: true,
        tags: true,
        createdAt: true,
        updatedAt: true,
        publishedAt: true,
        template: {
          select: {
            name: true,
            category: true,
          },
        },
        collaborators: {
          select: {
            permission: true,
            user: {
              select: {
                firstName: true,
                lastName: true,
                avatar: true,
              },
            },
          },
        },
      },
    }),
    prisma.document.count({ where }),
  ]);
  
  res.json({
    success: true,
    data: {
      documents,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    },
  });
}));

// Get user templates
router.get('/templates', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
  const category = req.query.category as string;
  
  const skip = (page - 1) * limit;
  
  const where: any = {
    authorId: userId,
  };
  
  if (category) {
    where.category = category;
  }
  
  const prisma = getDatabaseClient();
  
  const [templates, total] = await Promise.all([
    prisma.template.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip,
      take: limit,
      select: {
        id: true,
        name: true,
        description: true,
        category: true,
        tags: true,
        visibility: true,
        useCount: true,
        rating: true,
        createdAt: true,
        updatedAt: true,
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

// Delete user account
router.delete('/account', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const { password } = req.body;
  
  if (!password) {
    throw new ValidationError('Password is required to delete account');
  }
  
  const prisma = getDatabaseClient();
  
  // Verify password
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { password: true },
  });
  
  if (!user || !user.password) {
    throw new NotFoundError('User not found');
  }
  
  const isValidPassword = await bcrypt.compare(password, user.password);
  if (!isValidPassword) {
    throw new ValidationError('Incorrect password');
  }
  
  // TODO: In production, you might want to:
  // 1. Transfer owned teams to other members
  // 2. Cancel subscriptions
  // 3. Delete or anonymize user data based on privacy policy
  // 4. Send confirmation email
  
  // For now, just mark as inactive
  await prisma.user.update({
    where: { id: userId },
    data: {
      isActive: false,
      email: `deleted_${Date.now()}@deleted.local`,
      username: null,
      firstName: null,
      lastName: null,
      avatar: null,
      bio: null,
    },
  });
  
  res.json({
    success: true,
    message: 'Account deleted successfully',
  });
}));

export default router;
