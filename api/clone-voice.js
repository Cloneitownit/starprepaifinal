// api/clone-voice.js — v4 ElevenLabs Speech-to-Speech Voice Clone (ESM)
// TIER 1: ElevenLabs STS — send vocals + voiceId, get cloned audio back (sync)
// TIER 2: Replicate RVC — async, poll via check-clone.js
// TIER 3: Seed-VC on HuggingFace — async, poll via check-clone.js
// Env: ELEVENLABS_API_KEY (primary), REPLICATE_API_TOKEN, HF_TOKEN

var DEDICATED_SPACE = 'https://ronbooron-seed-vc.hf.space';
var SEED_VC_SPACES = [
  'https://plachta-seed-vc.hf.space',
  'https://mmwmm-seed-vc.hf.space',
  'https://niaodtianatng-seed-vc.hf.space',
];

export const config = { api: { bodyParser: { sizeLimit: '25mb' } }, maxDuration: 60 };

export default async function handler(req, res) {
  console.log('clone-voice v4 invoked:', req.method);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    var body = req.body || {};
    var songUrl              = body.songUrl              || null;
    var songBase64           = body.songBase64           || null;
    var songBase64Type       = body.songBase64Type       || null;
    var voiceSampleUrl       = body.voiceSampleUrl       || null;
    var referenceAudioBase64 = body.referenceAudioBase64 || null;
    var referenceAudioType   = body.referenceAudioType   || 'audio/wav';
    var trainedModelUrl      = body.trainedModelUrl      || null;
    var pitchShift           = parseInt(body.pitchShift)  || 0;
    var instrumentalUrl      = body.instrumentalUrl      || null;

    console.log('==================================================');
    console.log('VOICE CLONE v4 — ElevenLabs + Fallbacks');
    console.log('Trained model / voiceId:', trainedModelUrl ? trainedModelUrl.substring(0, 60) : 'NONE');
    console.log('Song URL:', songUrl ? songUrl.substring(0, 80) : 'NONE');
    console.log('Song base64:', songBase64 ? Math.round(songBase64.length / 1024) + ' KB' : 'NONE');
    console.log('Instrumental URL:', instrumentalUrl ? 'YES' : 'NO');
    console.log('==================================================');

    // ── TIER 1: ElevenLabs Speech-to-Speech ─────────────────────────────
    // trainedModelUrl will contain an ElevenLabs voiceId if trained via ElevenLabs
    var ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
    var isElevenLabsVoice = trainedModelUrl && !trainedModelUrl.startsWith('http') && ELEVENLABS_API_KEY;

    if (isElevenLabsVoice) {
      console.log('TIER 1: ElevenLabs Speech-to-Speech...');
      console.log('  Voice ID:', trainedModelUrl);

      try {
        // Get the song audio buffer
        var vocalsBuffer = await getAudioBuffer(songUrl, songBase64, songBase64Type);
        if (!vocalsBuffer || vocalsBuffer.length < 1000) {
          console.log('Could not get vocals audio for ElevenLabs');
        } else {
          console.log('  Vocals buffer:', Math.round(vocalsBuffer.length / 1024), 'KB');

          var elResult = await elevenLabsSTS(ELEVENLABS_API_KEY, trainedModelUrl, vocalsBuffer);
          if (elResult) {
            console.log('ElevenLabs STS succeeded!', Math.round(elResult.length / 1024), 'KB audio returned');

            // Upload result to Replicate Files API to get a URL
            var clonedUrl = await uploadToReplicateFiles(elResult);

            if (!clonedUrl) {
              // Fallback: return as base64 data URL
              var b64 = Buffer.from(elResult).toString('base64');
              clonedUrl = 'data:audio/mpeg;base64,' + b64;
              console.log('  Using base64 data URL (' + Math.round(b64.length / 1024) + ' KB)');
            }

            return res.status(200).json({
              success: true,
              clonedAudioUrl: clonedUrl,
              audioUrl: clonedUrl,
              method: 'elevenlabs-sts',
              instrumentalUrl: instrumentalUrl,
              status: 'succeeded',
            });
          }
        }
      } catch (e) {
        console.log('ElevenLabs STS error:', e.message);
      }
      console.log('ElevenLabs STS failed — trying fallbacks...');
    }

    // ── TIER 2: Replicate RVC (pre-trained model) ───────────────────────
    if (trainedModelUrl && trainedModelUrl.startsWith('http')) {
      console.log('TIER 2: Starting RVC prediction...');
      var rvcPredId = await startRVCInference(songUrl, songBase64, trainedModelUrl, pitchShift);
      if (rvcPredId) {
        console.log('RVC prediction started:', rvcPredId);
        return res.status(200).json({
          success: true,
          jobId: rvcPredId,
          method: 'rvc-trained',
          instrumentalUrl: instrumentalUrl,
          status: 'started',
        });
      }
      console.log('RVC start failed — falling back to Seed-VC');
    }

    // ── TIER 3: Seed-VC on HuggingFace ──────────────────────────────────
    console.log('TIER 3: Preparing audio for Seed-VC...');
    var prepared = await prepareAudioBuffers(songUrl, songBase64, songBase64Type, voiceSampleUrl, referenceAudioBase64, referenceAudioType);

    if (!prepared) {
      console.log('prepareAudioBuffers returned null');
      return res.status(400).json({ error: 'Could not prepare audio buffers' });
    }

    var isAwake = await checkSpaceAwake(DEDICATED_SPACE);
    if (!isAwake) {
      fetch(DEDICATED_SPACE + '/', { headers: getHFHeaders() }).catch(function() {});
    }

    var spaces = [DEDICATED_SPACE].concat(SEED_VC_SPACES);
    for (var i = 0; i < spaces.length; i++) {
      var spaceUrl = spaces[i];
      console.log('Trying space:', spaceUrl.split('/')[2]);
      var jobInfo = await startSeedVCJob(spaceUrl, prepared, pitchShift);
      if (jobInfo) {
        console.log('Seed-VC job started on', spaceUrl.split('/')[2], '| sessionHash:', jobInfo.sessionHash);
        return res.status(200).json({
          success: true,
          jobId: jobInfo.sessionHash,
          sessionHash: jobInfo.sessionHash,
          spaceUrl: spaceUrl,
          method: i === 0 ? 'seed-vc' : 'seed-vc-community',
          instrumentalUrl: instrumentalUrl,
          status: 'started',
        });
      }
    }

    // All tiers failed
    console.log('All tiers failed — returning original');
    return res.status(200).json({
      success: true,
      clonedAudioUrl: songUrl,
      audioUrl: songUrl,
      method: 'none',
      note: 'Voice cloning unavailable — returning original vocals',
      status: 'fallback',
    });

  } catch (error) {
    console.error('clone-voice error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

// ─── ElevenLabs Speech-to-Speech ──────────────────────────────────────────

async function elevenLabsSTS(apiKey, voiceId, audioBuffer) {
  var form = new FormData();
  form.append('audio', new Blob([audioBuffer], { type: detectAudioMime(audioBuffer) }), 'vocals.mp3');
  form.append('model_id', 'eleven_english_sts_v2');
  form.append('voice_settings', JSON.stringify({
    stability: 0.50,
    similarity_boost: 0.75,
  }));
  form.append('remove_background_noise', 'false');

  console.log('  Calling ElevenLabs /v1/speech-to-speech/' + voiceId);

  var response = await fetch('https://api.elevenlabs.io/v1/speech-to-speech/' + voiceId, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey },
    body: form,
    signal: AbortSignal.timeout(55000),
  });

  if (!response.ok) {
    var errText = await response.text();
    console.log('  ElevenLabs STS failed:', response.status, errText.substring(0, 200));
    throw new Error('ElevenLabs STS ' + response.status + ': ' + errText.substring(0, 150));
  }

  var arrayBuf = await response.arrayBuffer();
  console.log('  ElevenLabs STS returned', Math.round(arrayBuf.byteLength / 1024), 'KB audio');
  return arrayBuf;
}

