import { Router } from 'express';
import { z } from 'zod';
import { getDatabaseClient } from '@/database/connection';
import { asyncHandler, ValidationError, NotFoundError } from '@/middleware/errorHandler';
import { authMiddleware, usageQuotaMiddleware } from '@/middleware/auth';
import { AIService } from '@/services/ai';
import { recordAIGeneration } from '@/utils/metrics';
import { logAI } from '@/utils/logger';

const router = Router();

// Validation schemas
const generateTextSchema = z.object({
  prompt: z.string().min(1, 'Prompt is required'),
  templateId: z.string().optional(),
  variables: z.record(z.any()).optional(),
  model: z.string().default('gpt-4'),
  provider: z.string().default('openai'),
  parameters: z.object({
    temperature: z.number().min(0).max(2).default(0.7),
    maxTokens: z.number().min(1).max(4000).default(1000),
    topP: z.number().min(0).max(1).default(1),
    frequencyPenalty: z.number().min(-2).max(2).default(0),
    presencePenalty: z.number().min(-2).max(2).default(0),
    stopSequences: z.array(z.string()).optional(),
  }).optional(),
});

const batchGenerateSchema = z.object({
  requests: z.array(generateTextSchema).min(1).max(10),
});

// Generate text
router.post('/text', authMiddleware, usageQuotaMiddleware('requests'), asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const validatedData = generateTextSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  let processedPrompt = validatedData.prompt;
  let templateData = null;
  
  // If template is specified, get template and process variables
  if (validatedData.templateId) {
    const template = await prisma.template.findUnique({
      where: { id: validatedData.templateId },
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
    
    // Check template access
    const hasAccess = 
      template.authorId === userId ||
      template.visibility === 'PUBLIC' ||
      template.visibility === 'MARKETPLACE' ||
      (template.team && template.team.members.length > 0);
    
    if (!hasAccess) {
      throw new ValidationError('Access denied to this template');
    }
    
    templateData = template;
    processedPrompt = template.prompt;
    
    // Replace variables in prompt
    if (validatedData.variables && template.variables) {
      for (const [key, value] of Object.entries(validatedData.variables)) {
        const variableConfig = template.variables[key];
        if (variableConfig) {
          const placeholder = new RegExp(`\\{${key}\\}`, 'g');
          processedPrompt = processedPrompt.replace(placeholder, String(value));
        }
      }
    }
    
    // Check for missing required variables
    const requiredVariables = Object.entries(template.variables || {})
      .filter(([_, config]: [string, any]) => config.required)
      .map(([key]) => key);
    
    const missingVariables = requiredVariables.filter(key => 
      !validatedData.variables || !(key in validatedData.variables)
    );
    
    if (missingVariables.length > 0) {
      throw new ValidationError(`Missing required variables: ${missingVariables.join(', ')}`);
    }
  }
  
  // Create generation record
  const generation = await prisma.generation.create({
    data: {
      prompt: processedPrompt,
      content: '',
      model: validatedData.model,
      provider: validatedData.provider,
      parameters: validatedData.parameters || {},
      status: 'PENDING',
      userId,
      templateId: validatedData.templateId,
    },
  });
  
  try {
    const startTime = Date.now();
    
    // Initialize AI service
    const aiService = new AIService();
    
    // Generate content
    const result = await aiService.generateText({
      prompt: processedPrompt,
      model: validatedData.model,
      provider: validatedData.provider,
      parameters: validatedData.parameters,
    });
    
    const duration = Date.now() - startTime;
    
    // Update generation record
    const updatedGeneration = await prisma.generation.update({
      where: { id: generation.id },
      data: {
        content: result.content,
        status: 'COMPLETED',
        inputTokens: result.usage?.inputTokens || 0,
        outputTokens: result.usage?.outputTokens || 0,
        totalTokens: result.usage?.totalTokens || 0,
        cost: result.usage?.cost || 0,
        duration,
        completedAt: new Date(),
      },
    });
    
    // Update user usage
    await prisma.user.update({
      where: { id: userId },
      data: {
        tokensUsed: {
          increment: result.usage?.totalTokens || 0,
        },
        requestsUsed: {
          increment: 1,
        },
      },
    });
    
    // Create usage record
    await prisma.usageRecord.create({
      data: {
        userId,
        type: 'TOKENS',
        amount: result.usage?.totalTokens || 0,
        cost: result.usage?.cost || 0,
        metadata: {
          generationId: generation.id,
          model: validatedData.model,
          provider: validatedData.provider,
        },
      },
    });
    
    // Update template use count
    if (templateData) {
      await prisma.template.update({
        where: { id: templateData.id },
        data: {
          useCount: {
            increment: 1,
          },
        },
      });
    }
    
    // Record metrics
    recordAIGeneration(
      validatedData.provider,
      validatedData.model,
      'success',
      duration,
      result.usage?.inputTokens,
      result.usage?.outputTokens
    );
    
    logAI(
      validatedData.provider,
      validatedData.model,
      result.usage?.totalTokens,
      result.usage?.cost
    );
    
    res.json({
      success: true,
      message: 'Text generated successfully',
      data: {
        generation: {
          id: updatedGeneration.id,
          content: updatedGeneration.content,
          model: updatedGeneration.model,
          provider: updatedGeneration.provider,
          usage: {
            inputTokens: updatedGeneration.inputTokens,
            outputTokens: updatedGeneration.outputTokens,
            totalTokens: updatedGeneration.totalTokens,
            cost: updatedGeneration.cost,
          },
          duration: updatedGeneration.duration,
          createdAt: updatedGeneration.createdAt,
          completedAt: updatedGeneration.completedAt,
        },
      },
    });
    
  } catch (error) {
    const duration = Date.now() - Date.now();
    
    // Update generation record with error
    await prisma.generation.update({
      where: { id: generation.id },
      data: {
        status: 'FAILED',
        error: error instanceof Error ? error.message : 'Unknown error',
        duration,
      },
    });
    
    // Record metrics
    recordAIGeneration(
      validatedData.provider,
      validatedData.model,
      'error',
      duration
    );
    
    logAI(
      validatedData.provider,
      validatedData.model,
      0,
      0,
      error as Error
    );
    
    throw error;
  }
}));

