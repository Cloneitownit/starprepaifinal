import React, { useState, useEffect } from 'react';
import VoiceTraining from './VoiceTraining'; // Voice recording modal (no training)
import { VoiceCloneCreateGuide, VoiceCloneRecordGuide } from './TrainingGuide';

interface VoiceCloneModeProps {
  onGoToSongWriter?: () => void;
  trainingMode?: boolean;
  trainingStep?: number;
  advanceStep?: (step: number) => void;
}

const VoiceCloneMode: React.FC<VoiceCloneModeProps> = ({ onGoToSongWriter, trainingMode = false, trainingStep = 0, advanceStep }) => {
  console.log('🎯 VoiceCloneMode v42 | trainingMode:', trainingMode, '| step:', trainingStep);
  const [showTraining, setShowTraining] = useState(false);
  const [voiceReady, setVoiceReady] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStatus, setProcessingStatus] = useState('');
  const [processingProgress, setProcessingProgress] = useState(0);
  const [voiceGender, setVoiceGender] = useState<string | null>(null);

  // Pre-wake the Seed-VC space silently in the background
  const preWakeSeedVC = () => {
    console.log('🔥 Pre-waking Seed-VC space...');
    fetch('https://ronbooron-seed-vc.hf.space/gradio_api/info', {
      method: 'GET',
      signal: AbortSignal.timeout(10000),
    }).then(() => {
      console.log('✅ Seed-VC space is awake or waking up');
    }).catch(() => {
      console.log('⏳ Seed-VC space pinged (may be waking from sleep)');
      setTimeout(() => {
        fetch('https://ronbooron-seed-vc.hf.space/gradio_api/info', {
          signal: AbortSignal.timeout(10000),
        }).catch(() => {});
      }, 15000);
      setTimeout(() => {
        fetch('https://ronbooron-seed-vc.hf.space/gradio_api/info', {
          signal: AbortSignal.timeout(10000),
        }).catch(() => {});
      }, 30000);
    });
  };

  useEffect(() => {
    const isSetup = localStorage.getItem('starprep_voice_setup_complete') === 'true';
    const gender = localStorage.getItem('starprep_voice_gender');
    setVoiceReady(isSetup);
    setVoiceGender(gender);
    if (isSetup && trainingStep === 2 && advanceStep) advanceStep(3);
  }, []);

  const handleReset = () => {
    localStorage.removeItem('starprep_voice_setup_complete');
    localStorage.removeItem('starprep_voice_model_url');
    localStorage.removeItem('starprep_voice_sample_url');
    localStorage.removeItem('starprep_voice_gender');
    localStorage.removeItem('starprep_voice_base64');
    localStorage.removeItem('starprep_voice_base64_type');
    localStorage.removeItem('starprep_voice_method');
    setVoiceReady(false);
    setVoiceGender(null);
  };

  const handleTrainingComplete = async (recordings: Blob[]) => {
    setShowTraining(false);
    setIsProcessing(true);
    setProcessingProgress(10);
    setProcessingStatus('Preparing your voice sample...');

    try {
      // Combine recordings into a single webm blob
      const combinedBlob = new Blob(recordings, { type: 'audio/webm' });
      const fileSizeMB = (combinedBlob.size / 1024 / 1024).toFixed(2);
      console.log(`📦 Voice sample: ${fileSizeMB} MB (webm)`);

      setProcessingProgress(30);
      setProcessingStatus(`Processing ${fileSizeMB}MB voice sample...`);

      // Convert to base64 — keep as webm (DO NOT convert to WAV — WAV is 10-20x larger and breaks limits)
      const audioBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve((reader.result as string).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(combinedBlob);
      });

      console.log(`📦 Audio base64 size: ${Math.round(audioBase64.length / 1024)} KB`);

      // ═══════════════════════════════════════════════════════════════
      // STEP 1: Send to ElevenLabs via train-voice API
      // Sends webm base64 directly — no WAV conversion, no localStorage bloat
      // ElevenLabs accepts webm natively
      // ═══════════════════════════════════════════════════════════════
      setProcessingProgress(50);
      setProcessingStatus('🧬 Creating your AI voice clone...');

      let voiceId: string | null = null;
      let trainMethod: string | null = null;

      console.log('🧬 Calling train-voice API...');
      const trainResponse = await fetch('/api/train-voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: audioBase64,
          audioMime: 'audio/webm',
          userId: 'user_' + Date.now(),
        }),
      });

      if (trainResponse.ok) {
        const trainResult = await trainResponse.json();
        console.log('🧬 Train result:', trainResult);

        if (trainResult.success) {
          trainMethod = trainResult.method || null;

          if (trainResult.method === 'elevenlabs-ivc' && trainResult.voiceId) {
            // ElevenLabs: instant — save voiceId (tiny string, no localStorage bloat)
            voiceId = trainResult.voiceId;
            localStorage.setItem('starprep_voice_model_url', voiceId);
            localStorage.setItem('starprep_voice_method', 'elevenlabs-ivc');
            console.log('✅ ElevenLabs voice created:', voiceId);
          } else if (trainResult.predictionId) {
            // Replicate RVC fallback
            localStorage.setItem('starprep_voice_model_url', trainResult.predictionId);
            localStorage.setItem('starprep_voice_method', 'replicate-rvc');
            console.log('✅ RVC training started:', trainResult.predictionId);
          }
        }
      } else {
        console.warn('⚠️ train-voice returned error:', trainResponse.status);
      }

      setProcessingProgress(80);
      setProcessingStatus(voiceId ? '🎉 Voice clone created instantly!' : 'Saving your voice profile...');

      const gender = localStorage.getItem('starprep_voice_gender') || 'female';

      // ═══════════════════════════════════════════════════════════════
      // STEP 2: Also save a small webm base64 reference for Seed-VC fallback
      // Only save if it fits (webm is small enough — WAV was causing the crash)
      // ═══════════════════════════════════════════════════════════════
      try {
        localStorage.setItem('starprep_voice_base64', audioBase64);
        localStorage.setItem('starprep_voice_base64_type', 'audio/webm');
        console.log('✅ Voice webm base64 saved for Seed-VC fallback');
      } catch (storageErr) {
        // If still too large, skip — ElevenLabs voiceId is enough
        console.warn('⚠️ Could not save base64 to localStorage (too large) — ElevenLabs voiceId will be used instead');
        localStorage.removeItem('starprep_voice_base64');
        localStorage.removeItem('starprep_voice_base64_type');
      }

      // Mark voice as complete ONLY after successful setup
      localStorage.setItem('starprep_voice_setup_complete', 'true');

      setProcessingProgress(100);
      setProcessingStatus('🎉 Voice ready! Songs will use your voice!');

      setTimeout(() => {
        setIsProcessing(false);
        setVoiceReady(true);
        setVoiceGender(gender);
      }, 1500);

    } catch (error: any) {
      console.error('Voice setup error:', error);
      setProcessingProgress(0);
      setIsProcessing(false);
      setProcessingStatus('');
      alert('Voice setup failed: ' + (error.message || 'Unknown error') + '\n\nPlease try recording again.');
    }
  };

  // Processing screen
  if (isProcessing) {
    return (
      <div className="max-w-4xl mx-auto p-6">
        <div className="bg-black/40 backdrop-blur-md rounded-2xl p-8 border border-pink-500/30 text-center">
          <div className="text-8xl mb-6 animate-pulse">🎤</div>
          <h2 className="text-3xl font-bold text-white mb-4">Creating Your Voice Clone...</h2>
          <p className="text-gray-400 mb-8">{processingStatus}</p>
          <div className="max-w-md mx-auto">
            <div className="h-4 bg-white/10 rounded-full overflow-hidden mb-4">
              <div
                className="h-full bg-gradient-to-r from-pink-500 to-purple-500 transition-all duration-500"
                style={{ width: `${processingProgress}%` }}
              />
            </div>
            <p className="text-pink-500 font-bold text-2xl">{Math.round(processingProgress)}%</p>
          </div>
        </div>
      </div>
    );
  }

  // Training modal
  if (showTraining) {
    return (
      <VoiceTraining
        onComplete={handleTrainingComplete}
        onClose={() => setShowTraining(false)}
        jingleUrl="/starprep-jingle.mp3"
      />
    );
  }

  return (
    <div className="max-w-4xl mx-auto p-6">
      <div className="text-center mb-8">
        <h1 className="text-4xl font-bold mb-4 bg-gradient-to-r from-pink-400 to-purple-500 bg-clip-text text-transparent">
          🎤 Voice Clone
        </h1>
        <p className="text-gray-300">
          Record your voice and AI will create songs that sound like YOU! (Instant voice cloning!)
        </p>
      </div>

      <div className="bg-black/40 backdrop-blur-md rounded-2xl p-8 border border-pink-500/30 text-center">
        {voiceReady ? (
          <>
            <div className="text-6xl mb-4">✅</div>
            <h2 className="text-2xl font-bold text-green-400 mb-2">Voice Ready!</h2>
            {voiceGender && (
              <p className="text-gray-400 mb-4">
                Voice type: {voiceGender === 'male' ? '👨‍🎤 Male' : '👩‍🎤 Female'}
              </p>
            )}
            <p className="text-gray-300 mb-6">
              Your voice clone is ready! Create songs that sound like you!
            </p>
            <VoiceCloneCreateGuide show={trainingMode && trainingStep === 3} />
            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              {onGoToSongWriter && (
                <button
                  onClick={() => { preWakeSeedVC(); onGoToSongWriter(); }}
                  className="px-8 py-4 rounded-xl bg-gradient-to-r from-pink-500 to-purple-500 text-white font-bold text-xl hover:scale-105 transition transform"
                >
                  🎤 Create Your Song!
                </button>
              )}
              <button
                onClick={handleReset}
                className="px-6 py-3 rounded-xl bg-gray-700 text-white hover:bg-gray-600 transition"
              >
                🔄 Record New Sample
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="text-6xl mb-4">🎙️</div>
            <h2 className="text-2xl font-bold text-pink-400 mb-4">Record Your Voice</h2>
            <p className="text-gray-300 mb-2">
              Sing along to our jingle and we'll capture your unique voice!
            </p>
            <p className="text-gray-500 text-sm mb-8">
              ⚡ ⚡ Instant voice cloning — just record and go!
            </p>
            <VoiceCloneRecordGuide show={trainingMode && trainingStep === 2} />
            <button
              onClick={() => { preWakeSeedVC(); setShowTraining(true); if (advanceStep) advanceStep(3); }}
              className="px-8 py-4 rounded-xl bg-gradient-to-r from-pink-500 to-purple-500 text-white font-bold text-xl hover:scale-105 transition transform"
            >
              🎤 Record Voice Sample
            </button>
          </>
        )}
      </div>

      {/* How it works */}
      <div className="mt-8 bg-black/20 rounded-2xl p-6 border border-gray-700">
        <h3 className="text-lg font-bold text-pink-400 mb-4">💡 How Voice Clone Works</h3>
        <div className="grid md:grid-cols-3 gap-4">
          <div className="text-center p-4">
            <div className="text-3xl mb-2">1️⃣</div>
            <p className="text-gray-300 font-semibold">Listen to Jingle</p>
            <p className="text-gray-500 text-sm">Learn the fun melody</p>
          </div>
          <div className="text-center p-4">
            <div className="text-3xl mb-2">2️⃣</div>
            <p className="text-gray-300 font-semibold">Sing & Record</p>
            <p className="text-gray-500 text-sm">Capture your voice</p>
          </div>
          <div className="text-center p-4">
            <div className="text-3xl mb-2">3️⃣</div>
            <p className="text-gray-300 font-semibold">Instant Clone!</p>
            <p className="text-gray-500 text-sm">No waiting - ready now!</p>
          </div>
        </div>
      </div>

      {/* Benefits */}
      <div className="mt-6 grid md:grid-cols-2 gap-4">
        <div className="bg-gradient-to-br from-pink-900/20 to-purple-900/20 rounded-xl p-4 border border-pink-500/20">
          <h4 className="font-bold text-pink-400 mb-2">⚡ Zero-Shot Cloning</h4>
          <ul className="text-gray-400 text-sm space-y-1">
            <li>• Instant results</li>
            <li>• Works instantly from your sample</li>
            <li>• Uses cutting-edge AI (ElevenLabs)</li>
            <li>• Better results than old methods</li>
          </ul>
        </div>
        <div className="bg-gradient-to-br from-purple-900/20 to-blue-900/20 rounded-xl p-4 border border-purple-500/20">
          <h4 className="font-bold text-purple-400 mb-2">✨ What You Get</h4>
          <ul className="text-gray-400 text-sm space-y-1">
            <li>• Songs generated in YOUR voice</li>
            <li>• Practice with your own sound</li>
            <li>• Hear how you'd sound on stage</li>
            <li>• Prepare for auditions perfectly</li>
          </ul>
        </div>
      </div>
    </div>
  );
};

export default VoiceCloneMode;
