const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const { nodeEnv } = require('../../config/dotenvConfig');
const redisClient = require('./redisClient');

const DISPATCH_CHANNEL = 'app:socket:dispatch';

let io;
let dispatchSubscriber = null;

/** Staff auth lives in httpOnly cookies; the browser sends them on the socket handshake. */
function readHandshakeCookie(socket, name) {
    const header = socket.handshake?.headers?.cookie;
    if (!header) return null;
    for (const part of header.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        if (part.slice(0, idx).trim() !== name) continue;
        const value = part.slice(idx + 1).trim();
        try {
            return decodeURIComponent(value) || null;
        } catch {
            return value || null;
        }
    }
    return null;
}

function handshakeToken(socket) {
    const explicit = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (explicit) return explicit;

    const clientType = String(
        socket.handshake.auth?.clientType || socket.handshake.query?.clientType || ''
    ).toLowerCase();
    if (clientType === 'customer') {
        return readHandshakeCookie(socket, 'accessToken');
    }
    if (clientType === 'admin') {
        return readHandshakeCookie(socket, 'adminAccessToken');
    }
    return readHandshakeCookie(socket, 'adminAccessToken') || readHandshakeCookie(socket, 'accessToken');
}

function publishDispatch(message) {
    try {
        redisClient.publish(DISPATCH_CHANNEL, JSON.stringify(message)).catch(() => {});
    } catch {
        // Worker has no socket server; a failed publish must not break the status write.
    }
}

function emitLocal(room, event, data) {
    if (!io || !room || !event) return;
    io.local.to(room).emit(event, data);
}

function deliver({ room, event, data }) {
    if (!room || !event) return;
    if (!io) {
        publishDispatch({ room, event, data });
        return;
    }
    io.to(room).emit(event, data);
}

function startDispatchSubscriber() {
    if (dispatchSubscriber) return;
    try {
        dispatchSubscriber = redisClient.duplicate();
        dispatchSubscriber.on('error', (err) => {
            console.warn('[Socket.io] Dispatch subscriber error:', err.message);
        });
        dispatchSubscriber.subscribe(DISPATCH_CHANNEL, (err) => {
            if (err) console.warn('[Socket.io] Dispatch subscribe failed:', err.message);
        });
        dispatchSubscriber.on('message', (channel, raw) => {
            if (channel !== DISPATCH_CHANNEL || !io) return;
            try {
                const message = JSON.parse(raw);
                emitLocal(message.room, message.event, message.data);
            } catch (err) {
                console.warn('[Socket.io] Malformed dispatch message:', err.message);
            }
        });
    } catch (err) {
        console.warn('[Socket.io] Dispatch subscriber failed to start:', err.message);
    }
}

async function assertCanWatch(socket, applicationId) {
    const user = socket.user || {};
    if (user.isAdmin) {
        const { assertStaffAppAccess } = require('../../modules/admin/controllers/adminControllerShared');
        await assertStaffAppAccess({ user, method: 'GET' }, applicationId);
        return;
    }
    const db = require('../../config/database');
    const TABLES = require('../../config/tables');
    const row = await db.select(
        TABLES.LOAN_APPLICATIONS,
        'id',
        'id = ? AND user_id = ?',
        [applicationId, user.userId]
    );
    if (!row) {
        const err = new Error('Application not found');
        err.statusCode = 404;
        throw err;
    }
}

/**
 * Initialize Socket.io with the shared Redis client for PM2 / worker fan-out.
 * JWT plus the active server session are required for every connection.
 */
