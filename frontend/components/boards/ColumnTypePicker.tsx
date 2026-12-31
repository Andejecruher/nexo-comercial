'use client';
import { typeLabels, type ColumnType } from '@/lib/boards/api';
import { Label } from '@/components/ui/label';

export function ColumnTypePicker({
  value,
  onValueChange,
  disabled = false,
}: {
  value: ColumnType;
  onValueChange: (value: ColumnType) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor="column-type">Tipo de campo</Label>
      <select
        id="column-type"
        disabled={disabled}
        value={value}
        onChange={(event) => onValueChange(event.target.value as ColumnType)}
        className="h-10 w-full rounded-md border bg-background px-3 text-sm"
      >
        {(Object.keys(typeLabels) as ColumnType[]).map((type) => (
          <option key={type} value={type}>
            {typeLabels[type]}
          </option>
        ))}
      </select>
      {disabled && (
        <p className="text-xs text-muted-foreground">
          El tipo y la clave no se pueden cambiar después de crear el campo.
        </p>
      )}
    </div>
  );
}
