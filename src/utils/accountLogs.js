async function newAccountLog(userId, type, success, ipAddress, userAgent, pool, existingConn = null) {
    const ownConn = !existingConn;
    let conn = existingConn;
    try {
        if (ownConn) {
            conn = await pool.getConnection();
        }
        await conn.query(
            'INSERT INTO account_logs (user_id, type, success, ip_address, user_agent) VALUES (?, ?, ?, ?, ?)',
            [userId, type, success, ipAddress, userAgent]
        );
    } finally {
        if (ownConn && conn) conn.release();
    }
}

module.exports = newAccountLog;