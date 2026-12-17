import React from 'react';

const SkeletonBar: React.FC<{ className: string }> = ({ className }) => (
  <span className={`block rounded ${className}`} style={{ backgroundColor: 'var(--theme-border)' }} />
);

/** Placeholder message rows while messages load (a channel's first page, a thread's replies). */
export const MessageRowsSkeleton: React.FC<{ rows: number }> = ({ rows }) => (
  <div className="space-y-4 animate-pulse" aria-hidden="true">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="flex gap-3 p-2">
        <SkeletonBar className="w-8 h-8 rounded-lg shrink-0" />
        <div className="flex-1 space-y-2 pt-0.5">
          <SkeletonBar className="h-3 w-28" />
          <SkeletonBar className={`h-3 ${i % 2 ? 'w-1/2' : 'w-4/5'}`} />
        </div>
      </div>
    ))}
  </div>
);
