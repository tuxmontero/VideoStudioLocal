import type { ReactNode } from 'react';
import { Activity, Cpu, Film, Image, Repeat, Scissors, Sparkles, Video } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const LINKS = [
  { path: '/', label: 'Estado', icon: Activity },
  { path: '/videos', label: 'Biblioteca', icon: Film },
  { path: '/media', label: 'Medios', icon: Image },
  { path: '/record', label: 'Grabar', icon: Video },
  { path: '/projects', label: 'Proyectos', icon: Scissors },
  { path: '/automations', label: 'Auto', icon: Repeat },
  { path: '/ai', label: 'IA', icon: Sparkles },
  { path: '/hardware', label: 'Hardware', icon: Cpu },
] as const;

export function Layout({ path, children }: { path: string; children: ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-border/60 bg-background/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-6 py-3">
          <a href="#/" className="text-sm font-semibold tracking-tight">
            Video Studio
          </a>
          <nav aria-label="Secciones" className="flex flex-wrap gap-1">
            {LINKS.map(({ path: target, label, icon: Icon }) => (
              <a
                key={target}
                href={`#${target}`}
                aria-current={
                  path === target || (target === '/projects' && path.startsWith('/projects/'))
                    ? 'page'
                    : undefined
                }
                className={cn(
                  buttonVariants({
                    variant:
                      path === target || (target === '/projects' && path.startsWith('/projects/'))
                        ? 'secondary'
                        : 'ghost',
                    size: 'sm',
                  }),
                )}
              >
                <Icon className="h-4 w-4" />
                {label}
              </a>
            ))}
          </nav>
          <span className="ml-auto hidden text-xs text-muted-foreground sm:inline">
            instancia local
          </span>
        </div>
      </header>
      {children}
    </div>
  );
}