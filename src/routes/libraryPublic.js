const router = require('express').Router();

module.exports = function (pool) {
    const validateToken = require('../middleware/checkToken')(pool, 'viewOnly');
    router.use(validateToken);

    router.get('/user/:username', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { username } = req.params;
            const [userData] = await conn.query('SELECT id, public, pfp FROM users WHERE username = ?', [username]);
            if (!userData) {
                return res.empty();
            }

            if (userData.public || Number(req.userId) === Number(userData.id)) {
                const seriesList = await conn.query('SELECT series_id FROM series WHERE user_id = ?', [userData.id]);
                userData.series = seriesList.map(series => series.series_id);

                const authorList = await conn.query('SELECT author_id FROM authors WHERE user_id = ?', [userData.id]);
                userData.authors = authorList.map(author => author.author_id);
            }

            res.success(userData);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/user/search/:user_id/:search', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { user_id, search } = req.params;

            const [targetUser] = await conn.query('SELECT id, public FROM users WHERE id = ?', [user_id]);
            if (!targetUser) {
                return res.empty();
            }
            if (!targetUser.public && Number(req.userId) !== Number(targetUser.id)) {
                return res.restricted();
            }

            const query = `
            SELECT series.series_id, books.book_id, chapters.chapter_id
            FROM series
            LEFT JOIN books ON series.series_id = books.series_id
            LEFT JOIN chapters ON books.book_id = chapters.book_id
            WHERE (series.name LIKE ? OR books.name LIKE ? OR chapters.name LIKE ? OR books.isbn LIKE ?)
            AND series.user_id = ?
            ORDER BY series.series_id, books.book_id, chapters.chapter_id;
            `;
            
            const searchTerm = "%" + search + "%";
            const data = await conn.query(query, [searchTerm, searchTerm, searchTerm, searchTerm, user_id]);

            const seriesMap = new Map();
            for (const row of data) {
                if (!seriesMap.has(row.series_id)) {
                    seriesMap.set(row.series_id, new Map());
                }
                const booksMap = seriesMap.get(row.series_id);
                if (row.book_id && !booksMap.has(row.book_id)) {
                    booksMap.set(row.book_id, []);
                }
                if (row.book_id && row.chapter_id) {
                    booksMap.get(row.book_id).push(row.chapter_id);
                }
            }

            const searchResult = [];
            for (const [series_id, booksMap] of seriesMap.entries()) {
                const booksArr = [];
                for (const [book_id, chaptersArr] of booksMap.entries()) {
                    booksArr.push([book_id, chaptersArr]);
                }
                searchResult.push([series_id, booksArr]);
            }
            res.success(searchResult);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/series/:series_id', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { series_id } = req.params;
            const [seriesData] = await conn.query('SELECT * FROM series WHERE series_id = ?', [series_id]);
            if (!seriesData) {
                return res.empty();
            }

            const [owner] = await conn.query('SELECT public FROM users WHERE id = ?', [seriesData.user_id]);
            if (!owner || (!owner.public && Number(req.userId) !== Number(seriesData.user_id))) {
                return res.restricted();
            }

            const bookList = await conn.query('SELECT book_id FROM books WHERE series_id = ?', [series_id]);
            seriesData.books = bookList.map(book => book.book_id);

            res.success(seriesData);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/book/:book_id', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { book_id } = req.params;
            const [bookData] = await conn.query('SELECT * FROM books WHERE book_id = ?', [book_id]);
            if (!bookData) {
                return res.empty();
            }

            const [owner] = await conn.query('SELECT public FROM users WHERE id = ?', [bookData.user_id]);
            if (!owner || (!owner.public && Number(req.userId) !== Number(bookData.user_id))) {
                return res.restricted();
            }

            const chapterList = await conn.query('SELECT chapter_id FROM chapters WHERE book_id = ?', [book_id]);
            bookData.chapters = chapterList.map(chapter => chapter.chapter_id);

            res.success(bookData);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/chapter/:chapter_id', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { chapter_id } = req.params;
            const [data] = await conn.query('SELECT * FROM chapters WHERE chapter_id = ?', [chapter_id]);
            if (!data) {
                return res.empty();
            }

            const [owner] = await conn.query('SELECT public FROM users WHERE id = ?', [data.user_id]);
            if (!owner || (!owner.public && Number(req.userId) !== Number(data.user_id))) {
                return res.restricted();
            }

            res.success(data);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/author/:author_id', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const { author_id } = req.params;
            const [data] = await conn.query('SELECT * FROM authors WHERE author_id = ?', [author_id]);
            if (!data) {
                return res.empty();
            }

            const [owner] = await conn.query('SELECT public FROM users WHERE id = ?', [data.user_id]);
            if (!owner || (!owner.public && Number(req.userId) !== Number(data.user_id))) {
                return res.restricted();
            }

            res.success(data);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/explore/users', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const data = await conn.query('SELECT id, username, pfp FROM users WHERE public = 1');

            res.success(data);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    return router;
};