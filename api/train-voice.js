// api/train-voice.js — v6 ElevenLabs Instant Voice Clone (ESM)
// TIER 1: ElevenLabs IVC — instant, returns voiceId immediately
// TIER 2: Replicate RVC — 5-15 min training (fallback)
// Env: ELEVENLABS_API_KEY (primary), REPLICATE_API_TOKEN (fallback)

export const config = { api: { bodyParser: { sizeLimit: '50mb' } }, maxDuration: 60 };

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    var body = req.body || {};
    var audioBase64 = body.audioBase64 || '';
    var audioMime = body.audioMime || 'audio/wav';
    var userId = body.userId || 'user';

    if (!audioBase64) {
      return res.status(400).json({ error: 'audioBase64 is required' });
    }

    console.log('==================================================');
    console.log('TRAIN-VOICE v6 — ElevenLabs Instant Voice Clone');
    console.log('User:', userId);
    console.log('Audio size:', Math.round(audioBase64.length / 1024), 'KB base64');
    console.log('==================================================');

    var audioBuffer = Buffer.from(
      audioBase64.replace(/^data:audio\/[^;]+;base64,/, ''),
      'base64'
    );
    console.log('Audio buffer:', audioBuffer.length, 'bytes');

    // ── TIER 1: ElevenLabs Instant Voice Clone ──────────────────────────
    var ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
    if (ELEVENLABS_API_KEY) {
      console.log('TIER 1: ElevenLabs Instant Voice Clone...');
      try {
        var elResult = await elevenLabsCloneVoice(ELEVENLABS_API_KEY, audioBuffer, audioMime, userId);
        if (elResult) {
          console.log('ElevenLabs voice created! voiceId:', elResult.voiceId);
          return res.status(200).json({
            success: true,
            voiceId: elResult.voiceId,
            modelUrl: elResult.voiceId,
            predictionId: elResult.voiceId,
            method: 'elevenlabs-ivc',
            status: 'succeeded',
            message: 'Voice clone created instantly via ElevenLabs!',
            estimatedMinutes: 0,
          });
        }
      } catch (e) {
        console.log('ElevenLabs clone failed:', e.message);
      }
    } else {
      console.log('No ELEVENLABS_API_KEY — skipping ElevenLabs');
    }

    // ── TIER 2: Replicate RVC Training (fallback) ───────────────────────
    var REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
    if (!REPLICATE_API_TOKEN) {
      return res.status(500).json({
        error: 'No voice training service configured. Set ELEVENLABS_API_KEY or REPLICATE_API_TOKEN in Vercel env vars.',
      });
    }

    console.log('TIER 2: Falling back to Replicate RVC training...');
    var zipBuffer = createSimpleZip('voice_sample.wav', audioBuffer);
    console.log('Zip created:', zipBuffer.length, 'bytes');

    var datasetZipUrl = null;
    try {
      var form = new FormData();
      form.append('content', new Blob([zipBuffer], { type: 'application/zip' }), 'dataset_' + userId + '_' + Date.now() + '.zip');
      var uploadRes = await fetch('https://api.replicate.com/v1/files', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + REPLICATE_API_TOKEN },
        body: form,
      });
      var uploadText = await uploadRes.text();
      if (uploadRes.ok) {
        var uploadData = JSON.parse(uploadText);
        datasetZipUrl = (uploadData.urls && uploadData.urls.get) || uploadData.url || null;
        console.log('Replicate Files upload success:', datasetZipUrl);
      }
    } catch (e) {
      console.log('Replicate Files upload error:', e.message);
    }

    if (!datasetZipUrl) {
      var zipBase64 = zipBuffer.toString('base64');
      datasetZipUrl = 'data:application/zip;base64,' + zipBase64;
    }

    var trainRes = await fetch('https://api.replicate.com/v1/predictions', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + REPLICATE_API_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        version: '920d08bcf911546897a4bf5a5b78cf0b387a79d74d847cc9523ced6603ac1b90',
        input: {
          dataset_zip: datasetZipUrl, sample_rate: '48k', version: 'v2',
          f0method: 'rmvpe_gpu', epoch: 150, batch_size: 7,
          save_every_epoch: 50, total_epoch: 150,
        },
      }),
    });

    var trainText = await trainRes.text();
    if (!trainRes.ok) {
      return res.status(500).json({ error: 'Failed to start training', details: trainText });
    }

    var prediction = JSON.parse(trainText);
    console.log('RVC training started! ID:', prediction.id);

    return res.status(200).json({
      success: true,
      predictionId: prediction.id,
      status: prediction.status,
      method: 'replicate-rvc',
      message: 'Voice model training started! This takes 5-15 minutes.',
      estimatedMinutes: 10,
    });

  } catch (err) {
    console.error('train-voice error:', err);
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}

