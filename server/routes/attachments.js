import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import {
  deleteAttachmentFile,
  readAttachmentFile,
  saveAttachmentFile,
} from '../store.js';

/** Maximum per-file attachment size (5 MiB), matching src/data/types.ts. */
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export const attachmentsRouter = Router();

attachmentsRouter.post('/attachments', async (req, res, next) => {
  try {
    const { name, mimeType, dataBase64 } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) {
      return res.status(422).json({ error: 'Attachment name is required' });
    }
    if (typeof dataBase64 !== 'string') {
      return res.status(422).json({ error: 'Attachment payload is required' });
    }

    const buffer = Buffer.from(dataBase64, 'base64');
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      return res.status(413).json({
        error: `File exceeds the ${(MAX_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(0)} MB limit`,
      });
    }

    const id = `att_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
    const cleanName = name.trim();
    const cleanMime =
      typeof mimeType === 'string' && mimeType.trim()
        ? mimeType.trim()
        : 'application/octet-stream';
    const addedAt = new Date().toISOString().slice(0, 10);

    await saveAttachmentFile(id, buffer);
    res.status(201).json({
      id,
      name: cleanName,
      mimeType: cleanMime,
      size: buffer.length,
      addedAt,
    });
  } catch (err) {
    next(err);
  }
});

attachmentsRouter.get('/attachments/:id', async (req, res, next) => {
  try {
    const buffer = await readAttachmentFile(req.params.id);
    if (!buffer) return res.status(404).json({ error: 'Attachment not found' });

    const mimeType =
      typeof req.query.mimeType === 'string' && req.query.mimeType.trim()
        ? req.query.mimeType.trim()
        : 'application/octet-stream';
    const filename =
      typeof req.query.name === 'string' && req.query.name.trim()
        ? req.query.name.trim().replace(/[\r\n"]/g, '_')
        : req.params.id;

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

attachmentsRouter.delete('/attachments/:id', async (req, res, next) => {
  try {
    await deleteAttachmentFile(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
