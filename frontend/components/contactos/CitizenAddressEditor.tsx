'use client';

import { Button } from '@/components/ui/button';
import { PostalAddressLookup } from '@/components/shared/catalogs/PostalAddressLookup';
import type { GeoAddressValue } from '@/lib/shared/geo-api';
import type { Citizen, UpdateCitizenPayload } from '@/lib/shared/citizens-api';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

interface CitizenAddressEditorProps {
  citizen: Citizen;
  onSave: (payload: UpdateCitizenPayload) => Promise<boolean>;
}

function toAddress(citizen: Citizen): GeoAddressValue {
  return {
    asentamientoId: citizen.asentamientoId ?? null,
    codigoPostal: citizen.codigoPostal ?? '',
    estado: citizen.estado ?? '',
    municipio: citizen.municipio ?? '',
    colonia: citizen.colonia ?? '',
  };
}

export function CitizenAddressEditor({ citizen, onSave }: CitizenAddressEditorProps) {
  const [address, setAddress] = useState<GeoAddressValue>(() => toAddress(citizen));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAddress({
      asentamientoId: citizen.asentamientoId ?? null,
      codigoPostal: citizen.codigoPostal ?? '',
      estado: citizen.estado ?? '',
      municipio: citizen.municipio ?? '',
      colonia: citizen.colonia ?? '',
    });
  }, [
    citizen.asentamientoId,
    citizen.codigoPostal,
    citizen.estado,
    citizen.municipio,
    citizen.colonia,
  ]);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    const ok = await onSave({
      asentamientoId: address.asentamientoId,
      codigoPostal: address.codigoPostal || undefined,
      estado: address.estado || undefined,
      municipio: address.municipio || undefined,
      colonia: address.colonia || undefined,
    });
    setBusy(false);
    if (ok) toast.success('Dirección actualizada');
  };

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 shadow-sm md:p-5">
      <h2 className="text-base font-black text-foreground">Dirección (SEPOMEX)</h2>
      <PostalAddressLookup value={address} onChange={setAddress} />
      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={busy} onClick={() => void save()}>
          {busy ? 'Guardando…' : 'Guardar dirección'}
        </Button>
      </div>
    </section>
  );
}
