import { Router } from 'express';
import { z } from 'zod';
import slugify from 'slugify';
import { getDatabaseClient } from '@/database/connection';
import { asyncHandler, ValidationError, NotFoundError, AuthorizationError } from '@/middleware/errorHandler';
import { authMiddleware, requireDocumentAccess } from '@/middleware/auth';
import { recordDocumentCreation } from '@/utils/metrics';

const router = Router();

// Validation schemas
const createDocumentSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200, 'Title must be less than 200 characters'),
  content: z.any().optional(), // Rich text content (JSON)
  excerpt: z.string().max(500, 'Excerpt must be less than 500 characters').optional(),
  visibility: z.enum(['PRIVATE', 'TEAM', 'PUBLIC']).default('PRIVATE'),
  teamId: z.string().optional(),
  templateId: z.string().optional(),
  folderId: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const updateDocumentSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200, 'Title must be less than 200 characters').optional(),
  content: z.any().optional(),
  excerpt: z.string().max(500, 'Excerpt must be less than 500 characters').optional(),
  visibility: z.enum(['PRIVATE', 'TEAM', 'PUBLIC']).optional(),
  isArchived: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
});

const addCollaboratorSchema = z.object({
  userId: z.string().min(1, 'User ID is required'),
  permission: z.enum(['VIEW', 'COMMENT', 'EDIT', 'ADMIN']).default('VIEW'),
});

const addCommentSchema = z.object({
  content: z.string().min(1, 'Comment content is required'),
  position: z.any().optional(), // JSON object for position in document
  parentId: z.string().optional(),
});

// Helper function to calculate reading time
const calculateReadingTime = (content: any): number => {
  if (!content) return 0;
  
  // Convert content to plain text and count words
  const text = JSON.stringify(content).replace(/<[^>]*>/g, ' ');
  const wordCount = text.split(/\s+/).filter(word => word.length > 0).length;
  
  // Average reading speed is 200 words per minute
  return Math.ceil(wordCount / 200);
};

// Helper function to count words
const countWords = (content: any): number => {
  if (!content) return 0;
  
  const text = JSON.stringify(content).replace(/<[^>]*>/g, ' ');
  return text.split(/\s+/).filter(word => word.length > 0).length;
};

