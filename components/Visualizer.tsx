
import React, { useEffect, useRef, useState } from 'react';
import { AreaChart, Area, ResponsiveContainer, YAxis } from 'recharts';

interface VisualizerProps {
  analyser: AnalyserNode | null;
  isActive: boolean;
  color: string;
}

const Visualizer: React.FC<VisualizerProps> = ({ analyser, isActive, color }) => {
  const [data, setData] = useState<{ value: number }[]>([]);
  // Fix: Added initial value to useRef to satisfy TypeScript requirements
  const requestRef = useRef<number | null>(null);

  useEffect(() => {
    if (!analyser || !isActive) {
      setData(new Array(40).fill({ value: 0 }));
      return;
    }

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const update = () => {
      analyser.getByteFrequencyData(dataArray);
      
      // Sample a subset for the chart to keep performance high
      const sampled = [];
      // Fix: Added Math.max(1, ...) to prevent potential infinite loop if bufferLength is small
      const step = Math.max(1, Math.floor(bufferLength / 40));
      for (let i = 0; i < bufferLength; i += step) {
        sampled.push({ value: dataArray[i] });
      }
      
      setData(sampled);
      requestRef.current = requestAnimationFrame(update);
    };

    requestRef.current = requestAnimationFrame(update);
    return () => {
      if (requestRef.current !== null) cancelAnimationFrame(requestRef.current);
    };
  }, [analyser, isActive]);

  return (
    <div className="w-full h-24 bg-slate-900/50 rounded-xl overflow-hidden border border-slate-800">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 0, right: 0, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={`color-${color}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={color} stopOpacity={0.8}/>
              <stop offset="95%" stopColor={color} stopOpacity={0}/>
            </linearGradient>
          </defs>
          <YAxis hide domain={[0, 255]} />
          <Area 
            type="monotone" 
            dataKey="value" 
            stroke={color} 
            fillOpacity={1} 
            fill={`url(#color-${color})`} 
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
};

export default Visualizer;
