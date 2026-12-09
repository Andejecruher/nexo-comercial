import { useEffect, useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { currencies, zones, slugify, slugSchema, type Values } from '@/lib/registro/model';
import { tenantService } from '@/lib/registro/service';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

type SlugCheck = { slug: string; text: string; available?: boolean };

const fields = [
  {
    key: 'name',
    label: 'Nombre comercial',
    type: 'text',
    autoComplete: 'organization',
  },
  {
    key: 'slug',
    label: 'Identificador único',
    type: 'text',
    autoComplete: 'off',
    hint: 'Se usa en la dirección de tu espacio. Solo minúsculas, números y guiones.',
  },
  {
    key: 'ownerFullName',
    label: 'Nombre completo del propietario',
    type: 'text',
    autoComplete: 'name',
  },
  {
    key: 'contactEmail',
    label: 'Correo electrónico del propietario',
    type: 'email',
    autoComplete: 'email',
    hint: 'Crearemos la cuenta del propietario con este correo y enviaremos allí la invitación de activación.',
  },
  {
    key: 'contactPhone',
    label: 'Teléfono de contacto (opcional)',
    type: 'tel',
    autoComplete: 'tel',
  },
] as const;

export function TenantCompanyForm() {
  const {
    register,
    setValue,
    watch,
    formState: { errors, dirtyFields },
  } = useFormContext<Values>();
  const slug = watch('slug');
  const [result, setResult] = useState<SlugCheck>();

  useEffect(() => {
    if (!slugSchema.safeParse(slug).success) {
      setResult(undefined);
      return;
    }

    let active = true;
    setResult({ slug, text: 'Comprobando disponibilidad…' });

    const timer = setTimeout(() => {
      void tenantService
        .checkSlug(slug)
        .then((available) => {
          if (!active) return;
          setResult({
            slug,
            available,
            text: available
              ? tenantService.demo
                ? 'Disponible en la demostración; no se verificó con el servidor.'
                : 'Identificador disponible.'
              : 'Este identificador está reservado o en uso.',
          });
        })
        .catch(() => {
          if (!active) return;
          setResult({
            slug,
            text: 'No se pudo comprobar el identificador. Reintentaremos al continuar.',
          });
        });
    }, 450);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [slug]);

  return (
    <>
      <h2>Información de la empresa</h2>
      {fields.map((field) => {
        const { key } = field;
        const error = errors[key];
        const hint = 'hint' in field ? field.hint : undefined;
        const describedBy = [hint ? `${key}-hint` : '', error ? `${key}-error` : '']
          .filter(Boolean)
          .join(' ');

        return (
          <Field className="nx-field" key={key} data-invalid={!!error}>
            <FieldLabel htmlFor={key}>{field.label}</FieldLabel>
            <Input
              id={key}
              type={field.type}
              autoComplete={field.autoComplete}
              aria-invalid={!!error}
              aria-describedby={describedBy || undefined}
              {...register(key, {
                onChange:
                  key === 'name'
                    ? (event) => {
                        if (!dirtyFields.slug) setValue('slug', slugify(event.target.value));
                      }
                    : undefined,
              })}
            />
            {hint && (
              <small id={`${key}-hint`} className="nx-hint">
                {hint}
              </small>
            )}
            {key === 'slug' && result?.slug === slug && (
              <small
                role="status"
                aria-live="polite"
                data-available={result.available === undefined ? undefined : result.available}
              >
                {result.text}
              </small>
            )}
            {error && (
              <small role="alert" id={`${key}-error`} className="nx-error">
                {error.message}
              </small>
            )}
          </Field>
        );
      })}
      {(
        [
          ['timezone', 'Zona horaria', zones],
          ['currency', 'Moneda', currencies],
        ] as const
      ).map(([key, label, options]) => (
        <label key={key} className="nx-field">
          {label}
          <select {...register(key)}>
            {options.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
      ))}
    </>
  );
}
