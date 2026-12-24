'use client';

import { PostalAddressLookup } from '@/components/shared/catalogs/PostalAddressLookup';
import { Button } from '@/components/ui/button';
import type { GeoAddressValue } from '@/lib/shared/geo-api';
import { useState } from 'react';

export type PostalArea = {
  kind: 'codigoPostal' | 'asentamientoId';
  id: string;
  label: string;
};

export function PostalAreaPicker({
  onSelect,
  disabled = false,
  layout,
}: {
  onSelect: (area: PostalArea) => void;
  disabled?: boolean;
  layout?: 'filter';
}) {
  const [draft, setDraft] = useState<GeoAddressValue | null>(null);
  const codigoPostal = draft?.codigoPostal ?? '';
  const asentamientoId = draft?.asentamientoId;
  return (
    <div className="min-w-0 space-y-3">
      <PostalAddressLookup value={draft} onChange={setDraft} disabled={disabled} layout={layout} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !/^[0-9]{5}$/.test(codigoPostal)}
          onClick={() => onSelect({ kind: 'codigoPostal', id: codigoPostal, label: codigoPostal })}
        >
          Por código postal
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !asentamientoId}
          onClick={() => {
            if (asentamientoId && draft) {
              onSelect({ kind: 'asentamientoId', id: asentamientoId, label: draft.colonia });
            }
          }}
        >
          Por colonia
        </Button>
      </div>
    </div>
  );
}