// Create document
router.post('/', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const validatedData = createDocumentSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  
  // Generate unique slug
  let slug = slugify(validatedData.title, { lower: true, strict: true });
  const existingDocument = await prisma.document.findFirst({
    where: { slug, authorId: userId },
  });
  
  if (existingDocument) {
    slug = `${slug}-${Date.now()}`;
  }
  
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
    
    if (!teamMember) {
      throw new AuthorizationError('Access denied to this team');
    }
  }
  
  // Validate template exists if templateId is provided
  if (validatedData.templateId) {
    const template = await prisma.template.findUnique({
      where: { id: validatedData.templateId },
    });
    
    if (!template) {
      throw new NotFoundError('Template not found');
    }
  }
  
  // Calculate word count and reading time
  const wordCount = countWords(validatedData.content);
  const readTime = calculateReadingTime(validatedData.content);
  
  // Create document
  const document = await prisma.document.create({
    data: {
      ...validatedData,
      slug,
      authorId: userId,
      wordCount,
      readTime,
    },
    include: {
      author: {
        select: {
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
      template: {
        select: {
          name: true,
          category: true,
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
  
  // Record metrics
  recordDocumentCreation(validatedData.templateId);
  
  res.status(201).json({
    success: true,
    message: 'Document created successfully',
    data: { document },
  });
}));

// Get documents (with filters)
router.get('/', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
  const search = req.query.search as string;
  const visibility = req.query.visibility as string;
  const teamId = req.query.teamId as string;
  const isArchived = req.query.archived === 'true';
  const tags = req.query.tags as string;
  
  const skip = (page - 1) * limit;
  
  const where: any = {
    OR: [
      { authorId: userId },
      {
        collaborators: {
          some: { userId },
        },
      },
      {
        team: {
          members: {
            some: { userId },
          },
        },
      },
      { visibility: 'PUBLIC' },
    ],
    isArchived,
  };
  
  if (search) {
    where.AND = [
      where.AND || {},
      {
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { excerpt: { contains: search, mode: 'insensitive' } },
        ],
      },
    ];
  }
  
  if (visibility) {
    where.visibility = visibility;
  }
  
  if (teamId) {
    where.teamId = teamId;
  }
  
  if (tags) {
    const tagArray = tags.split(',');
    where.tags = {
      hasEvery: tagArray,
    };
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
        isArchived: true,
        wordCount: true,
        readTime: true,
        tags: true,
        createdAt: true,
        updatedAt: true,
        publishedAt: true,
        author: {
          select: {
            firstName: true,
            lastName: true,
            avatar: true,
          },
        },
        template: {
          select: {
            name: true,
            category: true,
          },
        },
        team: {
          select: {
            name: true,
            slug: true,
          },
        },
        collaborators: {
          take: 3,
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
        _count: {
          select: {
            collaborators: true,
            comments: true,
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

// Get single document
router.get('/:id', authMiddleware, requireDocumentAccess('VIEW'), asyncHandler(async (req, res) => {
  const documentId = req.params.id;
  
  const prisma = getDatabaseClient();
  const document = await prisma.document.findUnique({
    where: { id: documentId },
    include: {
      author: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
      template: {
        select: {
          id: true,
          name: true,
          category: true,
        },
      },
      team: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
      collaborators: {
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              avatar: true,
            },
          },
        },
      },
      comments: {
        where: { parentId: null },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: {
          author: {
            select: {
              firstName: true,
              lastName: true,
              avatar: true,
            },
          },
          replies: {
            take: 5,
            include: {
              author: {
                select: {
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
        },
      },
      versions: {
        orderBy: { version: 'desc' },
        take: 5,
        select: {
          id: true,
          version: true,
          summary: true,
          createdAt: true,
        },
      },
    },
  });
  
  if (!document) {
    throw new NotFoundError('Document not found');
  }
  
  res.json({
    success: true,
    data: { document },
  });
}));

// Update document
router.put('/:id', authMiddleware, requireDocumentAccess('EDIT'), asyncHandler(async (req, res) => {
  const documentId = req.params.id;
  const validatedData = updateDocumentSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  
  // Create version before updating if content changed
  if (validatedData.content) {
    const currentDocument = await prisma.document.findUnique({
      where: { id: documentId },
      select: { content: true },
    });
    
    if (currentDocument && currentDocument.content) {
      const latestVersion = await prisma.documentVersion.findFirst({
        where: { documentId },
        orderBy: { version: 'desc' },
      });
      
      const nextVersion = (latestVersion?.version || 0) + 1;
      
      await prisma.documentVersion.create({
        data: {
          documentId,
          content: currentDocument.content,
          version: nextVersion,
          summary: 'Auto-saved version',
        },
      });
    }
  }
  
  // Calculate word count and reading time if content changed
  let wordCount, readTime;
  if (validatedData.content) {
    wordCount = countWords(validatedData.content);
    readTime = calculateReadingTime(validatedData.content);
  }
  
  // Update document
  const updatedDocument = await prisma.document.update({
    where: { id: documentId },
    data: {
      ...validatedData,
      ...(wordCount !== undefined && { wordCount }),
      ...(readTime !== undefined && { readTime }),
    },
    include: {
      author: {
        select: {
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
      template: {
        select: {
          name: true,
          category: true,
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
    message: 'Document updated successfully',
    data: { document: updatedDocument },
  });
}));

// Delete document
router.delete('/:id', authMiddleware, requireDocumentAccess('ADMIN'), asyncHandler(async (req, res) => {
  const documentId = req.params.id;
  
  const prisma = getDatabaseClient();
  await prisma.document.delete({
    where: { id: documentId },
  });
  
  res.json({
    success: true,
    message: 'Document deleted successfully',
  });
}));

// Add collaborator
router.post('/:id/collaborators', authMiddleware, requireDocumentAccess('ADMIN'), asyncHandler(async (req, res) => {
  const documentId = req.params.id;
  const validatedData = addCollaboratorSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  
  // Check if user exists
  const user = await prisma.user.findUnique({
    where: { id: validatedData.userId },
    select: { id: true, firstName: true, lastName: true, avatar: true },
  });
  
  if (!user) {
    throw new NotFoundError('User not found');
  }
  
  // Add collaborator
  const collaborator = await prisma.documentCollaborator.create({
    data: {
      documentId,
      userId: validatedData.userId,
      permission: validatedData.permission,
    },
    include: {
      user: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
    },
  });
  
  res.status(201).json({
    success: true,
    message: 'Collaborator added successfully',
    data: { collaborator },
  });
}));

// Remove collaborator
router.delete('/:id/collaborators/:userId', authMiddleware, requireDocumentAccess('ADMIN'), asyncHandler(async (req, res) => {
  const documentId = req.params.id;
  const userId = req.params.userId;
  
  const prisma = getDatabaseClient();
  await prisma.documentCollaborator.delete({
    where: {
      documentId_userId: {
        documentId,
        userId,
      },
    },
  });
  
  res.json({
    success: true,
    message: 'Collaborator removed successfully',
  });
}));

// Add comment
router.post('/:id/comments', authMiddleware, requireDocumentAccess('COMMENT'), asyncHandler(async (req, res) => {
  const documentId = req.params.id;
  const userId = req.user!.id;
  const validatedData = addCommentSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  
  const comment = await prisma.comment.create({
    data: {
      ...validatedData,
      documentId,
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
    },
  });
  
  res.status(201).json({
    success: true,
    message: 'Comment added successfully',
    data: { comment },
  });
}));

// Get document comments
router.get('/:id/comments', authMiddleware, requireDocumentAccess('VIEW'), asyncHandler(async (req, res) => {
  const documentId = req.params.id;
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
  
  const skip = (page - 1) * limit;
  
  const prisma = getDatabaseClient();
  
  const [comments, total] = await Promise.all([
    prisma.comment.findMany({
      where: {
        documentId,
        parentId: null,
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      include: {
        author: {
          select: {
            firstName: true,
            lastName: true,
            avatar: true,
          },
        },
        replies: {
          include: {
            author: {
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
    prisma.comment.count({
      where: {
        documentId,
        parentId: null,
      },
    }),
  ]);
  
  res.json({
    success: true,
    data: {
      comments,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    },
  });
}));

export default router;
