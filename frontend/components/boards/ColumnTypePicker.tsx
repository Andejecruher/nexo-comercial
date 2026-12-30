'use client';

import { CalendarDays, Check, CircleDot, Hash, Link2, Type } from 'lucide-react';
import { Field, FieldLabel } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { ColumnType } from '@/lib/boards/api';

const columnTypeOptions: {
  value: ColumnType;
  label: string;
  description: string;
  icon: typeof Type;
}[] = [
  { value: 'text', label: 'Texto', description: 'Nombres y notas', icon: Type },
  { value: 'number', label: 'Número', description: 'Cantidades o importes', icon: Hash },
  { value: 'date', label: 'Fecha', description: 'Día de vencimiento o evento', icon: CalendarDays },
  { value: 'boolean', label: 'Casilla', description: 'Sí o no', icon: Check },
  { value: 'status', label: 'Estado', description: 'Opciones con color', icon: CircleDot },
  {
    value: 'relation',
    label: 'Relación',
    description: 'Vincular producto o contacto',
    icon: Link2,
  },
];

export function ColumnTypePicker({
  value,
  onValueChange,
}: {
  value: ColumnType;
  onValueChange: (value: ColumnType) => void;
}) {
  return (
    <Field>
      <FieldLabel id="column-type-label">Tipo de columna</FieldLabel>
      <RadioGroup
        aria-labelledby="column-type-label"
        value={value}
        onValueChange={(next) => onValueChange(next as ColumnType)}
        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
      >
        {columnTypeOptions.map(({ value: type, label, description, icon: Icon }) => {
          const id = `column-type-${type}`;
          return (
            <Label
              key={type}
              htmlFor={id}
              className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${
                value === type ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50'
              }`}
            >
              <RadioGroupItem id={id} value={type} className="mt-0.5" />
              <span aria-hidden="true" className="mt-0.5 text-muted-foreground">
                <Icon className="size-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{label}</span>
                <span className="block text-xs leading-relaxed text-muted-foreground">
                  {description}
                </span>
              </span>
            </Label>
          );
        })}
      </RadioGroup>
    </Field>
  );
}