// ─── Upload result to Replicate Files API to get a URL ────────────────────

async function uploadToReplicateFiles(audioArrayBuffer) {
  var REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
  if (!REPLICATE_API_TOKEN) return null;

  try {
    var form = new FormData();
    form.append('content', new Blob([audioArrayBuffer], { type: 'audio/mpeg' }), 'cloned_vocals_' + Date.now() + '.mp3');

    var r = await fetch('https://api.replicate.com/v1/files', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + REPLICATE_API_TOKEN },
      body: form,
      signal: AbortSignal.timeout(15000),
    });

    if (r.ok) {
      var data = await r.json();
      var url = (data.urls && data.urls.get) || data.url || null;
      console.log('  Uploaded cloned audio to Replicate Files:', url);
      return url;
    }
    console.log('  Replicate Files upload failed:', r.status);
    return null;
  } catch (e) {
    console.log('  Replicate Files upload error:', e.message);
    return null;
  }
}

// ─── Get audio buffer from URL or base64 ──────────────────────────────────

async function getAudioBuffer(url, base64, base64Type) {
  try {
    if (base64) {
      return Buffer.from(base64.replace(/^data:audio\/[^;]+;base64,/, ''), 'base64');
    }
    if (url && url.startsWith('data:')) {
      var dm = url.match(/^data:[^;]+;base64,(.+)$/);
      if (dm) return Buffer.from(dm[1], 'base64');
    }
    if (url) {
      var headers = {};
      if (url.includes('replicate.com') && process.env.REPLICATE_API_TOKEN) {
        headers['Authorization'] = 'Bearer ' + process.env.REPLICATE_API_TOKEN;
      }
      if (url.includes('replicate.delivery') && process.env.REPLICATE_API_TOKEN) {
        headers['Authorization'] = 'Bearer ' + process.env.REPLICATE_API_TOKEN;
      }
      var r = await fetch(url, { headers: headers, signal: AbortSignal.timeout(30000) });
      if (!r.ok) { console.log('Failed to fetch audio URL:', r.status); return null; }
      return Buffer.from(await r.arrayBuffer());
    }
    return null;
  } catch (e) { console.log('getAudioBuffer error:', e.message); return null; }
}

