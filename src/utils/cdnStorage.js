const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const ALLOWED_IMAGE_MIME_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/avif',
    'image/gif'
]);

const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024;

function createImageStorage(relativeDir) {
    return multer.diskStorage({
        destination: (req, file, cb) => {
            const uploadPath = path.resolve(__dirname, relativeDir);
            fs.mkdir(uploadPath, { recursive: true }, (err) => {
                cb(err, uploadPath);
            });
        },
        filename: (req, file, cb) => {
            cb(null, `tmp-${crypto.randomUUID()}.upload`);
        }
    });
}

function imageFileFilter(req, file, cb) {
    if (!ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype)) {
        const err = new Error('Only PNG, JPEG, WebP, AVIF, and GIF images are allowed');
        err.status = 400;
        return cb(err, false);
    }
    cb(null, true);
}

const createLibraryStorage = () => createImageStorage('../../cdn/library');
const createPfpStorage = () => createImageStorage('../../cdn/users/pfp');

const createUploadMiddleware = (storage) => multer({
    storage,
    fileFilter: imageFileFilter,
    limits: { fileSize: MAX_UPLOAD_SIZE_BYTES }
});

module.exports = {
    createLibraryStorage,
    createPfpStorage,
    createUploadMiddleware
};