// Batch generate
router.post('/batch', authMiddleware, usageQuotaMiddleware('requests'), asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const validatedData = batchGenerateSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  
  // Check user quota for batch requests
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      requestsUsed: true,
      requestsLimit: true,
    },
  });
  
  if (!user) {
    throw new ValidationError('User not found');
  }
  
  if (user.requestsUsed + validatedData.requests.length > user.requestsLimit) {
    throw new ValidationError('Batch request would exceed quota limit');
  }
  
  const results = [];
  
  // Process each request
  for (const request of validatedData.requests) {
    try {
      // Create generation record
      const generation = await prisma.generation.create({
        data: {
          prompt: request.prompt,
          content: '',
          model: request.model,
          provider: request.provider,
          parameters: request.parameters || {},
          status: 'PENDING',
          userId,
          templateId: request.templateId,
        },
      });
      
      const startTime = Date.now();
      
      // Initialize AI service
      const aiService = new AIService();
      
      // Generate content
      const result = await aiService.generateText({
        prompt: request.prompt,
        model: request.model,
        provider: request.provider,
        parameters: request.parameters,
      });
      
      const duration = Date.now() - startTime;
      
      // Update generation record
      const updatedGeneration = await prisma.generation.update({
        where: { id: generation.id },
        data: {
          content: result.content,
          status: 'COMPLETED',
          inputTokens: result.usage?.inputTokens || 0,
          outputTokens: result.usage?.outputTokens || 0,
          totalTokens: result.usage?.totalTokens || 0,
          cost: result.usage?.cost || 0,
          duration,
          completedAt: new Date(),
        },
      });
      
      results.push({
        success: true,
        generation: {
          id: updatedGeneration.id,
          content: updatedGeneration.content,
          usage: {
            inputTokens: updatedGeneration.inputTokens,
            outputTokens: updatedGeneration.outputTokens,
            totalTokens: updatedGeneration.totalTokens,
            cost: updatedGeneration.cost,
          },
          duration: updatedGeneration.duration,
        },
      });
      
    } catch (error) {
      results.push({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
  
  // Update user usage
  const totalTokens = results
    .filter(r => r.success)
    .reduce((sum, r) => sum + (r.generation?.usage?.totalTokens || 0), 0);
  
  await prisma.user.update({
    where: { id: userId },
    data: {
      tokensUsed: {
        increment: totalTokens,
      },
      requestsUsed: {
        increment: validatedData.requests.length,
      },
    },
  });
  
  res.json({
    success: true,
    message: 'Batch generation completed',
    data: {
      results,
      summary: {
        total: validatedData.requests.length,
        successful: results.filter(r => r.success).length,
        failed: results.filter(r => !r.success).length,
        totalTokens,
      },
    },
  });
}));

// Get user generations
router.get('/history', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
  const status = req.query.status as string;
  const model = req.query.model as string;
  const provider = req.query.provider as string;
  
  const skip = (page - 1) * limit;
  
  const where: any = { userId };
  
  if (status) {
    where.status = status;
  }
  
  if (model) {
    where.model = model;
  }
  
  if (provider) {
    where.provider = provider;
  }
  
  const prisma = getDatabaseClient();
  
  const [generations, total] = await Promise.all([
    prisma.generation.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      select: {
        id: true,
        prompt: true,
        content: true,
        model: true,
        provider: true,
        status: true,
        inputTokens: true,
        outputTokens: true,
        totalTokens: true,
        cost: true,
        duration: true,
        error: true,
        createdAt: true,
        completedAt: true,
        template: {
          select: {
            id: true,
            name: true,
            category: true,
          },
        },
      },
    }),
    prisma.generation.count({ where }),
  ]);
  
  res.json({
    success: true,
    data: {
      generations,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    },
  });
}));

// Get single generation
router.get('/:id', authMiddleware, asyncHandler(async (req, res) => {
  const generationId = req.params.id;
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  
  const generation = await prisma.generation.findUnique({
    where: { id: generationId },
    include: {
      template: {
        select: {
          id: true,
          name: true,
          category: true,
          description: true,
        },
      },
    },
  });
  
  if (!generation) {
    throw new NotFoundError('Generation not found');
  }
  
  if (generation.userId !== userId) {
    throw new ValidationError('Access denied to this generation');
  }
  
  res.json({
    success: true,
    data: { generation },
  });
}));

// Delete generation
router.delete('/:id', authMiddleware, asyncHandler(async (req, res) => {
  const generationId = req.params.id;
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  
  const generation = await prisma.generation.findUnique({
    where: { id: generationId },
  });
  
  if (!generation) {
    throw new NotFoundError('Generation not found');
  }
  
  if (generation.userId !== userId) {
    throw new ValidationError('Access denied to this generation');
  }
  
  await prisma.generation.delete({
    where: { id: generationId },
  });
  
  res.json({
    success: true,
    message: 'Generation deleted successfully',
  });
}));

export default router;
