import { Server as SocketServer } from 'socket.io';
import jwt from 'jsonwebtoken';
import { getDatabaseClient } from '@/database/connection';
import { getJwtConfig } from '@/config/env';
import { logAuth, logError, logInfo } from '@/utils/logger';
import RedisService from '@/config/redis';

interface AuthenticatedSocket extends Socket {
  userId?: string;
  user?: {
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
  };
}

interface Socket {
  id: string;
  handshake: any;
  emit: (event: string, data: any) => void;
  join: (room: string) => void;
  leave: (room: string) => void;
  disconnect: (close?: boolean) => void;
  on: (event: string, handler: Function) => void;
}

// Store active connections
const activeConnections = new Map<string, AuthenticatedSocket>();
const userSockets = new Map<string, Set<string>>(); // userId -> Set of socketIds

// Authentication middleware for Socket.IO
const authenticateSocket = async (socket: AuthenticatedSocket, next: Function) => {
  try {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    
    if (!token) {
      return next(new Error('Authentication token required'));
    }

    const { secret } = getJwtConfig();
    const decoded = jwt.verify(token, secret) as any;

    // Check if token is blacklisted
    const redis = new RedisService();
    const isBlacklisted = await redis.exists(`blacklist:${token}`);
    if (isBlacklisted) {
      return next(new Error('Token has been invalidated'));
    }

    // Get user from database
    const prisma = getDatabaseClient();
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        isActive: true,
      },
    });

    if (!user || !user.isActive) {
      return next(new Error('User not found or inactive'));
    }

    // Attach user to socket
    socket.userId = user.id;
    socket.user = user;

    logAuth('socket_connect', user.id, socket.handshake.address);
    next();
  } catch (error) {
    logAuth('socket_auth_failed', undefined, socket.handshake.address, false, error as Error);
    next(new Error('Invalid authentication token'));
  }
};

// Document collaboration handlers
const setupDocumentCollaboration = (io: SocketServer) => {
  io.on('connection', (socket: AuthenticatedSocket) => {
    if (!socket.userId) return;

    // Join document room
    socket.on('join_document', async (data: { documentId: string }) => {
      try {
        const { documentId } = data;
        
        // Verify user has access to document
        const prisma = getDatabaseClient();
        const document = await prisma.document.findUnique({
          where: { id: documentId },
          include: {
            author: true,
            collaborators: {
              where: { userId: socket.userId },
            },
            team: {
              include: {
                members: {
                  where: { userId: socket.userId },
                },
              },
            },
          },
        });

        if (!document) {
          socket.emit('error', { message: 'Document not found' });
          return;
        }

        // Check access permissions
        const hasAccess = 
          document.authorId === socket.userId ||
          document.collaborators.length > 0 ||
          (document.team && document.team.members.length > 0) ||
          document.visibility === 'PUBLIC';

        if (!hasAccess) {
          socket.emit('error', { message: 'Access denied to this document' });
          return;
        }

        // Join document room
        const roomName = `document:${documentId}`;
        socket.join(roomName);

        // Notify others about user joining
        socket.to(roomName).emit('user_joined', {
          user: {
            id: socket.user!.id,
            firstName: socket.user!.firstName,
            lastName: socket.user!.lastName,
          },
          timestamp: new Date().toISOString(),
        });

        // Send current collaborators to the new user
        const socketsInRoom = await io.in(roomName).fetchSockets();
        const collaborators = socketsInRoom
          .filter(s => s.id !== socket.id)
          .map(s => ({
            socketId: s.id,
            user: (s as AuthenticatedSocket).user,
          }));

        socket.emit('collaborators_list', { collaborators });

        logInfo(`User ${socket.userId} joined document ${documentId}`);
      } catch (error) {
        logError('Failed to join document', error);
        socket.emit('error', { message: 'Failed to join document' });
      }
    });

    // Leave document room
    socket.on('leave_document', (data: { documentId: string }) => {
      const { documentId } = data;
      const roomName = `document:${documentId}`;
      
      socket.leave(roomName);
      
      // Notify others about user leaving
      socket.to(roomName).emit('user_left', {
        user: {
          id: socket.user!.id,
          firstName: socket.user!.firstName,
          lastName: socket.user!.lastName,
        },
        timestamp: new Date().toISOString(),
      });

      logInfo(`User ${socket.userId} left document ${documentId}`);
    });

    // Handle document changes
    socket.on('document_change', (data: {
      documentId: string;
      delta: any;
      selection?: any;
      timestamp: string;
    }) => {
      const { documentId, delta, selection, timestamp } = data;
      const roomName = `document:${documentId}`;
      
      // Broadcast change to other users in the room
      socket.to(roomName).emit('document_change', {
        delta,
        selection,
        timestamp,
        user: {
          id: socket.user!.id,
          firstName: socket.user!.firstName,
          lastName: socket.user!.lastName,
        },
      });
    });

    // Handle cursor position updates
    socket.on('cursor_position', (data: {
      documentId: string;
      position: any;
      selection?: any;
    }) => {
      const { documentId, position, selection } = data;
      const roomName = `document:${documentId}`;
      
      // Broadcast cursor position to other users
      socket.to(roomName).emit('cursor_position', {
        position,
        selection,
        user: {
          id: socket.user!.id,
          firstName: socket.user!.firstName,
          lastName: socket.user!.lastName,
        },
        socketId: socket.id,
      });
    });

    // Handle commenting
    socket.on('add_comment', async (data: {
      documentId: string;
      content: string;
      position?: any;
      parentId?: string;
    }) => {
      try {
        const { documentId, content, position, parentId } = data;
        
        // Create comment in database
        const prisma = getDatabaseClient();
        const comment = await prisma.comment.create({
          data: {
            content,
            position,
            parentId,
            documentId,
            authorId: socket.userId!,
          },
          include: {
            author: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                avatar: true,
              },
            },
          },
        });

        const roomName = `document:${documentId}`;
        
        // Broadcast comment to all users in the room
        io.to(roomName).emit('comment_added', { comment });
        
      } catch (error) {
        logError('Failed to add comment', error);
        socket.emit('error', { message: 'Failed to add comment' });
      }
    });

    // Handle comment resolution
    socket.on('resolve_comment', async (data: {
      commentId: string;
      resolved: boolean;
    }) => {
      try {
        const { commentId, resolved } = data;
        
        // Update comment in database
        const prisma = getDatabaseClient();
        const comment = await prisma.comment.update({
          where: { id: commentId },
          data: { resolved },
          include: {
            document: {
              select: { id: true },
            },
          },
        });

        const roomName = `document:${comment.document.id}`;
        
        // Broadcast comment resolution to all users in the room
        io.to(roomName).emit('comment_resolved', {
          commentId,
          resolved,
          resolvedBy: socket.user,
        });
        
      } catch (error) {
        logError('Failed to resolve comment', error);
        socket.emit('error', { message: 'Failed to resolve comment' });
      }
    });
  });
};

