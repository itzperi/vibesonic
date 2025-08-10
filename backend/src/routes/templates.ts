import { Router } from 'express';
import { z } from 'zod';
import { getDatabaseClient } from '@/database/connection';
import { asyncHandler, ValidationError, NotFoundError, AuthorizationError } from '@/middleware/errorHandler';
import { authMiddleware, requireTeamAccess } from '@/middleware/auth';

const router = Router();

// Validation schemas
const createTemplateSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100, 'Name must be less than 100 characters'),
  description: z.string().max(500, 'Description must be less than 500 characters').optional(),
  prompt: z.string().min(1, 'Prompt is required'),
  variables: z.record(z.object({
    type: z.enum(['text', 'number', 'select', 'boolean']),
    required: z.boolean().default(false),
    description: z.string().optional(),
    options: z.array(z.string()).optional(), // For select type
    default: z.any().optional(),
  })).default({}),
  category: z.enum(['BLOG', 'MARKETING', 'SOCIAL_MEDIA', 'EMAIL', 'PRODUCT', 'CREATIVE', 'BUSINESS', 'ACADEMIC', 'OTHER']),
  tags: z.array(z.string()).default([]),
  visibility: z.enum(['PRIVATE', 'TEAM', 'PUBLIC', 'MARKETPLACE']).default('PRIVATE'),
  teamId: z.string().optional(),
  icon: z.string().optional(),
  thumbnail: z.string().url('Invalid thumbnail URL').optional(),
});

const updateTemplateSchema = createTemplateSchema.partial();

