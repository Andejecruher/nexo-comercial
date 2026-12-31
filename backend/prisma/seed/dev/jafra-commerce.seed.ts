import { createHash } from 'node:crypto';
import { Prisma, type BoardColumnType, type OrderStatus } from '@prisma/client';
import { runWithTenant } from '../../../src/database/tenant-context';
import type { SeedTenant } from '../core/tenant.seed';
import type { SeedPrisma } from '../shared/utils';

/** Identidad estable por tenant: ningún fixture comparte UUIDs entre empresas. */
export function jafraSeedId(tenantId: string, key: string): string {
  const hex = createHash('sha256').update(`${tenantId}:jafra-demo:${key}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const JAFRA_PRODUCTS = [
  {
    sku: 'JAF-ROY-SUERO',
    name: 'Jafra Royal Revitalize Suero Facial',
    price: '899.00',
    opening: 15,
    description: 'Suero facial de uso diario. Datos y precios ilustrativos para la empresa demo.',
    customFields: {
      linea: 'Royal',
      categoria: 'Cuidado Facial',
      tipo_piel: 'madura',
      contenido: '30 ml',
    },
  },
  {
    sku: 'JAF-ROY-LIMPIA',
    name: 'Jafra Royal Jelly Leche Limpiadora',
    price: '459.00',
    opening: 12,
    customFields: {
      linea: 'Royal',
      categoria: 'Cuidado Facial',
      tipo_piel: 'seca',
      contenido: '125 ml',
    },
  },
  {
    sku: 'JAF-ALM-CREMA',
    name: 'Crema Facial Humectante Royal Almond',
    price: '349.00',
    opening: 2,
    customFields: {
      linea: 'Royal',
      categoria: 'Cuidado Facial',
      tipo_piel: 'seca',
      contenido: '50 ml',
    },
  },
  {
    sku: 'JAF-DN-SEXY',
    name: 'Double Nature Sexy',
    price: '599.00',
    opening: 20,
    customFields: {
      linea: 'Fragancias',
      familia_olfativa: 'oriental floral',
      genero: 'femenino',
      contenido: '50 ml',
    },
  },
  {
    sku: 'JAF-DN-CRAZY',
    name: 'Double Nature Crazy',
    price: '599.00',
    opening: 0,
    customFields: {
      linea: 'Fragancias',
      familia_olfativa: 'frutal floral',
      genero: 'femenino',
      contenido: '50 ml',
    },
  },
  {
    sku: 'JAF-NAV-HOMME',
    name: 'Navîgo Homme',
    price: '679.00',
    opening: 10,
    customFields: {
      linea: 'Fragancias',
      familia_olfativa: 'acuática amaderada',
      genero: 'masculino',
      contenido: '100 ml',
    },
  },
  {
    sku: 'JAF-JF9-BLACK',
    name: 'JF9 Black',
    price: '749.00',
    opening: 8,
    customFields: {
      linea: 'Fragancias',
      familia_olfativa: 'amaderada especiada',
      genero: 'masculino',
      contenido: '100 ml',
    },
  },
  {
    sku: 'JAF-TM-BEBE',
    name: 'Tender Moments Colonia Bebé',
    price: '299.00',
    opening: 14,
    customFields: {
      linea: 'Fragancias',
      familia_olfativa: 'suave floral',
      genero: 'bebé',
      contenido: '100 ml',
    },
  },
  {
    sku: 'JAF-ROY-LABIAL',
    name: 'Labial Royal Luxury',
    price: '249.00',
    opening: 25,
    customFields: {
      linea: 'Royal',
      categoria: 'Maquillaje',
      tono: 'rosa natural',
      contenido: '4 g',
    },
  },
  {
    sku: 'JAF-ALM-ACEITE',
    name: 'Aceite Corporal Royal Almond',
    price: '399.00',
    opening: 16,
    customFields: {
      linea: 'Royal Almond',
      categoria: 'Corporal',
      tipo_piel: 'seca',
      contenido: '250 ml',
    },
  },
  {
    sku: 'JAF-SRV-FACIAL',
    name: 'Sesión de Diagnóstico Facial Personalizado',
    price: '0.00',
    opening: 0,
    trackInventory: false,
    customFields: {
      linea: 'Asesoría',
      categoria: 'Servicio',
      tipo_piel: 'todas',
      duracion: '30 minutos',
    },
  },
] as const;

export const JAFRA_CONTACTS = [
  {
    name: 'María Fernanda López',
    email: 'maria.fernanda@example.test',
    phone: '+525500009001',
    customFields: {
      tipo_cliente: 'VIP',
      preferencia: 'Royal',
      tipo_piel: 'madura',
      canal: 'WhatsApp',
    },
  },
  {
    name: 'Sofía Ramírez',
    email: 'sofia.ramirez@example.test',
    phone: '+525500009002',
    customFields: {
      tipo_cliente: 'frecuente',
      preferencia: 'fragancias florales',
      tipo_piel: 'mixta',
      canal: 'WhatsApp',
    },
  },
  {
    name: 'Carlos Méndez',
    email: 'carlos.mendez@example.test',
    phone: '+525500009003',
    customFields: {
      tipo_cliente: 'nuevo',
      preferencia: 'fragancias amaderadas',
      tipo_piel: 'normal',
      canal: 'Instagram',
    },
  },
  {
    name: 'Valeria Torres',
    email: 'valeria.torres@example.test',
    phone: '+525500009004',
    customFields: {
      tipo_cliente: 'frecuente',
      preferencia: 'maquillaje',
      tipo_piel: 'seca',
      canal: 'WhatsApp',
    },
  },
] as const;

/** Fixtures comerciales coherentes, atómicos y repetibles; nunca se usan en producción. */
export async function seedJafraCommerce(prisma: SeedPrisma, tenant: SeedTenant): Promise<void> {
  if (process.env.NODE_ENV === 'production')
    throw new Error('Refusing Jafra demo seed in production.');
  await runWithTenant(tenant.id, () =>
    prisma.$transaction(
      async (tx) => {
        const tenantId = tenant.id;
        const id = (key: string) => jafraSeedId(tenantId, key);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`jafra:seed:${tenantId}`}, 0))`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}::text, 77))`;
        const owner = await tx.tenant.findUniqueOrThrow({
          where: { id: tenantId },
          select: { ownerId: true },
        });
        const member = owner.ownerId
          ? await tx.tenantMembership.findFirst({
              where: {
                tenantId,
                userId: owner.ownerId,
                status: 'active',
                user: { isActive: true },
              },
              select: { userId: true },
            })
          : undefined;
        if (!member) throw new Error('Jafra demo seed requires an active tenant owner membership.');
        const actor = member.userId;
        const productIds = new Map<string, string>();
        for (const product of JAFRA_PRODUCTS) {
          const data = {
            name: product.name,
            price: product.price,
            description:
              'description' in product
                ? product.description
                : 'Producto ilustrativo de la empresa demo Jafra.',
            trackInventory: !('trackInventory' in product) || product.trackInventory,
            customFields: product.customFields,
          };
          const row = await tx.product.upsert({
            where: { tenantId_sku: { tenantId, sku: product.sku } },
            update: data,
            create: { ...data, id: id(product.sku), tenantId, sku: product.sku },
            select: { id: true },
          });
          productIds.set(product.sku, row.id);
          if (product.opening > 0) {
            const movement = {
              tenantId,
              productId: row.id,
              delta: product.opening,
              reason: 'restock' as const,
              createdBy: actor,
              notes: `JAFRA-DEMO: inventario inicial ${product.sku}`,
            };
            await tx.stockMovement.upsert({
              where: { id: id(`opening:${product.sku}`), tenantId },
              update: {},
              create: { ...movement, id: id(`opening:${product.sku}`) },
            });
          }
        }
        const contacts: string[] = [];
        for (const contact of JAFRA_CONTACTS) {
          const existing = await tx.contact.findFirst({
            where: {
              tenantId,
              deletedAt: null,
              email: { equals: contact.email, mode: 'insensitive' },
            },
            select: { id: true },
          });
          const row = await tx.contact.upsert({
            where: { id: existing?.id ?? id(contact.email), tenantId },
            update: contact,
            create: { ...contact, tenantId, id: id(contact.email) },
            select: { id: true },
          });
          contacts.push(row.id);
        }
        const orders: {
          key: string;
          contact: number;
          status: OrderStatus;
          lines: [string, number][];
        }[] = [
          {
            key: 'JAFRA-DEMO-001',
            contact: 1,
            status: 'paid',
            lines: [
              ['JAF-DN-SEXY', 1],
              ['JAF-ROY-LABIAL', 1],
            ],
          },
          { key: 'JAFRA-DEMO-002', contact: 0, status: 'pending', lines: [['JAF-ROY-SUERO', 1]] },
          { key: 'JAFRA-DEMO-003', contact: 2, status: 'cancelled', lines: [['JAF-NAV-HOMME', 1]] },
        ];
        for (const [index, order] of orders.entries()) {
          const subtotal = order.lines.reduce((sum, [sku, quantity]) => {
            const product = JAFRA_PRODUCTS.find((p) => p.sku === sku)!;
            return sum.plus(new Prisma.Decimal(product.price).mul(quantity));
          }, new Prisma.Decimal(0));
          const orderId = id(order.key);
          const data = {
            contactId: contacts[order.contact],
            status: order.status,
            subtotal,
            total: subtotal,
            tax: '0.00',
            notes: order.key,
            createdAt: new Date(`2026-12-${20 + index}T16:00:00.000Z`),
          };
          await tx.order.upsert({
            where: { id: orderId, tenantId },
            update: data,
            create: { ...data, tenantId, id: orderId },
          });
          for (const [sku, quantity] of order.lines) {
            const product = JAFRA_PRODUCTS.find((p) => p.sku === sku)!;
            const productId = productIds.get(sku)!;
            const line = {
              quantity,
              unitPrice: product.price,
              lineTotal: new Prisma.Decimal(product.price).mul(quantity),
            };
            await tx.orderItem.upsert({
              where: { tenantId_orderId_productId: { tenantId, orderId, productId } },
              update: line,
              create: { ...line, tenantId, orderId, productId },
            });
            for (const reason of order.status === 'cancelled'
              ? (['sale', 'cancellation'] as const)
              : (['sale'] as const)) {
              const movementId = id(`${order.key}:${sku}:${reason}`);
              await tx.stockMovement.upsert({
                where: { id: movementId, tenantId },
                update: {},
                create: {
                  id: movementId,
                  tenantId,
                  orderId,
                  productId,
                  delta: reason === 'sale' ? -quantity : quantity,
                  reason,
                  createdBy: actor,
                  notes: order.key,
                },
              });
            }
          }
        }
        // Se respeta cualquier movimiento posterior: el stock siempre coincide con todo el libro activo.
        for (const productId of productIds.values()) {
          const ledger = await tx.stockMovement.aggregate({
            where: { tenantId, productId, deletedAt: null },
            _sum: { delta: true },
          });
          await tx.product.update({
            where: { id: productId, tenantId },
            data: { stock: ledger._sum.delta ?? 0 },
          });
        }
        const board = await tx.board.upsert({
          where: { id: id('campaign-board'), tenantId },
          update: { name: 'Campañas y Seguimiento Jafra' },
          create: {
            id: id('campaign-board'),
            tenantId,
            name: 'Campañas y Seguimiento Jafra',
            description: 'Campañas demo vinculadas al inventario y a clientes reales del tenant.',
          },
        });
        const channels = await tx.board.upsert({
          where: { id: id('commercial-channels-board'), tenantId },
          update: {},
          create: {
            id: id('commercial-channels-board'),
            tenantId,
            name: 'Canales comerciales Jafra',
          },
        });
        for (const demo of [board, channels]) {
          if (!(await tx.boardView.count({ where: { tenantId, boardId: demo.id } }))) {
            await tx.boardView.create({
              data: {
                id: id(`view:${demo.id}`),
                tenantId,
                boardId: demo.id,
                name: 'Vista general',
                isDefault: true,
              },
            });
          }
        }
        const channelField = await tx.boardColumn.upsert({
          where: { id: id('channel:label'), tenantId },
          update: {},
          create: {
            id: id('channel:label'),
            tenantId,
            boardId: channels.id,
            key: 'canal',
            name: 'Canal',
            type: 'string',
          },
        });
        const channelNames = ['WhatsApp', 'Catálogo', 'Seguimiento personal'];
        for (const [position, title] of channelNames.entries()) {
          const data = { title, position, values: { [channelField.key]: title } };
          await tx.boardItem.upsert({
            where: { id: id(`channel:${position}`), tenantId },
            update: data,
            create: { ...data, id: id(`channel:${position}`), tenantId, boardId: channels.id },
          });
        }
        const columns: {
          key: string;
          name: string;
          type: BoardColumnType;
          config: Prisma.InputJsonValue;
        }[] = [
          {
            key: 'status',
            name: 'Estado',
            type: 'enum',
            config: {
              options: ['Planeada', 'Activa', 'Cerrada'].map((label, order) => ({
                id: 'opcion-' + (order + 1),
                label,
                order,
                color: '#64748b',
              })),
            },
          },
          { key: 'budget', name: 'Presupuesto', type: 'number', config: {} },
          { key: 'launch', name: 'Fecha de lanzamiento', type: 'date', config: {} },
          {
            key: 'product',
            name: 'Producto destacado',
            type: 'product_single',
            config: {},
          },
          {
            key: 'contact',
            name: 'Cliente objetivo / VIP',
            type: 'contact_single',
            config: {},
          },
          {
            key: 'channel',
            name: 'Canal comercial',
            type: 'relation_single',
            config: { toBoardId: channels.id, displayFieldId: channelField.id },
          },
        ];
        const fieldKeys: Record<string, string> = {};
        for (const [position, column] of columns.entries()) {
          const { key, ...data } = column;
          const field = await tx.boardColumn.upsert({
            where: { id: id(`column:${key}`), tenantId },
            update: { ...data, position },
            create: {
              ...data,
              key,
              position,
              id: id(`column:${key}`),
              tenantId,
              boardId: board.id,
            },
          });
          fieldKeys[key] = field.key;
        }
        const campaigns = [
          {
            title: 'Promo Línea Royal',
            sku: 'JAF-ROY-SUERO',
            contact: 0,
            status: 'Activa',
            budget: 2500,
          },
          {
            title: 'Campaña Fragancias Double Nature',
            sku: 'JAF-DN-SEXY',
            contact: 1,
            status: 'Planeada',
            budget: 1800,
          },
          {
            title: 'Seguimiento Clientes Frecuentes',
            sku: 'JAF-ROY-LABIAL',
            contact: 3,
            status: 'Cerrada',
            budget: 600,
          },
        ];
        for (const [position, campaign] of campaigns.entries()) {
          const data = {
            title: campaign.title,
            position,
            values: {
              [fieldKeys.status]:
                'opcion-' + (['Planeada', 'Activa', 'Cerrada'].indexOf(campaign.status) + 1),
              [fieldKeys.budget]: campaign.budget,
              [fieldKeys.launch]: `2026-12-${10 + position}T00:00:00.000Z`,
              [fieldKeys.channel]: id(`channel:${position}`),
              [fieldKeys.product]: productIds.get(campaign.sku)!,
              [fieldKeys.contact]: contacts[campaign.contact],
            },
          };
          await tx.boardItem.upsert({
            where: { id: id(`campaign:${position}`), tenantId },
            update: data,
            create: { ...data, id: id(`campaign:${position}`), tenantId, boardId: board.id },
          });
        }
      },
      { timeout: 30000 },
    ),
  );
}