// ─── ElevenLabs Instant Voice Clone ───────────────────────────────────────

async function elevenLabsCloneVoice(apiKey, audioBuffer, audioMime, userId) {
  var extMap = { 'audio/wav': 'wav', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3' };
  var ext = extMap[audioMime] || 'wav';
  var voiceName = 'StarPrep_' + userId + '_' + Date.now();

  var form = new FormData();
  form.append('name', voiceName);
  form.append('description', 'StarPrepAI voice clone for ' + userId);
  form.append('labels', JSON.stringify({ app: 'starprep', userId: userId }));
  form.append('remove_background_noise', 'true');
  form.append('files', new Blob([audioBuffer], { type: audioMime }), 'voice_sample.' + ext);

  console.log('  Uploading to ElevenLabs /v1/voices/add ...');
  console.log('  Voice name:', voiceName);
  console.log('  Audio:', Math.round(audioBuffer.length / 1024), 'KB', audioMime);

  var response = await fetch('https://api.elevenlabs.io/v1/voices/add', {
    method: 'POST',
    headers: { 'xi-api-key': apiKey },
    body: form,
    signal: AbortSignal.timeout(30000),
  });

  var responseText = await response.text();
  console.log('  ElevenLabs response:', response.status, responseText.substring(0, 300));

  if (!response.ok) {
    throw new Error('ElevenLabs ' + response.status + ': ' + responseText.substring(0, 200));
  }

  var data = JSON.parse(responseText);
  if (!data.voice_id) {
    throw new Error('No voice_id in ElevenLabs response');
  }

  return { voiceId: data.voice_id };
}

// ─── Zip helper (for Replicate RVC fallback) ──────────────────────────────

function createSimpleZip(filename, fileBuffer) {
  var encoder = new TextEncoder();
  var filenameBytes = encoder.encode(filename);
  var now = new Date();
  var dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  var dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  var crc = crc32(fileBuffer);
  var fileSize = fileBuffer.length;
  var filenameLen = filenameBytes.length;
  var localHeader = Buffer.alloc(30 + filenameLen);
  localHeader.writeUInt32LE(0x04034b50, 0); localHeader.writeUInt16LE(20, 4); localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(0, 8); localHeader.writeUInt16LE(dosTime, 10); localHeader.writeUInt16LE(dosDate, 12);
  localHeader.writeUInt32LE(crc, 14); localHeader.writeUInt32LE(fileSize, 18); localHeader.writeUInt32LE(fileSize, 22);
  localHeader.writeUInt16LE(filenameLen, 26); localHeader.writeUInt16LE(0, 28);
  filenameBytes.forEach(function(b, i) { localHeader.writeUInt8(b, 30 + i); });
  var centralDir = Buffer.alloc(46 + filenameLen);
  centralDir.writeUInt32LE(0x02014b50, 0); centralDir.writeUInt16LE(20, 4); centralDir.writeUInt16LE(20, 6);
  centralDir.writeUInt16LE(0, 8); centralDir.writeUInt16LE(0, 10); centralDir.writeUInt16LE(dosTime, 12);
  centralDir.writeUInt16LE(dosDate, 14); centralDir.writeUInt32LE(crc, 16); centralDir.writeUInt32LE(fileSize, 20);
  centralDir.writeUInt32LE(fileSize, 24); centralDir.writeUInt16LE(filenameLen, 28); centralDir.writeUInt16LE(0, 30);
  centralDir.writeUInt16LE(0, 32); centralDir.writeUInt16LE(0, 34); centralDir.writeUInt16LE(0, 36);
  centralDir.writeUInt32LE(0, 38); centralDir.writeUInt32LE(0, 42);
  filenameBytes.forEach(function(b, i) { centralDir.writeUInt8(b, 46 + i); });
  var centralDirOffset = localHeader.length + fileSize;
  var centralDirSize = centralDir.length;
  var eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(centralDirOffset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([localHeader, fileBuffer, centralDir, eocd]);
}

function crc32(buf) {
  var crc = 0xFFFFFFFF;
  for (var i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (var j = 0; j < 8; j++) {
      crc = (crc & 1) ? (crc >>> 1) ^ 0xEDB88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