// Real-time notifications
const setupNotifications = (io: SocketServer) => {
  io.on('connection', (socket: AuthenticatedSocket) => {
    if (!socket.userId) return;

    // Join user's notification room
    socket.join(`user:${socket.userId}`);
  });
};

// Team collaboration
const setupTeamCollaboration = (io: SocketServer) => {
  io.on('connection', (socket: AuthenticatedSocket) => {
    if (!socket.userId) return;

    // Join team rooms
    socket.on('join_team', async (data: { teamId: string }) => {
      try {
        const { teamId } = data;
        
        // Verify user is a team member
        const prisma = getDatabaseClient();
        const teamMember = await prisma.teamMember.findUnique({
          where: {
            userId_teamId: {
              userId: socket.userId!,
              teamId,
            },
          },
          include: {
            team: true,
          },
        });

        if (!teamMember) {
          socket.emit('error', { message: 'Access denied to this team' });
          return;
        }

        // Join team room
        const roomName = `team:${teamId}`;
        socket.join(roomName);

        // Notify team members
        socket.to(roomName).emit('team_member_online', {
          user: socket.user,
          timestamp: new Date().toISOString(),
        });

        logInfo(`User ${socket.userId} joined team ${teamId}`);
      } catch (error) {
        logError('Failed to join team', error);
        socket.emit('error', { message: 'Failed to join team' });
      }
    });

    // Leave team room
    socket.on('leave_team', (data: { teamId: string }) => {
      const { teamId } = data;
      const roomName = `team:${teamId}`;
      
      socket.leave(roomName);
      
      // Notify team members
      socket.to(roomName).emit('team_member_offline', {
        user: socket.user,
        timestamp: new Date().toISOString(),
      });

      logInfo(`User ${socket.userId} left team ${teamId}`);
    });
  });
};

// Broadcast system notifications
export const broadcastNotification = (io: SocketServer, userId: string, notification: any) => {
  io.to(`user:${userId}`).emit('notification', notification);
};

// Broadcast to team
export const broadcastToTeam = (io: SocketServer, teamId: string, event: string, data: any) => {
  io.to(`team:${teamId}`).emit(event, data);
};

// Get online users for a document
export const getDocumentCollaborators = async (io: SocketServer, documentId: string) => {
  const roomName = `document:${documentId}`;
  const sockets = await io.in(roomName).fetchSockets();
  
  return sockets.map(socket => ({
    socketId: socket.id,
    user: (socket as AuthenticatedSocket).user,
  }));
};

// Main setup function
export const setupSocketHandlers = (io: SocketServer) => {
  // Add authentication middleware
  io.use(authenticateSocket);

  // Handle connections
  io.on('connection', (socket: AuthenticatedSocket) => {
    if (!socket.userId) {
      socket.disconnect();
      return;
    }

    // Store connection
    activeConnections.set(socket.id, socket);
    
    if (!userSockets.has(socket.userId)) {
      userSockets.set(socket.userId, new Set());
    }
    userSockets.get(socket.userId)!.add(socket.id);

    logInfo(`Socket connected: ${socket.id} (User: ${socket.userId})`);

    // Handle disconnection
    socket.on('disconnect', (reason) => {
      activeConnections.delete(socket.id);
      
      if (socket.userId && userSockets.has(socket.userId)) {
        userSockets.get(socket.userId)!.delete(socket.id);
        
        if (userSockets.get(socket.userId)!.size === 0) {
          userSockets.delete(socket.userId);
        }
      }

      logAuth('socket_disconnect', socket.userId, socket.handshake.address);
      logInfo(`Socket disconnected: ${socket.id} (Reason: ${reason})`);
    });

    // Send initial connection confirmation
    socket.emit('connected', {
      message: 'Connected successfully',
      user: socket.user,
      timestamp: new Date().toISOString(),
    });
  });

  // Setup feature handlers
  setupDocumentCollaboration(io);
  setupNotifications(io);
  setupTeamCollaboration(io);

  logInfo('Socket.IO handlers initialized');
};

export default setupSocketHandlers;
