const crypto = require('crypto');
const jwt = require('jsonwebtoken');
require('dotenv').config({ quiet: true });

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

async function createSessionToken(userId, userAgent, ipAddress, pool, existingConn = null) {
    const secretKey = process.env.JWT_SECRET_KEY;
    if (!secretKey) {
        throw new Error('JWT_SECRET_KEY is not configured');
    }

    const numericUserId = Number(userId);
    const ownConn = !existingConn;
    let conn = existingConn;

    try {
        if (ownConn) {
            conn = await pool.getConnection();
            await conn.beginTransaction();
        }

        const expiresAt = new Date();
        expiresAt.setFullYear(expiresAt.getFullYear() + 1);

        const placeholderHash = crypto.randomBytes(32).toString('hex');
        const insertResult = await conn.query(
            'INSERT INTO sessions (user_id, session_token, expires_at, user_agent, ip_address) VALUES (?, ?, ?, ?, ?)',
            [numericUserId, placeholderHash, expiresAt, userAgent || '', ipAddress || '']
        );

        const sessionId = Number(insertResult.insertId);
        const token = jwt.sign({ userId: numericUserId, sessionId }, secretKey, { expiresIn: '365d' });
        const tokenHash = hashToken(token);

        await conn.query(
            'UPDATE sessions SET session_token = ? WHERE id = ?',
            [tokenHash, sessionId]
        );

        if (ownConn) {
            await conn.commit();
        }
        return token;
    } catch (err) {
        if (ownConn && conn) await conn.rollback();
        throw err;
    } finally {
        if (ownConn && conn) conn.release();
    }
}

module.exports = createSessionToken;