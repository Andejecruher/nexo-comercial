import { useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { currencies, zones, slugify, slugSchema, type Values } from '@/lib/registro/model';
import { tenantService } from '@/lib/registro/service';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
export function TenantCompanyForm() {
  const {
    register,
    setValue,
    getValues,
    formState: { errors, dirtyFields },
  } = useFormContext<Values>();
  const [result, setResult] = useState<{ slug: string; text: string }>();
  async function check(slug: string) {
    if (!slugSchema.safeParse(slug).success) return;
    setResult({ slug, text: 'Comprobando…' });
    try {
      const available = await tenantService.checkSlug(slug);
      setResult({
        slug,
        text: available
          ? tenantService.demo
            ? 'Disponible en la demostración; no se ha verificado con el servidor.'
            : 'Identificador disponible.'
          : 'Este identificador está reservado o en uso.',
      });
    } catch {
      setResult({ slug, text: 'No se pudo comprobar. Reintenta al continuar.' });
    }
  }
  return (
    <>
      <h2>Información de la empresa</h2>
      {(
        [
          ['name', 'Nombre comercial', 'text'],
          ['slug', 'Identificador único', 'text'],
          ['contactEmail', 'Correo electrónico de contacto', 'email'],
          ['contactPhone', 'Teléfono de contacto (opcional)', 'tel'],
        ] as const
      ).map(([key, label, type]) => (
        <Field className="nx-field" key={key} data-invalid={!!errors[key]}>
          <FieldLabel htmlFor={key}>{label}</FieldLabel>
          <Input
            id={key}
            type={type}
            aria-invalid={!!errors[key]}
            aria-describedby={errors[key] ? key + '-error' : undefined}
            {...register(key, {
              onChange:
                key === 'name'
                  ? (e) => {
                      if (!dirtyFields.slug) setValue('slug', slugify(e.target.value));
                    }
                  : undefined,
              onBlur: key === 'slug' ? (e) => void check(e.target.value) : undefined,
            })}
          />
          {key === 'slug' && result?.slug === getValues('slug') && (
            <small role="status">{result?.text}</small>
          )}
          {errors[key] && (
            <small role="alert" id={key + '-error'} className="nx-error">
              {errors[key]?.message}
            </small>
          )}
        </Field>
      ))}
      {(
        [
          ['timezone', 'Zona horaria', zones],
          ['currency', 'Moneda', currencies],
        ] as const
      ).map(([key, label, options]) => (
        <label key={key} className="nx-field">
          {label}
          <select {...register(key)}>
            {options.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </label>
      ))}
    </>
  );
}
