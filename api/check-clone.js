// api/check-clone.js — v4 Poll voice clone status (ESM)
// Handles: elevenlabs-sts (instant/already done), rvc-trained (Replicate), seed-vc (HuggingFace SSE)
export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  var jobId = req.query.jobId || req.query.sessionHash;
  var method = req.query.method || '';
  var spaceUrl = req.query.spaceUrl;

  if (!jobId) return res.status(400).json({ error: 'jobId or sessionHash is required' });

  try {
    // ── ElevenLabs — clone-voice already returned the result synchronously ──
    if (method === 'elevenlabs-sts' || method.startsWith('elevenlabs')) {
      // ElevenLabs STS is synchronous — clone-voice.js already returned the audio.
      // If we're being polled, the frontend might not have caught the immediate result.
      // Just return succeeded with the jobId as a signal.
      console.log('check-clone: ElevenLabs method — already completed');
      return res.status(200).json({
        status: 'succeeded',
        note: 'ElevenLabs voice clone completed synchronously in clone-voice response',
      });
    }

    // ── RVC (Replicate) ──
    if (method === 'rvc-trained') {
      return await checkRVCPrediction(jobId, res);
    }

    // ── Seed-VC (HuggingFace SSE) ──
    var space = spaceUrl || 'https://ronbooron-seed-vc.hf.space';
    return await checkSeedVCJob(jobId, space, res);

  } catch (err) {
    console.error('check-clone error:', err);
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}

// ─── RVC via Replicate ────────────────────────────────────────────────────

async function checkRVCPrediction(predictionId, res) {
  var REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
  if (!REPLICATE_API_TOKEN) return res.status(500).json({ error: 'REPLICATE_API_TOKEN not configured' });

  var pollRes = await fetch('https://api.replicate.com/v1/predictions/' + predictionId, {
    headers: { 'Authorization': 'Bearer ' + REPLICATE_API_TOKEN },
  });

  if (!pollRes.ok) {
    return res.status(500).json({ error: 'Failed to check RVC prediction', details: await pollRes.text() });
  }

  var result = await pollRes.json();
  console.log('check-clone RVC status:', result.status, '| id:', predictionId);

  if (result.status === 'succeeded') {
    var output = Array.isArray(result.output) ? result.output[0] : result.output;
    return res.status(200).json({ status: 'succeeded', clonedAudioUrl: output, audioUrl: output });
  }

  if (result.status === 'failed' || result.status === 'canceled') {
    return res.status(200).json({ status: 'failed', error: result.error || result.status });
  }

  return res.status(200).json({ status: 'processing' });
}

// ─── Seed-VC via HuggingFace SSE ──────────────────────────────────────────

async function checkSeedVCJob(eventId, spaceUrl, res) {
  var headers = {};
  if (process.env.HF_TOKEN) headers['Authorization'] = 'Bearer ' + process.env.HF_TOKEN;

  console.log('check-clone Seed-VC — space:', spaceUrl.split('/')[2], '| event:', eventId);

  try {
    var sseRes = await fetch(spaceUrl + '/gradio_api/call/predict_1/' + eventId, {
      headers: headers,
      signal: AbortSignal.timeout(20000),
    });

    if (!sseRes.ok) {
      console.log('SSE fetch failed:', sseRes.status);
      return res.status(200).json({ status: 'processing' });
    }

    var reader = sseRes.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';
    var lastEvent = '';
    var deadline = Date.now() + 15000;

    while (Date.now() < deadline) {
      var chunk;
      try {
        chunk = await Promise.race([
          reader.read(),
          new Promise(function(_, reject) { setTimeout(function() { reject(new Error('chunk timeout')); }, 5000); }),
        ]);
      } catch (e) { break; }

      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      var lines = buffer.split('\n');
      buffer = lines.pop();

      for (var li = 0; li < lines.length; li++) {
        var trimmed = lines[li].trim();
        if (trimmed.startsWith('event:')) {
          lastEvent = trimmed.substring(6).trim();
          console.log('SSE event:', lastEvent);
        } else if (trimmed.startsWith('data:')) {
          var dataStr = trimmed.substring(5).trim();

          if (lastEvent === 'error') {
            console.log('SSE error:', dataStr.substring(0, 200));
            reader.cancel();
            return res.status(200).json({ status: 'failed', error: dataStr.substring(0, 200) });
          }

          if (lastEvent === 'complete') {
            console.log('SSE complete:', dataStr.substring(0, 200));
            reader.cancel();
            try {
              var d = JSON.parse(dataStr);
              if (Array.isArray(d)) {
                for (var j = d.length - 1; j >= 0; j--) {
                  var item = d[j];
                  if (!item || item.is_stream) continue;
                  var url = item.url || (item.path ? (spaceUrl + '/gradio_api/file=' + item.path) : null);
                  if (url) {
                    return res.status(200).json({ status: 'succeeded', clonedAudioUrl: url, audioUrl: url });
                  }
                }
              }
            } catch (e) {
              console.log('Failed to parse complete data:', e.message);
            }
            return res.status(200).json({ status: 'failed', error: 'complete event but no audio URL' });
          }

          if (lastEvent === 'generating' || lastEvent === 'process_generating') {
            reader.cancel();
            return res.status(200).json({ status: 'processing' });
          }
        }
      }
    }

    reader.cancel();
    return res.status(200).json({ status: 'processing' });

  } catch (e) {
    console.log('checkSeedVCJob error:', e.message);
    return res.status(200).json({ status: 'processing' });
  }
}
