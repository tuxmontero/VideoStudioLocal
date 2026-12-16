import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface TeleprompterProps {
  open: boolean;
  text: string;
  onClose: () => void;
}

const readSetting = (key: string, fallback: number): number => {
  try {
    const raw = window.localStorage.getItem(key);
    const value = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(value) ? value : fallback;
  } catch {
    return fallback;
  }
};

export function Teleprompter({ open, text, onClose }: TeleprompterProps) {
  const [speed, setSpeed] = useState(() => readSetting('tp-speed', 55));
  const [fontSize, setFontSize] = useState(() => readSetting('tp-font', 52));
  const [mirror, setMirror] = useState(() => {
    try {
      return window.localStorage.getItem('tp-mirror') === '1';
    } catch {
      return false;
    }
  });
  const [playing, setPlaying] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;

  useEffect(() => {
    try {
      window.localStorage.setItem('tp-speed', String(speed));
      window.localStorage.setItem('tp-font', String(fontSize));
      window.localStorage.setItem('tp-mirror', mirror ? '1' : '0');
    } catch {
      // localStorage puede no estar disponible
    }
  }, [speed, fontSize, mirror]);

  useEffect(() => {
    if (!open) {
      setPlaying(false);
      return;
    }
    setPlaying(false);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [open]);

  useEffect(() => {
    if (!open || !playing) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number): void => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const element = scrollRef.current;
      if (element) {
        element.scrollTop = element.scrollTop + speedRef.current * dt;
        if (element.scrollTop + element.clientHeight >= element.scrollHeight - 1) {
          setPlaying(false);
          return;
        }
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [open, playing]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (event.key === 'Escape') {
        onClose();
      } else if (event.key === ' ') {
        event.preventDefault();
        setPlaying((value) => !value);
      } else if (event.key === 'r' || event.key === 'R') {
        setPlaying(false);
        if (scrollRef.current) scrollRef.current.scrollTop = 0;
      } else if (event.key === '+' || event.key === '=') {
        setSpeed((value) => Math.min(260, value + 10));
      } else if (event.key === '-') {
        setSpeed((value) => Math.max(10, value - 10));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <header className="flex flex-wrap items-center gap-3 border-b border-white/10 px-4 py-2 text-xs">
        <span className="font-semibold">Teleprompter</span>
        <label className="flex items-center gap-2 text-white/70">
          Velocidad ({speed} px/s)
          <input
            type="range"
            min={10}
            max={260}
            step={5}
            value={speed}
            onChange={(event) => setSpeed(Number(event.target.value))}
          />
        </label>
        <label className="flex items-center gap-2 text-white/70">
          Letra ({fontSize}px)
          <input
            type="range"
            min={28}
            max={110}
            step={2}
            value={fontSize}
            onChange={(event) => setFontSize(Number(event.target.value))}
          />
        </label>
        <label className="flex cursor-pointer items-center gap-1.5 text-white/70">
          <input
            type="checkbox"
            checked={mirror}
            onChange={(event) => setMirror(event.target.checked)}
          />
          Espejo
        </label>
        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setPlaying((value) => !value)}
            disabled={!text.trim()}
          >
            {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            {playing ? 'Pausar' : 'Iniciar'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setPlaying(false);
              if (scrollRef.current) scrollRef.current.scrollTop = 0;
            }}
          >
            <RotateCcw className="h-4 w-4" /> Reiniciar
          </Button>
          <Button size="sm" variant="secondary" onClick={onClose}>
            <X className="h-4 w-4" /> Cerrar (Esc)
          </Button>
        </div>
      </header>
      <div className="relative flex-1 overflow-hidden">
        <div className="pointer-events-none absolute left-0 right-0 top-1/2 z-10 h-0.5 -translate-y-1/2 bg-red-500/60" />
        <div
          ref={scrollRef}
          className="h-full overflow-y-auto px-10"
          style={{ transform: mirror ? 'scaleX(-1)' : undefined }}
        >
          <div className="pt-[44vh] pb-[70vh]">
            <p
              className="whitespace-pre-wrap text-center font-semibold"
              style={{ fontSize, lineHeight: 1.45 }}
            >
              {text.trim() || 'Escribe un guion en la página para verlo aquí.'}
            </p>
          </div>
        </div>
      </div>
      <footer className="border-t border-white/10 px-4 py-1.5 text-center text-[11px] text-white/50">
        Espacio: iniciar/pausar · R: reiniciar · +/−: velocidad · M: toma falsa · N: nota · Esc:
        cerrar
      </footer>
    </div>
  );
}
