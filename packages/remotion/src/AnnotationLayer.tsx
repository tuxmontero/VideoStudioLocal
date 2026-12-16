import type { FC } from 'react';
import type { AnnotationConfig } from '@videostudio/shared';

export interface AnnotationShapeProps {
  id: string;
  config: AnnotationConfig;
}

/** Dibuja una anotación vectorial en el sistema 1080×1920. */
export const AnnotationShape: FC<AnnotationShapeProps> = ({ id, config }) => {
  const { geometry, shape, color, strokeWidth, fillOpacity } = config;
  const x1 = geometry.x1 * 1080;
  const y1 = geometry.y1 * 1920;
  const x2 = geometry.x2 * 1080;
  const y2 = geometry.y2 * 1920;
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const width = Math.max(1, Math.abs(x2 - x1));
  const height = Math.max(1, Math.abs(y2 - y1));
  const markerId = `arrowhead-${id}`;

  return (
    <svg
      viewBox="0 0 1080 1920"
      width="100%"
      height="100%"
      style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
    >
      {shape === 'arrow' ? (
        <>
          <defs>
            <marker
              id={markerId}
              markerWidth="5"
              markerHeight="5"
              refX="4"
              refY="2.5"
              orient="auto"
            >
              <path d="M0,0 L5,2.5 L0,5 Z" fill={color} />
            </marker>
          </defs>
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            markerEnd={`url(#${markerId})`}
          />
        </>
      ) : null}
      {shape === 'circle' ? (
        <ellipse
          cx={(x1 + x2) / 2}
          cy={(y1 + y2) / 2}
          rx={width / 2}
          ry={height / 2}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={color}
          strokeWidth={strokeWidth}
        />
      ) : null}
      {shape === 'rectangle' ? (
        <rect
          x={left}
          y={top}
          width={width}
          height={height}
          rx={18}
          fill={color}
          fillOpacity={fillOpacity}
          stroke={color}
          strokeWidth={strokeWidth}
        />
      ) : null}
      {shape === 'underline' ? (
        <line
          x1={left}
          y1={Math.max(y1, y2)}
          x2={left + width}
          y2={Math.max(y1, y2)}
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
        />
      ) : null}
      {shape === 'highlight' ? (
        <rect
          x={left}
          y={top}
          width={width}
          height={height}
          rx={10}
          fill={color}
          fillOpacity={Math.max(fillOpacity, 0.15)}
        />
      ) : null}
    </svg>
  );
};