// ─── RVC Start (Tier 2) ──────────────────────────────────────────────────

async function startRVCInference(songUrl, songBase64, trainedModelUrl, pitchChange) {
  var REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
  if (!REPLICATE_API_TOKEN) { console.log('No Replicate token'); return null; }
  if (!songUrl) { console.log('No song URL for RVC'); return null; }

  try {
    var startRes = await fetch('https://api.replicate.com/v1/predictions', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + REPLICATE_API_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 'a01b8de5a7e8d58a3be5fa40e4c5e48a9db44e7f5f55b96b6b6c3a1a4a56a40',
        input: {
          protect: 0.33, rvc_model: 'CUSTOM', index_rate: 0.75,
          input_audio: songUrl, pitch_change: pitchChange || 'no-change',
          rms_mix_rate: 0.25, filter_radius: 3, output_format: 'mp3',
          reverb_size_percent: 0, reverb_wet_percent: 0, reverb_dry_percent: 1,
          reverb_damping_percent: 100,
          custom_rvc_model_download_url: trainedModelUrl,
        },
      }),
    });
    if (!startRes.ok) { console.log('RVC start failed:', (await startRes.text()).substring(0, 200)); return null; }
    var result = await startRes.json();
    return result.id || null;
  } catch (e) { console.log('RVC start exception:', e.message); return null; }
}

// ─── Seed-VC Start (Tier 3) ─────────────────────────────────────────────

async function startSeedVCJob(spaceUrl, prepared, semi) {
  try {
    var sMime = detectAudioMime(prepared.songBuffer);
    var sExt = mimeToExt(sMime);
    var rExt = mimeToExt(prepared.refMime);

    var songPath = await uploadToGradio(spaceUrl, prepared.songBuffer, 'song.' + sExt, sMime);
    if (!songPath) { console.log('Song upload failed on', spaceUrl.split('/')[2]); return null; }

    var refPath = await uploadToGradio(spaceUrl, prepared.refBuffer, 'reference.' + rExt, prepared.refMime);
    if (!refPath) { console.log('Ref upload failed on', spaceUrl.split('/')[2]); return null; }

    var h = getHFHeaders();
    h['Content-Type'] = 'application/json';
    var cr = await fetch(spaceUrl + '/gradio_api/call/predict_1', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ data: [
        { path: songPath, meta: { _type: 'gradio.FileData' } },
        { path: refPath,  meta: { _type: 'gradio.FileData' } },
        50, 1.0, 0.7, true, false, semi,
      ]}),
      signal: AbortSignal.timeout(30000),
    });

    if (!cr.ok) { console.log('predict POST failed', cr.status, (await cr.text()).substring(0, 200)); return null; }
    var cd = await cr.json();
    if (!cd.event_id) { console.log('No event_id returned'); return null; }

    return { sessionHash: cd.event_id };
  } catch (e) { console.log('startSeedVCJob error:', e.message); return null; }
}

// ─── Helpers ─────────────────────────────────────────────────────────────

function getHFHeaders() {
  var h = {};
  if (process.env.HF_TOKEN) h['Authorization'] = 'Bearer ' + process.env.HF_TOKEN;
  return h;
}

