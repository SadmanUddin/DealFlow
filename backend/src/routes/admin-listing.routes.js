import express from 'express';
import { getModerationListingImageController } from '#controllers/listing.controller.js';
import {
  adminListingQueue,
  moderateListing,
} from '#controllers/admin.controller.js';
import { requireAdmin, requireCsrf } from '#middleware/auth.middleware.js';

const router = express.Router();
router.use(...requireAdmin);
router.get('/:id/image', getModerationListingImageController);
router.get('/', adminListingQueue);
router.patch('/:id/moderation', requireCsrf, moderateListing);

export default router;
