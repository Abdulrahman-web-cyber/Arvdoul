import { Info } from 'lucide-react';
import { cn } from '../../lib/utils';

export default function LocationProviderNotice({ className = '' }) {
  return (
    <p
      role="note"
      className={cn('mt-1.5 flex items-start gap-1.5 text-[10px] leading-snug text-arv-ink-secondary dark:text-arv-ink-secondary', className)}
    >
      <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span>
        Location search and GPS lookup use OpenStreetMap Nominatim. Your query or coordinates are sent to that service.
      </span>
    </p>
  );
}