// Get templates (public and user's own)
router.get('/', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
  const search = req.query.search as string;
  const category = req.query.category as string;
  const visibility = req.query.visibility as string;
  const featured = req.query.featured === 'true';
  
  const skip = (page - 1) * limit;
  
  const where: any = {
    OR: [
      { authorId: userId },
      { visibility: 'PUBLIC' },
      { visibility: 'MARKETPLACE' },
      {
        team: {
          members: {
            some: { userId },
          },
        },
      },
    ],
  };
  
  if (search) {
    where.AND = [
      where.AND || {},
      {
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { tags: { has: search } },
        ],
      },
    ];
  }
  
  if (category) {
    where.category = category;
  }
  
  if (visibility) {
    where.visibility = visibility;
  }
  
  if (featured) {
    where.isFeatured = true;
  }
  
  const prisma = getDatabaseClient();
  
  const [templates, total] = await Promise.all([
    prisma.template.findMany({
      where,
      orderBy: [
        { isFeatured: 'desc' },
        { useCount: 'desc' },
        { rating: 'desc' },
        { updatedAt: 'desc' },
      ],
      skip,
      take: limit,
      select: {
        id: true,
        name: true,
        description: true,
        category: true,
        tags: true,
        visibility: true,
        isFeatured: true,
        useCount: true,
        rating: true,
        icon: true,
        thumbnail: true,
        createdAt: true,
        updatedAt: true,
        author: {
          select: {
            firstName: true,
            lastName: true,
            avatar: true,
          },
        },
        team: {
          select: {
            name: true,
            slug: true,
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

// Get featured templates (public endpoint)
router.get('/featured', asyncHandler(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit as string) || 10, 20);
  
  const prisma = getDatabaseClient();
  
  const templates = await prisma.template.findMany({
    where: {
      isFeatured: true,
      visibility: { in: ['PUBLIC', 'MARKETPLACE'] },
    },
    orderBy: [
      { useCount: 'desc' },
      { rating: 'desc' },
    ],
    take: limit,
    select: {
      id: true,
      name: true,
      description: true,
      category: true,
      tags: true,
      useCount: true,
      rating: true,
      icon: true,
      thumbnail: true,
      author: {
        select: {
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
    },
  });
  
  res.json({
    success: true,
    data: { templates },
  });
}));

// Get template categories
router.get('/categories', asyncHandler(async (req, res) => {
  const prisma = getDatabaseClient();
  
  const categories = await prisma.template.groupBy({
    by: ['category'],
    where: {
      visibility: { in: ['PUBLIC', 'MARKETPLACE'] },
    },
    _count: {
      category: true,
    },
    orderBy: {
      _count: {
        category: 'desc',
      },
    },
  });
  
  res.json({
    success: true,
    data: { categories },
  });
}));

// Get single template
router.get('/:id', authMiddleware, asyncHandler(async (req, res) => {
  const templateId = req.params.id;
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  
  const template = await prisma.template.findUnique({
    where: { id: templateId },
    include: {
      author: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
      team: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
    },
  });
  
  if (!template) {
    throw new NotFoundError('Template not found');
  }
  
  // Check access permissions
  const hasAccess = 
    template.authorId === userId ||
    template.visibility === 'PUBLIC' ||
    template.visibility === 'MARKETPLACE' ||
    (template.team && await prisma.teamMember.findUnique({
      where: {
        userId_teamId: {
          userId,
          teamId: template.team.id,
        },
      },
    }));
  
  if (!hasAccess) {
    throw new AuthorizationError('Access denied to this template');
  }
  
  res.json({
    success: true,
    data: { template },
  });
}));

// Create template
router.post('/', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const validatedData = createTemplateSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  
  // Validate team access if teamId is provided
  if (validatedData.teamId) {
    const teamMember = await prisma.teamMember.findUnique({
      where: {
        userId_teamId: {
          userId,
          teamId: validatedData.teamId,
        },
      },
    });
    
    if (!teamMember || !['ADMIN', 'EDITOR', 'OWNER'].includes(teamMember.role)) {
      throw new AuthorizationError('Insufficient permissions to create team templates');
    }
  }
  
  // Create template
  const template = await prisma.template.create({
    data: {
      ...validatedData,
      authorId: userId,
    },
    include: {
      author: {
        select: {
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
      team: {
        select: {
          name: true,
          slug: true,
        },
      },
    },
  });
  
  res.status(201).json({
    success: true,
    message: 'Template created successfully',
    data: { template },
  });
}));

// Update template
router.put('/:id', authMiddleware, asyncHandler(async (req, res) => {
  const templateId = req.params.id;
  const userId = req.user!.id;
  const validatedData = updateTemplateSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  
  // Check if user owns the template
  const template = await prisma.template.findUnique({
    where: { id: templateId },
    include: {
      team: {
        include: {
          members: {
            where: { userId },
          },
        },
      },
    },
  });
  
  if (!template) {
    throw new NotFoundError('Template not found');
  }
  
  // Check permissions
  const isOwner = template.authorId === userId;
  const isTeamAdmin = template.team?.members[0]?.role === 'ADMIN' || template.team?.members[0]?.role === 'OWNER';
  
  if (!isOwner && !isTeamAdmin) {
    throw new AuthorizationError('Access denied to edit this template');
  }
  
  // Update template
  const updatedTemplate = await prisma.template.update({
    where: { id: templateId },
    data: validatedData,
    include: {
      author: {
        select: {
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
      team: {
        select: {
          name: true,
          slug: true,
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

// Delete template
router.delete('/:id', authMiddleware, asyncHandler(async (req, res) => {
  const templateId = req.params.id;
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  
  // Check if user owns the template
  const template = await prisma.template.findUnique({
    where: { id: templateId },
    include: {
      team: {
        include: {
          members: {
            where: { userId },
          },
        },
      },
    },
  });
  
  if (!template) {
    throw new NotFoundError('Template not found');
  }
  
  // Check permissions
  const isOwner = template.authorId === userId;
  const isTeamAdmin = template.team?.members[0]?.role === 'ADMIN' || template.team?.members[0]?.role === 'OWNER';
  
  if (!isOwner && !isTeamAdmin) {
    throw new AuthorizationError('Access denied to delete this template');
  }
  
  // Delete template
  await prisma.template.delete({
    where: { id: templateId },
  });
  
  res.json({
    success: true,
    message: 'Template deleted successfully',
  });
}));

// Use template (increment use count)
router.post('/:id/use', authMiddleware, asyncHandler(async (req, res) => {
  const templateId = req.params.id;
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  
  // Check template access
  const template = await prisma.template.findUnique({
    where: { id: templateId },
    include: {
      team: {
        include: {
          members: {
            where: { userId },
          },
        },
      },
    },
  });
  
  if (!template) {
    throw new NotFoundError('Template not found');
  }
  
  // Check access permissions
  const hasAccess = 
    template.authorId === userId ||
    template.visibility === 'PUBLIC' ||
    template.visibility === 'MARKETPLACE' ||
    (template.team && template.team.members.length > 0);
  
  if (!hasAccess) {
    throw new AuthorizationError('Access denied to this template');
  }
  
  // Increment use count
  await prisma.template.update({
    where: { id: templateId },
    data: {
      useCount: {
        increment: 1,
      },
    },
  });
  
  res.json({
    success: true,
    message: 'Template use recorded',
    data: {
      template: {
        id: template.id,
        name: template.name,
        prompt: template.prompt,
        variables: template.variables,
        category: template.category,
      },
    },
  });
}));

// Rate template
router.post('/:id/rate', authMiddleware, asyncHandler(async (req, res) => {
  const templateId = req.params.id;
  const { rating } = req.body;
  
  if (!rating || rating < 1 || rating > 5) {
    throw new ValidationError('Rating must be between 1 and 5');
  }
  
  const prisma = getDatabaseClient();
  
  // Check template exists and is public
  const template = await prisma.template.findUnique({
    where: { id: templateId },
  });
  
  if (!template) {
    throw new NotFoundError('Template not found');
  }
  
  if (!['PUBLIC', 'MARKETPLACE'].includes(template.visibility)) {
    throw new AuthorizationError('Can only rate public templates');
  }
  
  // TODO: Implement rating system with user ratings table
  // For now, we'll just acknowledge the rating
  
  res.json({
    success: true,
    message: 'Rating submitted successfully',
  });
}));

export default router;
