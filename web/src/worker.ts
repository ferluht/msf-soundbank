import { encodePcm12 } from './core/mdpcm.ts';
self.onmessage = (e: MessageEvent<{ id: number; pcm: Int16Array; rate: number }>) => {
  const { id, pcm, rate } = e.data;
  const rec = encodePcm12(pcm, rate);
  (self as unknown as Worker).postMessage({ id, rec }, [rec.buffer]);
};
