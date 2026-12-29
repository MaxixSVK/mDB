const fs = require('fs');
const path = require('path');
const router = require('express').Router();

module.exports = function (pool) {
    const validateToken = require('../middleware/checkToken')(pool, 'auth');
    router.use(validateToken);

    const newlibraryLog = require('../utils/libraryLogs');
    const removeLibraryImage = require('../utils/removeLibraryImage');

    const tableNameMapping = {
        series: 'series',
        book: 'books',
        chapter: 'chapters'
    };

    const newFieldWhitelistMapping = {
        series: ['author_id', 'name', 'img', 'format', 'status'],
        book: ['series_id', 'name', 'isbn', 'started_reading', 'ended_reading', 'img', 'current_page', 'total_pages'],
        chapter: ['book_id', 'name', 'date']
    };

    const updateFieldWhitelistMapping = {
        series: ['author_id', 'name', 'img', 'format', 'status'],
        book: ['name', 'isbn', 'started_reading', 'ended_reading', 'img', 'current_page', 'total_pages'],
        chapter: ['name', 'date']
    };

    const VALID_FORMATS = new Set(['lightNovel', 'manga']);
    const VALID_STATUSES = new Set(['reading', 'finished', 'stopped', 'paused']);

    function validateFieldValue(key, value) {
        if (value === '' || value === null) return null;

        if (key === 'name') {
            if (typeof value !== 'string' || !value.trim() || value.trim().length > 255) {
                return 'Name must be a non-empty string up to 255 characters';
            }
        } else if (key === 'current_page' || key === 'total_pages') {
            const num = Number(value);
            if (!Number.isInteger(num) || num < 0) {
                return `${key} must be a non-negative integer`;
            }
        } else if (key === 'isbn') {
            if (typeof value !== 'string' || value.trim().length > 13) {
                return 'ISBN must be a string up to 13 characters';
            }
        } else if (key === 'format' && !VALID_FORMATS.has(value)) {
            return 'Invalid series format';
        } else if (key === 'status' && !VALID_STATUSES.has(value)) {
            return 'Invalid series status';
        } else if (key === 'img') {
            if (typeof value !== 'boolean' && value !== 0 && value !== 1) {
                return 'img must be a boolean';
            }
        }

        return null;
    }

    router.post('/new/:type', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { type } = req.params;
            const { ...data } = req.body;

            const tableName = tableNameMapping[type];
            const allowedFields = newFieldWhitelistMapping[type];
            if (!tableName) {
                return res.error(400, 'Invalid type');
            }
            if (!allowedFields) {
                return res.error(400, 'Invalid type');
            }

            let columns = ['user_id'];
            let placeholders = ['?'];
            let params = [req.userId];
            let hasValidField = false;

            for (const [key, value] of Object.entries(data)) {
                if (!allowedFields.includes(key)) {
                    return res.error(400, `Invalid field: ${key}`);
                }
                if (value !== '') {
                    const validationError = validateFieldValue(key, value);
                    if (validationError) {
                        return res.error(400, validationError);
                    }
                    columns.push(conn.escapeId(key));
                    placeholders.push('?');
                    params.push(typeof value === 'string' && key === 'name' ? value.trim() : value);
                    hasValidField = true;
                }
            }

            if (type === 'series') {
                const [authorData] = await conn.query(
                    'SELECT author_id FROM authors WHERE author_id = ? AND user_id = ?',
                    [data.author_id, req.userId]
                );
                if (!authorData) {
                    return res.error(400, `Cannot find authors with id ${data.author_id} for user ${req.userId}`);
                }
            } else {
                const parentKey = type === 'book' ? 'series_id' : 'book_id';
                const parentId = data[parentKey];
                const parentTable = type === 'book' ? 'series' : 'books';

                const parentDataQuery = `SELECT ${conn.escapeId(parentKey)} FROM ${conn.escapeId(parentTable)} WHERE ${conn.escapeId(parentKey)} = ? AND user_id = ?`;
                const [parentData] = await conn.query(parentDataQuery, [parentId, req.userId]);
                if (!parentData) {
                    return res.error(400, `Cannot find ${parentTable} with id ${parentId} for user ${req.userId}`);
                }
            }

            const sql = `INSERT INTO ${conn.escapeId(tableName)} (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`;

            if (hasValidField) {
                const result = await conn.query(sql, params);

                const primaryKey = `${type}_id`;
                const [newDbData] = await conn.query(
                    `SELECT * FROM ${conn.escapeId(tableName)} WHERE ${conn.escapeId(primaryKey)} = ? AND user_id = ?`,
                    [result.insertId, req.userId]
                );

                await newlibraryLog(req.userId, 'new', tableName, result.insertId, null, newDbData, pool, conn);
                res.success(newDbData, 'Entry created successfully');
            } else {
                return res.error(400, 'No valid fields');
            }
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.put('/update/:type/:id', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { type, id } = req.params;
            const { ...data } = req.body;

            const tableName = tableNameMapping[type];
            const allowedFields = updateFieldWhitelistMapping[type];
            if (!tableName) {
                return res.error(400, 'Invalid type');
            }
            if (!allowedFields) {
                return res.error(400, 'Invalid type');
            }
            const primaryKey = `${type}_id`;

            let sql = `UPDATE ${conn.escapeId(tableName)} SET `;
            let params = [];
            let hasValidField = false;

            for (const [key, value] of Object.entries(data)) {
                if (!allowedFields.includes(key)) {
                    return res.error(400, `Invalid field: ${key}`);
                }
                if (value !== '' && value !== null) {
                    const validationError = validateFieldValue(key, value);
                    if (validationError) {
                        return res.error(400, validationError);
                    }
                } else if (key === 'name' || key === 'author_id' || key === 'format' || key === 'status') {
                    return res.error(400, `${key} cannot be empty`);
                }
                sql += `${conn.escapeId(key)} = ${value !== '' && value !== null ? '?' : 'NULL'}, `;
                if (value !== '' && value !== null) {
                    params.push(typeof value === 'string' && key === 'name' ? value.trim() : value);
                }
                hasValidField = true;
            }

            sql = sql.slice(0, -2);
            sql += ` WHERE ${conn.escapeId(primaryKey)} = ? AND user_id = ?`;
            params.push(id, req.userId);

            if (hasValidField) {
                if (type === 'series' && Object.prototype.hasOwnProperty.call(data, 'author_id')) {
                    const [authorData] = await conn.query(
                        'SELECT author_id FROM authors WHERE author_id = ? AND user_id = ?',
                        [data.author_id, req.userId]
                    );
                    if (!authorData) {
                        return res.error(400, `Cannot find authors with id ${data.author_id} for user ${req.userId}`);
                    }
                }

                const oldDbDataQuery = `SELECT * FROM ${conn.escapeId(tableName)} WHERE ${conn.escapeId(primaryKey)} = ? AND user_id = ?`;
                const [oldDbData] = await conn.query(oldDbDataQuery, [id, req.userId]);

                if (!oldDbData) {
                    return res.error(400, 'Entry does not exist');
                }

                await conn.query(sql, params);

                const newDbDataQuery = `SELECT * FROM ${conn.escapeId(tableName)} WHERE ${conn.escapeId(primaryKey)} = ? AND user_id = ?`;
                const [newDbData] = await conn.query(newDbDataQuery, [id, req.userId]);

                if ((type === 'series' || type === 'book') && oldDbData.img === 1 && newDbData.img === 0) {
                    await removeLibraryImage(req.userId, type, id, pool, conn);
                }

                await newlibraryLog(req.userId, 'update', tableName, id, oldDbData, newDbData, pool, conn);
                res.success(newDbData, 'Entry updated successfully');
            } else {
                return res.error(400, 'No valid fields');
            }
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.delete('/delete/:type/:id', async (req, res, next) => {
        let conn;
        let inTransaction = false;
        const imagesToRemove = [];
        try {
            conn = await pool.getConnection();
            const { type, id } = req.params;

            const tableName = tableNameMapping[type];
            if (!tableName) {
                return res.error(400, 'Invalid type');
            }
            const primaryKey = `${type}_id`;

            await conn.beginTransaction();
            inTransaction = true;

            const dbDataQuery = `SELECT * FROM ${conn.escapeId(tableName)} WHERE ${conn.escapeId(primaryKey)} = ? AND user_id = ?`;
            const [dbData] = await conn.query(dbDataQuery, [id, req.userId]);
            if (!dbData) {
                await conn.rollback();
                inTransaction = false;
                return res.error(400, 'Entry does not exist');
            }

            if (type === 'series' || type === 'book') {
                if (dbData.img === 1) {
                    imagesToRemove.push({ type, id });
                }

                const chapters = type === 'series'
                    ? await conn.query(
                        `SELECT chapters.* FROM chapters JOIN books ON chapters.book_id = books.book_id WHERE books.series_id = ? AND books.user_id = ? AND chapters.user_id = ?`,
                        [id, req.userId, req.userId]
                    )
                    : await conn.query(
                        `SELECT * FROM chapters WHERE book_id = ? AND user_id = ?`,
                        [id, req.userId]
                    );

                for (const chapter of chapters) {
                    await newlibraryLog(req.userId, 'delete', 'chapters', chapter.chapter_id, chapter, null, pool, conn);
                }

                if (type === 'series') {
                    const books = await conn.query(
                        `SELECT * FROM books WHERE series_id = ? AND user_id = ?`,
                        [id, req.userId]
                    );

                    for (const book of books) {
                        if (book.img === 1) {
                            imagesToRemove.push({ type: 'book', id: book.book_id });
                        }
                        await newlibraryLog(req.userId, 'delete', 'books', book.book_id, book, null, pool, conn);
                    }
                }
            }

            await conn.query(
                `DELETE FROM ${conn.escapeId(tableName)} WHERE ${conn.escapeId(primaryKey)} = ? AND user_id = ?`,
                [id, req.userId]
            );

            await newlibraryLog(req.userId, 'delete', tableName, id, dbData, null, pool, conn);
            await conn.commit();
            inTransaction = false;

            for (const image of imagesToRemove) {
                await removeLibraryImage(req.userId, image.type, image.id, pool, conn);
            }

            res.success(dbData, 'Entry deleted successfully');
        } catch (err) {
            if (conn && inTransaction) await conn.rollback();
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.post('/author/new', async (req, res, next) => {
        let conn;
        try {
            const { name, bio } = req.body;
            if (typeof name !== 'string' || !name.trim() || name.trim().length > 255) {
                return res.error(400, 'Author name must be a non-empty string up to 255 characters');
            }
            if (bio !== undefined && bio !== null && typeof bio !== 'string') {
                return res.error(400, 'Author bio must be a string');
            }

            conn = await pool.getConnection();
            const sql = `INSERT INTO authors (user_id, name, bio) VALUES (?, ?, ?)`;
            const params = [req.userId, name.trim(), bio ? bio.trim() : null];

            const result = await conn.query(sql, params);
            const [newDbData] = await conn.query(
                `SELECT * FROM authors WHERE author_id = ? AND user_id = ?`,
                [result.insertId, req.userId]
            );

            await newlibraryLog(req.userId, 'new', 'authors', result.insertId, null, newDbData, pool, conn);
            res.success(newDbData, 'Entry created successfully');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/logs', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { limit = 10, offset = 0, all = 'false' } = req.query;

            let sql;
            let params;

            if (all === 'true') {
                sql = `SELECT * FROM library_logs WHERE user_id = ? ORDER BY created_at DESC`;
                params = [req.userId];
            } else {
                const parsedLimit = Number.parseInt(limit, 10);
                const parsedOffset = Number.parseInt(offset, 10);
                const safeLimit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 10;
                const safeOffset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

                sql = `SELECT * FROM library_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`;
                params = [req.userId, safeLimit, safeOffset];
            }

            const logs = await conn.query(sql, params);
            res.success(logs);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/logs/:user_query', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { user_query } = req.params;

            const sql = `
                    SELECT * FROM library_logs 
                    WHERE user_id = ? AND (
                        CAST(old_data AS CHAR) LIKE ? OR
                        CAST(new_data AS CHAR) LIKE ?
                    )
                    ORDER BY created_at DESC
                `;

            const searchTerm = `%${user_query}%`;

            const logs = await conn.query(sql, [
                req.userId,
                searchTerm,
                searchTerm
            ]);

            res.success(logs);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    return router;
};