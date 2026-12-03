import { Router } from 'express';
import { requireAnalysisAuth } from './analysis.js';
import { AnalysisHttpError } from '../services/analysis.service.js';
import { explainGameMove } from '../services/coach.service.js';

const router = Router();

router.post('/coach/explain', requireAnalysisAuth, async (req, res) => {
  try {
    const data = await explainGameMove(req.body, req.user);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    if (err instanceof AnalysisHttpError) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code, message: err.message },
      });
    }
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
    });
  }
});

export default router;