function detectAudioMime(buffer) {
  if (!buffer || buffer.length < 12) return 'audio/wav';
  var b = buffer instanceof Buffer ? buffer : Buffer.from(buffer);
  if (b[0]===0x52&&b[1]===0x49&&b[2]===0x46&&b[3]===0x46) return 'audio/wav';
  if (b[0]===0x1a&&b[1]===0x45&&b[2]===0xdf&&b[3]===0xa3) return 'audio/webm';
  if (b[0]===0x4f&&b[1]===0x67&&b[2]===0x67&&b[3]===0x53) return 'audio/ogg';
  if ((b[0]===0x49&&b[1]===0x44&&b[2]===0x33)||(b[0]===0xff&&(b[1]&0xe0)===0xe0)) return 'audio/mpeg';
  return 'audio/wav';
}

function mimeToExt(mime) {
  return {'audio/wav':'wav','audio/webm':'webm','audio/ogg':'ogg','audio/mpeg':'mp3','audio/flac':'flac'}[mime]||'wav';
}

async function checkSpaceAwake(url) {
  try {
    var r = await fetch(url + '/gradio_api/info', { headers: getHFHeaders(), signal: AbortSignal.timeout(10000) });
    return r.ok;
  } catch (e) { return false; }
}

async function prepareAudioBuffers(songUrl, songBase64, songBase64Type, voiceSampleUrl, refBase64, refType) {
  var songBuffer = null, refBuffer = null, refMime = 'audio/wav';
  try {
    songBuffer = await getAudioBuffer(songUrl, songBase64, songBase64Type);
    console.log('Song buffer size:', songBuffer ? songBuffer.length : 'null');
    if (!songBuffer || songBuffer.length < 50000) { console.log('Song buffer too small or null'); return null; }

    var songMime = detectAudioMime(songBuffer);
    if (songMime === 'audio/wav' && songBuffer.length > 1000000) songBuffer = songBuffer.slice(0, 1000000);

    if (refBase64) {
      refBuffer = Buffer.from(refBase64.replace(/^data:audio\/[^;]+;base64,/, ''), 'base64');
      refMime = detectAudioMime(refBuffer);
    } else if (voiceSampleUrl && !voiceSampleUrl.startsWith('preset:') && !voiceSampleUrl.startsWith('blob:')) {
      try {
        var rr = await fetch(voiceSampleUrl, { signal: AbortSignal.timeout(15000) });
        if (rr.ok) { refBuffer = Buffer.from(await rr.arrayBuffer()); refMime = detectAudioMime(refBuffer); }
        else console.log('Failed to fetch voiceSampleUrl:', rr.status);
      } catch (e) { console.log('voiceSampleUrl fetch error:', e.message); }
    }

    console.log('Ref buffer size:', refBuffer ? refBuffer.length : 'null');
    if (!refBuffer || refBuffer.length < 1000) { console.log('Ref buffer too small or null'); return null; }

    refBuffer = normalizeWavBuffer(refBuffer);
    return { songBuffer: songBuffer, refBuffer: refBuffer, refMime: refMime };
  } catch (e) { console.log('prepareAudioBuffers error:', e.message); return null; }
}

function normalizeWavBuffer(buffer) {
  try {
    if (!buffer || buffer.length < 44 || detectAudioMime(buffer) !== 'audio/wav') return buffer;
    if (buffer.readUInt16LE(34) !== 16) return buffer;
    var dataOffset = 44, numSamples = (buffer.length - dataOffset) / 2;
    if (numSamples < 1) return buffer;
    var sumSq = 0, peak = 0;
    for (var i = 0; i < numSamples; i++) {
      var s = buffer.readInt16LE(dataOffset + i * 2) / 32768.0;
      sumSq += s * s; if (Math.abs(s) > peak) peak = Math.abs(s);
    }
    var rms = Math.sqrt(sumSq / numSamples);
    if (rms < 0.001) return buffer;
    var gain = Math.min(0.1 / rms, 0.891 / peak);
    var out = Buffer.from(buffer);
    for (var j = 0; j < numSamples; j++) {
      var ns = Math.round(buffer.readInt16LE(dataOffset + j * 2) * gain);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, ns)), dataOffset + j * 2);
    }
    console.log('Normalized RMS gain:', gain.toFixed(3));
    return out;
  } catch (e) { return buffer; }
}

async function uploadToGradio(url, buf, name, mime) {
  try {
    var fd = new FormData();
    fd.append('files', new Blob([buf], { type: mime || 'audio/wav' }), name);
    var r = await fetch(url + '/gradio_api/upload', { method: 'POST', headers: getHFHeaders(), body: fd, signal: AbortSignal.timeout(30000) });
    if (!r.ok) { console.log('Upload failed', r.status, (await r.text()).substring(0, 200)); return null; }
    var p = await r.json();
    return Array.isArray(p) ? p[0] : null;
  } catch (e) { console.log('Upload exception:', e.message); return null; }
}
