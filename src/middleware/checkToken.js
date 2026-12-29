const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { getSessionTokenFromRequest } = require('../utils/sessionCookie');

function verifyTokenHash(token, storedHash) {
    if (typeof storedHash !== 'string') return false;
    const computed = Buffer.from(crypto.createHash('sha256').update(token).digest('hex'), 'utf8');
    const stored = Buffer.from(storedHash, 'utf8');
    if (computed.length !== stored.length) return false;
    return crypto.timingSafeEqual(computed, stored);
}

const validateToken = (pool, type) => {
    return async (req, res, next) => {
        const sessionToken = getSessionTokenFromRequest(req);
        if (!sessionToken) {
            return type === 'auth'
                ? res.error(401, 'Session token is required')
                : next();
        }

        let decoded;
        try {
            decoded = jwt.verify(sessionToken, process.env.JWT_SECRET_KEY);
        } catch {
            return type === 'auth'
                ? res.error(401, 'Invalid session token')
                : next();
        }

        const userId = Number(decoded.userId);
        const sessionId = Number(decoded.sessionId);
        if (!Number.isInteger(userId) || !Number.isInteger(sessionId)) {
            return type === 'auth'
                ? res.error(401, 'Invalid session token')
                : next();
        }

        let conn;
        try {
            conn = await pool.getConnection();
            const [session] = await conn.query(
                'SELECT session_token FROM sessions WHERE user_id = ? AND id = ? AND expires_at > NOW()',
                [userId, sessionId]
            );

            if (!session || !verifyTokenHash(sessionToken, session.session_token)) {
                return type === 'auth'
                    ? res.error(401, 'Expired session')
                    : next();
            }

            req.userId = userId;
            req.sessionId = sessionId;
            req.userAgent = req.headers['user-agent'] || '';
            req.ipAddress = req.ip || req.socket.remoteAddress || '';

            next();
        } catch (err) {
            return next(err);
        } finally {
            if (conn) conn.release();
        }
    };
};

module.exports = validateToken;