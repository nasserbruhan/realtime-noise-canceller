
export interface AudioStats {
  inputLevel: number;
  outputLevel: number;
  latency: number;
  noiseSuppressed: number;
}

export enum ProcessingMode {
  BYPASS = 'BYPASS',
  DSP_BASIC = 'DSP_BASIC',
  AI_ENHANCED = 'AI_ENHANCED'
}

export interface AudioDevice {
  deviceId: string;
  label: string;
}
