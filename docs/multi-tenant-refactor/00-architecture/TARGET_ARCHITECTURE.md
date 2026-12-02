# Arquitectura objetivo

```mermaid
flowchart LR
  UI[Next.js y selector de empresa] --> API[Express]
  Meta[Meta Webhooks] --> H[Verificación y registro de integración]
  T[Cloud Tasks o polling] --> W[Resolución de trabajo autorizado]
  API --> A[Identidad, membresía, RBAC y plan]
  A --> C[Contexto validado de empresa]
  H --> C
  W --> C
  C --> D[CRM, WhatsApp, campañas, tickets e IA]
  D --> P[(PostgreSQL compartido y RLS)]
  P --> R[Relay durable]
  R --> S[Pub/Sub y Socket.IO con audiencia autorizada]
  S --> UI
  D --> G[Almacenamiento privado]
```

En el monolito, Identidad resuelve al usuario global. Núcleo SaaS determina la empresa, la membresía activa y sus capacidades. Cada repositorio de dominio recibe el cliente Prisma transaccional del contexto validado. Por ejemplo, WhatsApp crea o carga el contacto empresarial y usa una conversación por línea según los invariantes actuales. Los casos con varias empresas se dividen en unidades transaccionales por empresa. La identidad de la línea se deriva del registro técnico, del recurso autorizado o de su relación con la conversación. [Repositorios actuales](../../../backend/src/repositories/README.md) · [Repositorio de conversación](../../../backend/src/repositories/conversation.repository.ts) · [RLS](../05-security/RLS_POLICIES.md)

El commit de un cambio de dominio incluye el evento durable cuando corresponde. Relay y workers se reanudan desde registros mínimos y validan la relación entre trabajo y alcance antes de cargar datos. El navegador puede mantener su identidad al cambiar de empresa, pero crea una generación nueva de caché y suscripciones. Los permisos por línea, si se requieren, se añaden al alcance por empresa y a las reglas actuales de atención. [Transacción realtime](../../../backend/src/services/realtime/realtime-transaction.ts) · [Seguridad](../05-security/TENANT_SECURITY_DESIGN.md) · [Frontend](../03-branding/FRONTEND_INTEGRATION.md)
