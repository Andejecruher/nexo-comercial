import { useRef, useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { UploadCloud } from 'lucide-react';
import { toast } from 'sonner';
import { relativeLuminance } from '@/components/shared/tenant-branding-provider';
import { defaults, hex, type Values } from '@/lib/registro/model';
export function TenantLogoUpload({ logo, onLogo }: { logo?: File; onLogo: (file?: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  async function select(f?: File) {
    if (!f) return;
    let msg = '';
    if (
      !['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp'].includes(f.type) ||
      f.size > 2097152
    )
      msg = 'Selecciona un PNG, JPEG, SVG o WebP de hasta 2 MB.';
    else {
      try {
        const bitmap = await createImageBitmap(f);
        bitmap.close();
      } catch {
        msg = 'No se pudo leer la imagen.';
      }
    }
    setError(msg);
    if (msg) {
      toast.error(msg);
      return;
    }
    onLogo(f);
  }
  return (
    <div>
      <div
        className="nx-upload"
        onDrop={(e) => {
          e.preventDefault();
          void select(e.dataTransfer.files[0]);
        }}
        onDragOver={(e) => e.preventDefault()}
      >
        <UploadCloud />
        <button type="button" onClick={() => input.current?.click()}>
          {logo ? 'Reemplazar logotipo' : 'Seleccionar logotipo'}
        </button>
        <small>O arrastra un PNG, JPEG, SVG o WebP · Máx. 2 MB</small>
        <input
          aria-label="Archivo de logotipo"
          hidden
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/svg+xml,image/webp"
          onChange={(e) => {
            void select(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {logo && (
        <button type="button" className="nx-ghost" onClick={() => onLogo(undefined)}>
          Eliminar {logo.name}
        </button>
      )}
      {error && (
        <p role="alert" className="nx-error">
          {error}
        </p>
      )}
    </div>
  );
}
export function TenantColorPicker({
  field,
  label,
}: {
  field: 'primaryColor' | 'secondaryColor';
  label: string;
}) {
  const {
    register,
    watch,
    setValue,
    formState: { errors },
  } = useFormContext<Values>();
  const v = watch(field);
  return (
    <div className="nx-field">
      <label htmlFor={field}>{label}</label>
      <div className="nx-pair">
        <input
          style={{ width: 54 }}
          type="color"
          aria-label={'Selector de ' + label}
          value={hex.safeParse(v).success ? v : defaults[field]}
          onChange={(e) => setValue(field, e.target.value, { shouldValidate: true })}
        />
        <input id={field} maxLength={7} {...register(field)} aria-invalid={!!errors[field]} />
      </div>
      {errors[field] && (
        <small role="alert" className="nx-error">
          {errors[field]?.message}
        </small>
      )}
    </div>
  );
}
export function TenantBrandingForm(props: Parameters<typeof TenantLogoUpload>[0]) {
  const { watch, setValue } = useFormContext<Values>();
  const [p, s] = watch(['primaryColor', 'secondaryColor']);
  function palette(a: string, b: string) {
    setValue('primaryColor', a, { shouldValidate: true });
    setValue('secondaryColor', b, { shouldValidate: true });
  }
  const lum = [relativeLuminance(p), relativeLuminance(s)].sort((a, b) => b - a);
  return (
    <>
      <h2>Identidad visual</h2>
      <TenantLogoUpload {...props} />
      <div className="nx-palettes">
        {[
          ['Océano', '#2563eb', '#0f172a'],
          ['Bosque', '#64eac3', '#143a36'],
          ['Cobre', '#ebae78', '#422922'],
        ].map(([name, a, b]) => (
          <button type="button" key={name} onClick={() => palette(a, b)}>
            <i style={{ background: a }} />
            {name}
          </button>
        ))}
      </div>
      <TenantColorPicker field="primaryColor" label="Color primario" />
      <TenantColorPicker field="secondaryColor" label="Color secundario" />
      {(lum[0] + 0.05) / (lum[1] + 0.05) < 3 && (
        <p role="status">
          Los colores son similares. Aumenta el contraste para distinguir la navegación activa.
        </p>
      )}
      <button
        type="button"
        className="nx-ghost"
        onClick={() => palette(defaults.primaryColor, defaults.secondaryColor)}
      >
        Restablecer colores
      </button>
    </>
  );
}