function init(server) {
    const jwt = require('jsonwebtoken');
    const { jwtSecret } = require('../../config/dotenvConfig');
    const sessionService = require('../auth/sessionService');

    io = new Server(server, {
        cors: {
            origin: nodeEnv === 'development' ? true : [
                process.env.FRONTEND_URL,
                'http://localhost:5173',
                'https://immediatesalary.com',
                'https://www.immediatesalary.com',
                'https://loan.immediatesalary.com',
                'https://api.immediatesalary.com',
                // Legacy InstantRupiya hosts kept for cutover
                'https://instantrupiya.com',
                'https://www.instantrupiya.com',
                'https://loan.instantrupiya.com',
                'https://api.instantrupiya.com',
                'https://lendigomicrocare.com',
                'https://www.lendigomicrocare.com',
                'https://loan.lendigomicrocare.com',
                'https://api.lendigomicrocare.com'
            ].filter(Boolean),
            methods: ['GET', 'POST'],
            credentials: true
        },
        pingTimeout: 60000,
        pingInterval: 25000
    });

    try {
        const pubClient = redisClient.duplicate();
        const subClient = redisClient.duplicate();
        pubClient.on('error', (err) => console.error('[Socket.io] Redis Pub Error:', err.message));
        subClient.on('error', (err) => console.error('[Socket.io] Redis Sub Error:', err.message));
        io.adapter(createAdapter(pubClient, subClient));
        console.log('✅ Socket.io Redis Adapter enabled for scalability');
    } catch (err) {
        console.warn('⚠️  Socket.io Redis Adapter failed to initialize. Running in standalone mode.', err.message);
    }

    startDispatchSubscriber();

    io.use(async (socket, next) => {
        const token = handshakeToken(socket);

        if (!token) {
            if (nodeEnv === 'development') {
                socket.user = { id: socket.handshake.query.userId || null, userId: socket.handshake.query.userId || null, isAdmin: false };
                return next();
            }
            return next(new Error('Authentication required'));
        }

        try {
            const decoded = jwt.verify(token, jwtSecret);
            const isAdmin = !!decoded.isAdmin;
            const principalId = isAdmin ? decoded.id : (decoded.userId || decoded.id);

            if (!decoded.sessionId && nodeEnv !== 'development') {
                return next(new Error('Authentication required'));
            }
            if (decoded.sessionId) {
                const active = await sessionService.isSessionActive(principalId, isAdmin, decoded.sessionId);
                if (!active) return next(new Error('Authentication required'));
            }

            if (isAdmin) {
                socket.user = { ...decoded, id: decoded.id, isAdmin: true };
            } else {
                const userId = decoded.userId || decoded.id;
                socket.user = { ...decoded, userId, id: userId, isAdmin: false };
            }
            next();
        } catch (err) {
            return next(new Error('Invalid or expired token'));
        }
    });

    io.on('connection', (socket) => {
        const user = socket.user || {};

        if (user.isAdmin) {
            socket.join(`admin_${user.id}`);
            socket.join('admins');
            const role = user.role_code || user.role;
            if (role) socket.join(`role_${role}`);
            console.log(`[Socket.io] Admin ${user.id} (${role || 'unknown'}) connected`);
        } else if (user.userId) {
            socket.join(`user_${user.userId}`);
            console.log(`[Socket.io] User ${user.userId} connected`);
        }

        socket.on('watch_application', async (applicationId, ack) => {
            const id = Number(applicationId);
            try {
                if (!Number.isFinite(id) || id <= 0) throw new Error('Application not found');
                await assertCanWatch(socket, id);
                socket.join(`app_${id}`);
                if (typeof ack === 'function') ack({ ok: true });
            } catch {
                if (typeof ack === 'function') ack({ ok: false });
            }
        });

        socket.on('unwatch_application', (applicationId) => {
            const id = Number(applicationId);
            if (Number.isFinite(id) && id > 0) socket.leave(`app_${id}`);
        });

        socket.on('disconnect', () => {
            console.log(`[Socket.io] Socket disconnected: ${socket.id}`);
        });

        socket.on('error', (err) => {
            console.error(`[Socket.io] Socket error for ${socket.id}:`, err);
        });
    });

    return io;
}

function getIO() {
    if (!io) {
        throw new Error('Socket.io not initialized!');
    }
    return io;
}

function sendToAdmin(adminId, event, data) {
    if (!adminId) return;
    deliver({ room: `admin_${adminId}`, event, data });
}

function sendToRole(roleCode, event, data) {
    if (!roleCode) return;
    deliver({ room: `role_${roleCode}`, event, data });
}

function sendToUser(userId, event, data) {
    if (!userId) return;
    deliver({ room: `user_${userId}`, event, data });
}

function sendToAdmins(event, data) {
    deliver({ room: 'admins', event, data });
}

function sendToApplication(applicationId, event, data) {
    if (!applicationId) return;
    deliver({ room: `app_${applicationId}`, event, data });
}

/** Staff-wide events. Customer sockets are not in the admins room. */
function broadcast(event, data) {
    sendToAdmins(event, data);
}

module.exports = {
    init,
    getIO,
    sendToAdmin,
    sendToRole,
    sendToUser,
    sendToAdmins,
    sendToApplication,
    broadcast
};
