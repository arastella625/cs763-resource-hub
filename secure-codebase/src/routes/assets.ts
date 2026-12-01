// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — routes for asset CRUD, multi-field search and physical device returns
//                 (/api/v1/assets); writes are admin-only in the service layer, bodies strictly validated
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { Router } from 'express';
import { authOf } from '../middleware/authenticate.js';
import * as assets from '../services/assetService.js';
import {
  assetQuerySchema,
  createAssetSchema,
  emptyBodySchema,
  returnAssetSchema,
  updateAssetSchema,
  uuidParam,
} from '../validation/schemas.js';

export const assetsRouter = Router();

const assetId = uuidParam('asset_id');

assetsRouter.post('/', async (req, res) => {
  res.status(201).json(await assets.createAsset(authOf(req), createAssetSchema.parse(req.body)));
});

assetsRouter.get('/', async (req, res) => {
  res.json(await assets.listAssets(assetQuerySchema.parse(req.query)));
});

assetsRouter.get('/:asset_id', async (req, res) => {
  const { asset_id } = assetId.parse(req.params);
  res.json(await assets.getAsset(asset_id));
});

assetsRouter.put('/:asset_id', async (req, res) => {
  const { asset_id } = assetId.parse(req.params);
  res.json(await assets.updateAsset(authOf(req), asset_id, updateAssetSchema.parse(req.body)));
});

assetsRouter.delete('/:asset_id', async (req, res) => {
  const { asset_id } = assetId.parse(req.params);
  emptyBodySchema.parse(req.body);
  await assets.deleteAsset(authOf(req), asset_id);
  res.status(204).end();
});

assetsRouter.post('/:asset_id/return', async (req, res) => {
  const { asset_id } = assetId.parse(req.params);
  res.json(await assets.returnAsset(authOf(req), asset_id, returnAssetSchema.parse(req.body)));
});
