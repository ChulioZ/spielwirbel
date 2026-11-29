'use strict';

/* The round's „Spieldauer aus euren Sessions" setting (#1876): when on, every
   game with a measured median (session-duration.js) takes it as its playing
   time — gamePlaytime in public/js/draw-pool.js. Off by default. Mounted at
   /api/rounds/:rid/measured-playtime; mergeParams for :rid. */

const express = require('express');
const { z } = require('zod');
const { validateBody } = require('../validate');

const router = express.Router({ mergeParams: true });

// STRICT, as the draw boost's: an object schema, so validateBody's
// falsy-means-rejected signal cannot read `false` as a rejection.
const measuredPlaytimeSchema = z.object({ on: z.boolean() }, { message: 'Invalid setting' });

router.patch('/', async (req, res) => {
  const body = validateBody(measuredPlaytimeSchema, req, res);
  if (!body) return;
  const result = await req.repo.setMeasuredPlaytime(req.params.rid, body.on);
  if (!result) return res.status(404).json({ error: 'Round not found' });
  res.json(result);
});

module.exports = router;
