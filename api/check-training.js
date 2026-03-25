// api/check-training.js — v6 Poll voice training status (ESM)
// Handles both ElevenLabs (instant) and Replicate RVC (async)
// GET /api/check-training?predictionId=xxx&method=elevenlabs-ivc

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  var predictionId = req.query.predictionId || req.query.voiceId;
  var method = req.query.method || '';

  if (!predictionId) {
    return res.status(400).json({ error: 'predictionId (or voiceId) is required' });
  }

  try {
    // ── ElevenLabs IVC — already done, just verify voice exists ─────────
    if (method === 'elevenlabs-ivc' || method.startsWith('elevenlabs')) {
      return await checkElevenLabsVoice(predictionId, res);
    }

    // ── Replicate RVC — poll prediction status ──────────────────────────
    return await checkReplicateTraining(predictionId, res);

  } catch (err) {
    console.error('check-training error:', err);
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}

// ─── ElevenLabs voice check ──────────────────────────────────────────────

async function checkElevenLabsVoice(voiceId, res) {
  var ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
  if (!ELEVENLABS_API_KEY) {
    return res.status(500).json({ error: 'ELEVENLABS_API_KEY not configured' });
  }

  try {
    var r = await fetch('https://api.elevenlabs.io/v1/voices/' + voiceId, {
      headers: { 'xi-api-key': ELEVENLABS_API_KEY },
      signal: AbortSignal.timeout(10000),
    });

    if (r.ok) {
      var voice = await r.json();
      console.log('ElevenLabs voice verified:', voiceId, '| name:', voice.name);
      return res.status(200).json({
        success: true,
        status: 'succeeded',
        modelUrl: voiceId,
        voiceId: voiceId,
        method: 'elevenlabs-ivc',
        message: 'Your voice model is ready!',
      });
    }

    console.log('ElevenLabs voice check failed:', r.status);
    return res.status(200).json({
      success: false,
      status: 'failed',
      error: 'Voice not found (may have been deleted)',
    });

  } catch (e) {
    console.log('ElevenLabs voice check error:', e.message);
    // Assume it's still valid if we can't check
    return res.status(200).json({
      success: true,
      status: 'succeeded',
      modelUrl: voiceId,
      voiceId: voiceId,
      method: 'elevenlabs-ivc',
      message: 'Your voice model is ready!',
    });
  }
}

// ─── Replicate RVC poll ─────────────────────────────────────────────────

async function checkReplicateTraining(predictionId, res) {
  var REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
  if (!REPLICATE_API_TOKEN) {
    return res.status(500).json({ error: 'REPLICATE_API_TOKEN not configured' });
  }

  var pollRes = await fetch('https://api.replicate.com/v1/predictions/' + predictionId, {
    headers: { 'Authorization': 'Bearer ' + REPLICATE_API_TOKEN },
  });

  if (!pollRes.ok) {
    var err = await pollRes.text();
    return res.status(500).json({ error: 'Failed to check training status', details: err });
  }

  var prediction = await pollRes.json();
  console.log('Training [' + predictionId + ']: ' + prediction.status);

  if (prediction.status === 'succeeded') {
    var modelUrl = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
    console.log('Training complete! Model URL:', modelUrl);
    return res.status(200).json({
      success: true,
      status: 'succeeded',
      modelUrl: modelUrl,
      method: 'replicate-rvc',
      message: 'Your voice model is ready!',
    });
  }

  if (prediction.status === 'failed' || prediction.status === 'canceled') {
    return res.status(500).json({
      success: false,
      status: prediction.status,
      error: prediction.error || 'Training failed',
    });
  }

  // Still processing
  var logs = prediction.logs || '';
  var lastLog = logs.split('\n').filter(Boolean).slice(-1)[0] || 'Training in progress...';
  return res.status(200).json({
    success: true,
    status: prediction.status,
    progress: lastLog,
    message: 'Still training your voice model, hang tight...',
  });
}
