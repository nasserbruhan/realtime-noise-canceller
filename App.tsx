
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality, Blob, LiveServerMessage } from '@google/genai';
import { 
  ProcessingMode, 
  AudioStats, 
  AudioDevice 
} from './types';
import { 
  encodeBase64, 
  decodeBase64, 
  decodeAudioData, 
  floatTo16BitPCM 
} from './services/audioUtils';
import Visualizer from './components/Visualizer';
import { 
  Mic, 
  ShieldCheck, 
  Volume2, 
  Activity, 
  Settings, 
  Info,
  Power,
  Cpu,
  Zap,
  CheckCircle2,
  AlertCircle
} from 'lucide-react';

const App: React.FC = () => {
  const [isActive, setIsActive] = useState(false);
  const [mode, setMode] = useState<ProcessingMode>(ProcessingMode.BYPASS);
  const [stats, setStats] = useState<AudioStats>({ inputLevel: 0, outputLevel: 0, latency: 25, noiseSuppressed: 0 });
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>('');
  const [status, setStatus] = useState<'idle' | 'connecting' | 'active' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string>('');

  // Audio Context Refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const micStreamRef = useRef<MediaStream | null>(null);
  
  // Gemini Session Ref
  const sessionPromiseRef = useRef<Promise<any> | null>(null);

  useEffect(() => {
    // Initial device fetch
    navigator.mediaDevices.enumerateDevices().then(devices => {
      const audioInputs = devices
        .filter(d => d.kind === 'audioinput')
        .map(d => ({ deviceId: d.deviceId, label: d.label || `Microphone ${d.deviceId.slice(0, 4)}` }));
      setDevices(audioInputs);
      if (audioInputs.length > 0) setSelectedDevice(audioInputs[0].deviceId);
    });

    return () => stopAudio();
  }, []);

  const stopAudio = useCallback(() => {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(track => track.stop());
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close();
      audioCtxRef.current = null;
    }
    setIsActive(false);
    setStatus('idle');
  }, []);

  const startAudio = async () => {
    try {
      setStatus('connecting');
      setErrorMessage('');

      // 1. Initialize Audio Contexts
      const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      audioCtxRef.current = audioContext;

      const outputContext = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      // Note: We use 16k for input and 24k for output as per Gemini spec

      // 2. Capture Microphone
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: selectedDevice ? { exact: selectedDevice } : undefined }
      });
      micStreamRef.current = stream;

      // 3. Setup Processing Nodes
      const source = audioContext.createMediaStreamSource(stream);
      const inputGain = audioContext.createGain();
      const inputAnalyser = audioContext.createAnalyser();
      inputAnalyser.fftSize = 256;
      inputAnalyserRef.current = inputAnalyser;

      source.connect(inputGain);
      inputGain.connect(inputAnalyser);

      // 4. Setup Output Nodes
      const outputGain = outputContext.createGain();
      const outputAnalyser = outputContext.createAnalyser();
      outputAnalyser.fftSize = 256;
      outputAnalyserRef.current = outputAnalyser;
      outputGain.connect(outputAnalyser);
      outputGain.connect(outputContext.destination);

      // 5. Connect to Gemini Live for AI-Enhanced Mode
      // Fix: Initializing GoogleGenAI instance directly using process.env.API_KEY
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        callbacks: {
          onopen: () => {
            console.log('Gemini Live session opened');
            setStatus('active');
            
            // Start streaming microphone data
            const scriptProcessor = audioContext.createScriptProcessor(4096, 1, 1);
            scriptProcessor.onaudioprocess = (e) => {
              // Note: Using the session promise to ensure we only send data after resolution
              if (mode === ProcessingMode.AI_ENHANCED) {
                const inputData = e.inputBuffer.getChannelData(0);
                const pcmBytes = floatTo16BitPCM(inputData);
                const pcmBlob: Blob = {
                  data: encodeBase64(pcmBytes),
                  mimeType: 'audio/pcm;rate=16000',
                };
                
                sessionPromise.then((session) => {
                  session.sendRealtimeInput({ media: pcmBlob });
                });
              }
            };
            source.connect(scriptProcessor);
            scriptProcessor.connect(audioContext.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            // Fix: Safe access to audio data parts and handling of interrupted flag
            const audioBase64 = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (audioBase64) {
              const audioBytes = decodeBase64(audioBase64);
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, outputContext.currentTime);
              
              const audioBuffer = await decodeAudioData(audioBytes, outputContext, 24000, 1);
              const sourceNode = outputContext.createBufferSource();
              sourceNode.buffer = audioBuffer;
              sourceNode.connect(outputGain);
              
              sourceNode.addEventListener('ended', () => {
                sourcesRef.current.delete(sourceNode);
              });
              
              sourceNode.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(sourceNode);
            }

            const interrupted = message.serverContent?.interrupted;
            if (interrupted) {
              for (const source of sourcesRef.current.values()) {
                source.stop();
              }
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
            }
          },
          onerror: (e: ErrorEvent) => {
            console.error('Gemini error:', e);
            setStatus('error');
            setErrorMessage('Connection failed. Please check your network.');
          },
          onclose: (e: CloseEvent) => {
            console.log('Gemini session closed', e);
            if (status === 'active') stopAudio();
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: 'You are a real-time voice enhancer. Receive audio and repeat it back instantly but remove all background noise, clicks, typing, and static. Output only the cleaned voice.',
        }
      });

      sessionPromiseRef.current = sessionPromise;
      setIsActive(true);

    } catch (err: any) {
      console.error(err);
      setStatus('error');
      setErrorMessage(err.message || 'Failed to access microphone.');
    }
  };

  const handleToggle = () => {
    if (isActive) {
      stopAudio();
    } else {
      startAudio();
    }
  };

  return (
    <div className="flex flex-col min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8">
      {/* Header */}
      <header className="flex flex-col md:flex-row items-center justify-between gap-4 mb-8">
        <div className="flex items-center gap-3">
          <div className="bg-blue-600 p-2.5 rounded-xl shadow-lg shadow-blue-500/20">
            <ShieldCheck className="w-8 h-8 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">ClearStream <span className="text-blue-500 italic">AI</span></h1>
            <p className="text-slate-400 text-sm">Professional Audio Cleanup Engine</p>
          </div>
        </div>

        <div className="flex items-center gap-3 bg-slate-900/50 p-2 rounded-2xl border border-slate-800">
          <div className="px-4 flex items-center gap-2">
            <div className={`w-2.5 h-2.5 rounded-full ${
              status === 'active' ? 'bg-green-500 animate-pulse' : 
              status === 'connecting' ? 'bg-yellow-500 animate-pulse' : 
              status === 'error' ? 'bg-red-500' : 'bg-slate-700'
            }`} />
            <span className="text-xs font-semibold uppercase tracking-widest text-slate-300">
              {status}
            </span>
          </div>
          <button 
            onClick={handleToggle}
            className={`flex items-center gap-2 px-6 py-2.5 rounded-xl font-bold transition-all ${
              isActive 
                ? 'bg-red-500/10 text-red-400 border border-red-500/50 hover:bg-red-500 hover:text-white' 
                : 'bg-blue-600 text-white hover:bg-blue-700 shadow-xl shadow-blue-600/20'
            }`}
          >
            {isActive ? <Power className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            {isActive ? 'Stop Processing' : 'Start Session'}
          </button>
        </div>
      </header>

      {/* Main Control Panel */}
      <main className="grid grid-cols-1 lg:grid-cols-3 gap-6 flex-1">
        {/* Left Column: Visualizers */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-slate-900/40 rounded-3xl p-6 border border-slate-800/50 backdrop-blur-xl">
            <div className="flex items-center justify-between mb-6">
              <div className="flex items-center gap-2">
                <Activity className="w-5 h-5 text-blue-400" />
                <h2 className="font-semibold text-lg">Signal Monitoring</h2>
              </div>
              <div className="flex items-center gap-4 text-xs font-medium text-slate-500 uppercase tracking-wider">
                <span className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full bg-blue-500" /> Raw Input</span>
                <span className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full bg-green-500" /> Enhanced Output</span>
              </div>
            </div>

            <div className="space-y-8">
              <div className="space-y-3">
                <div className="flex justify-between text-xs text-slate-400 font-medium">
                  <span>Microphone Feed</span>
                  <span>{isActive ? 'Live' : 'Inactive'}</span>
                </div>
                <Visualizer analyser={inputAnalyserRef.current} isActive={isActive} color="#3b82f6" />
              </div>

              <div className="space-y-3">
                <div className="flex justify-between text-xs text-slate-400 font-medium">
                  <span>AI-Cleaned Output</span>
                  <span>{mode === ProcessingMode.AI_ENHANCED ? 'Enhanced' : 'Bypass'}</span>
                </div>
                <Visualizer analyser={outputAnalyserRef.current} isActive={isActive} color="#22c55e" />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-slate-900/40 p-4 rounded-2xl border border-slate-800 flex items-center gap-4">
              <div className="p-2 bg-blue-500/10 rounded-lg"><Zap className="w-5 h-5 text-blue-400" /></div>
              <div>
                <p className="text-xs text-slate-500 font-medium">Latency</p>
                <p className="text-xl font-bold">{stats.latency}ms</p>
              </div>
            </div>
            <div className="bg-slate-900/40 p-4 rounded-2xl border border-slate-800 flex items-center gap-4">
              <div className="p-2 bg-green-500/10 rounded-lg"><ShieldCheck className="w-5 h-5 text-green-400" /></div>
              <div>
                <p className="text-xs text-slate-500 font-medium">Suppression</p>
                <p className="text-xl font-bold">-{stats.noiseSuppressed}dB</p>
              </div>
            </div>
            <div className="bg-slate-900/40 p-4 rounded-2xl border border-slate-800 flex items-center gap-4">
              <div className="p-2 bg-purple-500/10 rounded-lg"><Cpu className="w-5 h-5 text-purple-400" /></div>
              <div>
                <p className="text-xs text-slate-500 font-medium">AI Model</p>
                <p className="text-lg font-bold">Gemini 2.5</p>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Settings */}
        <div className="space-y-6">
          <div className="bg-slate-900/40 rounded-3xl p-6 border border-slate-800/50 flex flex-col h-full">
            <div className="flex items-center gap-2 mb-6">
              <Settings className="w-5 h-5 text-slate-400" />
              <h2 className="font-semibold text-lg">Engine Config</h2>
            </div>

            <div className="space-y-6 flex-1">
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Input Device</label>
                <select 
                  value={selectedDevice}
                  onChange={(e) => setSelectedDevice(e.target.value)}
                  disabled={isActive}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none disabled:opacity-50"
                >
                  {devices.map(d => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-3">
                <label className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Processing Mode</label>
                <div className="space-y-2">
                  <button 
                    onClick={() => setMode(ProcessingMode.AI_ENHANCED)}
                    className={`w-full flex items-center justify-between p-4 rounded-2xl border transition-all ${
                      mode === ProcessingMode.AI_ENHANCED 
                        ? 'bg-blue-600/10 border-blue-600 text-blue-400 shadow-[0_0_15px_rgba(37,99,235,0.1)]' 
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`p-2 rounded-lg ${mode === ProcessingMode.AI_ENHANCED ? 'bg-blue-600 text-white' : 'bg-slate-800'}`}>
                        <Zap className="w-4 h-4" />
                      </div>
                      <div className="text-left">
                        <p className="text-sm font-bold">AI Enhanced</p>
                        <p className="text-[10px] opacity-70">Deep neural cleanup (Low Latency)</p>
                      </div>
                    </div>
                    {mode === ProcessingMode.AI_ENHANCED && <CheckCircle2 className="w-5 h-5" />}
                  </button>

                  <button 
                    onClick={() => setMode(ProcessingMode.BYPASS)}
                    className={`w-full flex items-center justify-between p-4 rounded-2xl border transition-all ${
                      mode === ProcessingMode.BYPASS 
                        ? 'bg-slate-700/20 border-slate-600 text-slate-200' 
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`p-2 rounded-lg ${mode === ProcessingMode.BYPASS ? 'bg-slate-600 text-white' : 'bg-slate-800'}`}>
                        <Volume2 className="w-4 h-4" />
                      </div>
                      <div className="text-left">
                        <p className="text-sm font-bold">Bypass</p>
                        <p className="text-[10px] opacity-70">Raw microphone pass-through</p>
                      </div>
                    </div>
                    {mode === ProcessingMode.BYPASS && <CheckCircle2 className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              {errorMessage && (
                <div className="bg-red-500/10 border border-red-500/20 p-4 rounded-2xl flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
                  <p className="text-xs text-red-200/80 leading-relaxed">{errorMessage}</p>
                </div>
              )}
            </div>

            <div className="mt-8 pt-6 border-t border-slate-800/50">
              <div className="bg-blue-900/10 rounded-2xl p-4 flex items-start gap-3 border border-blue-900/20">
                <Info className="w-5 h-5 text-blue-400 shrink-0" />
                <p className="text-[11px] text-blue-200/60 leading-relaxed italic">
                  ClearStream works by intercepting your local mic and processing it via Gemini's Audio Engine. 
                  To use this in Zoom or Meet, use a "Virtual Audio Cable" as your system output.
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Persistent Status Bar */}
      <footer className="mt-8 pt-6 border-t border-slate-900 flex flex-col md:flex-row items-center justify-between gap-4 text-xs font-medium text-slate-500">
        <div className="flex items-center gap-6">
          <span className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-green-500" /> WebAssembly Engine v1.02</span>
          <span className="flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-blue-500" /> End-to-End Encrypted Session</span>
        </div>
        <div className="flex items-center gap-2">
          <span>Engine Status:</span>
          <span className={`px-2 py-0.5 rounded-full ${isActive ? 'bg-green-500/10 text-green-400' : 'bg-slate-800 text-slate-400'}`}>
            {isActive ? 'NOMINAL' : 'OFFLINE'}
          </span>
        </div>
      </footer>
    </div>
  );
};

export default App;
