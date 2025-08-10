import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { getDatabaseClient } from '@/database/connection';
import { getJwtConfig } from '@/config/env';
import { AuthenticationError, AuthorizationError } from './errorHandler';
import { logAuth } from '@/utils/logger';
import RedisService from '@/config/redis';

// Extend Request interface to include user
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        username?: string;
        planType: string;
        teamId?: string;
        teamRole?: string;
      };
    }
  }
}

interface JWTPayload {
  userId: string;
  email: string;
  username?: string;
  planType: string;
  iat: number;
  exp: number;
}

export const authMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Get token from header
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AuthenticationError('No token provided');
    }

    const token = authHeader.substring(7);
    const { secret } = getJwtConfig();

    // Verify token
    const decoded = jwt.verify(token, secret) as JWTPayload;
    
    // Check if token is blacklisted (logout)
    const redis = new RedisService();
    const isBlacklisted = await redis.exists(`blacklist:${token}`);
    if (isBlacklisted) {
      throw new AuthenticationError('Token has been invalidated');
    }

    // Get user from database
    const prisma = getDatabaseClient();
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        email: true,
        username: true,
        planType: true,
        isActive: true,
        emailVerified: true,
      },
    });

    if (!user) {
      throw new AuthenticationError('User not found');
    }

    if (!user.isActive) {
      throw new AuthenticationError('User account is disabled');
    }

    if (!user.emailVerified) {
      throw new AuthenticationError('Email not verified');
    }

    // Add user to request object
    req.user = {
      id: user.id,
      email: user.email,
      username: user.username || undefined,
      planType: user.planType,
    };

    // Log successful authentication
    logAuth('token_verified', user.id, req.ip);

    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      logAuth('token_invalid', undefined, req.ip, false, error);
      next(new AuthenticationError('Invalid token'));
    } else if (error instanceof jwt.TokenExpiredError) {
      logAuth('token_expired', undefined, req.ip, false, error);
      next(new AuthenticationError('Token expired'));
    } else {
      next(error);
    }
  }
};

// Optional auth middleware (doesn't throw if no token)
export const optionalAuthMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      await authMiddleware(req, res, next);
    } else {
      next();
    }
  } catch (error) {
    // Continue without authentication
    next();
  }
};

// Role-based authorization middleware
export const requireRole = (...roles: string[]) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw new AuthenticationError('Authentication required');
      }

      const { planType } = req.user;
      
      if (!roles.includes(planType)) {
        throw new AuthorizationError(`Requires one of the following roles: ${roles.join(', ')}`);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
};

// Team authorization middleware
export const requireTeamAccess = (requiredRole?: string) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw new AuthenticationError('Authentication required');
      }

      const teamId = req.params.teamId || req.body.teamId;
      if (!teamId) {
        throw new AuthorizationError('Team ID required');
      }

      const prisma = getDatabaseClient();
      const teamMember = await prisma.teamMember.findUnique({
        where: {
          userId_teamId: {
            userId: req.user.id,
            teamId: teamId,
          },
        },
        include: {
          team: true,
        },
      });

      if (!teamMember) {
        throw new AuthorizationError('Access denied to this team');
      }

      // Check role if specified
      if (requiredRole) {
        const roleHierarchy = {
          VIEWER: 0,
          MEMBER: 1,
          EDITOR: 2,
          ADMIN: 3,
          OWNER: 4,
        };

        const userRoleLevel = roleHierarchy[teamMember.role as keyof typeof roleHierarchy];
        const requiredRoleLevel = roleHierarchy[requiredRole as keyof typeof roleHierarchy];

        if (userRoleLevel < requiredRoleLevel) {
          throw new AuthorizationError(`Requires ${requiredRole} role or higher`);
        }
      }

      // Add team info to request
      req.user.teamId = teamId;
      req.user.teamRole = teamMember.role;

      next();
    } catch (error) {
      next(error);
    }
  };
};

// Document access middleware
export const requireDocumentAccess = (permission: 'VIEW' | 'COMMENT' | 'EDIT' | 'ADMIN' = 'VIEW') => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw new AuthenticationError('Authentication required');
      }

      const documentId = req.params.documentId || req.params.id;
      if (!documentId) {
        throw new AuthorizationError('Document ID required');
      }

      const prisma = getDatabaseClient();
      const document = await prisma.document.findUnique({
        where: { id: documentId },
        include: {
          author: true,
          team: {
            include: {
              members: {
                where: { userId: req.user.id },
              },
            },
          },
          collaborators: {
            where: { userId: req.user.id },
          },
        },
      });

      if (!document) {
        throw new AuthorizationError('Document not found');
      }

      // Check if user is the author
      if (document.authorId === req.user.id) {
        next();
        return;
      }

      // Check team access
      if (document.team && document.team.members.length > 0) {
        next();
        return;
      }

      // Check collaborator access
      if (document.collaborators.length > 0) {
        const collaborator = document.collaborators[0];
        const permissionHierarchy = {
          VIEW: 0,
          COMMENT: 1,
          EDIT: 2,
          ADMIN: 3,
        };

        const userPermissionLevel = permissionHierarchy[collaborator.permission as keyof typeof permissionHierarchy];
        const requiredPermissionLevel = permissionHierarchy[permission];

        if (userPermissionLevel >= requiredPermissionLevel) {
          next();
          return;
        }
      }

      // Check if document is public and user only needs view access
      if (document.visibility === 'PUBLIC' && permission === 'VIEW') {
        next();
        return;
      }

      throw new AuthorizationError('Access denied to this document');
    } catch (error) {
      next(error);
    }
  };
};

// Rate limiting middleware
export const rateLimitMiddleware = (maxRequests: number, windowMs: number) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id || req.ip;
      const key = `rate_limit:${userId}:${req.route?.path || req.path}`;
      
      const redis = new RedisService();
      const requests = await redis.incrementAndExpire(key, Math.floor(windowMs / 1000));
      
      if (requests > maxRequests) {
        throw new AuthorizationError(`Rate limit exceeded. Maximum ${maxRequests} requests per ${windowMs}ms`);
      }

      // Add rate limit headers
      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, maxRequests - requests));
      res.setHeader('X-RateLimit-Reset', new Date(Date.now() + windowMs).toISOString());

      next();
    } catch (error) {
      next(error);
    }
  };
};

// Usage quota middleware
export const usageQuotaMiddleware = (quotaType: 'tokens' | 'requests') => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw new AuthenticationError('Authentication required');
      }

      const prisma = getDatabaseClient();
      const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: {
          tokensUsed: true,
          tokensLimit: true,
          requestsUsed: true,
          requestsLimit: true,
        },
      });

      if (!user) {
        throw new AuthenticationError('User not found');
      }

      const used = quotaType === 'tokens' ? user.tokensUsed : user.requestsUsed;
      const limit = quotaType === 'tokens' ? user.tokensLimit : user.requestsLimit;

      if (used >= limit) {
        throw new AuthorizationError(`${quotaType} quota exceeded. Used: ${used}/${limit}`);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
};

export default authMiddleware;
