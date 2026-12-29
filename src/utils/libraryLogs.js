function normalizeLogData(data) {
    if (data === null || data === undefined) return null;
    return typeof data === 'string' ? data : JSON.stringify(data);
}

async function newlibraryLog(userId, changeType, type, recordId, oldData, newData, pool, existingConn = null) {
    const ownConn = !existingConn;
    let conn = existingConn;
    try {
        if (ownConn) {
            conn = await pool.getConnection();
        }
        await conn.query(
            'INSERT INTO library_logs (user_id, change_type, resource_type, resource_id, old_data, new_data) VALUES (?, ?, ?, ?, ?, ?)',
            [userId, changeType, type, recordId, normalizeLogData(oldData), normalizeLogData(newData)]
        );
    } finally {
        if (ownConn && conn) conn.release();
    }
}

module.exports = newlibraryLog;
