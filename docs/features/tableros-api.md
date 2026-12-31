# API de Tableros

La colección está en `/api/v1/commerce/boards`. Las rutas de un tablero añaden `/:boardId`. Las respuestas JSON correctas usan `{ success: true, data }`. Las celdas se leen y escriben en `values` usando la `key` inmutable de cada campo. Los filtros, el orden y las propiedades visibles usan el UUID del campo.

## Tableros, campos y registros

| Método y ruta dentro de `/api/v1/commerce/boards` | Operación |
| --- | --- |
| `GET /` | Lista tableros visibles. Acepta `q`, `offset` y `limit`. |
| `POST /` | Crea un tablero con `name` y los ajustes opcionales `description`, `icon`, `visibility`, `sharedUserIds`, `sharedRoles`, `rowLevelSecurityEnabled` y `defaultSort`. |
| `GET /:boardId` | Devuelve `{ board, columns }`. |
| `PATCH /:boardId`, `DELETE /:boardId` | Edita o archiva el tablero. |
| `POST /:boardId/restore` | Restaura un tablero archivado dentro de su periodo de retención. |
| `POST /:boardId/columns` | Crea un campo con `name`, `type`, `config`, `position`, `isRequired`, `isConfidential` y `defaultValue`. El servidor asigna `key`. |
| `PATCH /:boardId/columns/:columnId`, `DELETE /:boardId/columns/:columnId` | Edita la configuración o retira el campo. `key` y `type` son inmutables. |
| `PATCH /:boardId/columns/reorder` | Recibe `columnIds` y `expectedRevision` del esquema. |
| `POST /:boardId/items`, `POST /:boardId/items/bulk` | Crea un registro o un lote. |
| `GET /:boardId/items/:itemId`, `PATCH /:boardId/items/:itemId`, `DELETE /:boardId/items/:itemId` | Consulta, edita o elimina un registro. El PATCH requiere `expectedRevision`. |
| `POST /:boardId/items/:itemId/relations/:columnId` | Agrega o retira un vínculo entre registros con control de revisión. |

Tipos de campo admitidos: `string`, `number`, `boolean`, `date`, `enum`, `enum_multi`, `relation_single`, `relation_multi`, `contact_single`, `contact_multi`, `product_single`, `product_multi`, `lookup` y `files`. `lookup` es de solo lectura. Los archivos se adjuntan a un registro existente. Un tablero no visible para el actor responde `404`. El servidor valida los permisos sobre los cambios de esquema y aplica el alcance de filas cuando está habilitado.

## Consultar registros

Envía `POST /items/search` con los controles de la vista activa.

```json
{
  "q": "campañ",
  "filters": [
    {
      "column_id": "11111111-1111-4111-8111-111111111111",
      "operator": "between",
      "value": [100, 500]
    }
  ],
  "sort": [{ "fieldId": "updated_at", "direction": "desc" }],
  "page": 1,
  "pageSize": 20
}
```

- `q` admite 128 caracteres. Busca títulos y campos de texto visibles, con coincidencias por prefijo y cercanía ortográfica.
- `filters` combina condiciones con AND. Los operadores son `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `in`, `between` e `isEmpty`. `contains` ignora mayúsculas y solo se admite para texto. Las comparaciones de rango son numéricas o de fecha. `between` incluye ambos extremos, `in` acepta hasta 50 valores y se cumple con al menos una coincidencia en campos múltiples.
- `eq` y `neq` excluyen vacíos. `isEmpty` incluye valores ausentes, nulos, listas vacías y texto en blanco. `isEmpty` con `value: false` exige un valor. Para incluir vacíos junto a otra condición, agrega `includeEmpty: true` al filtro.
- Los filtros admiten campos escalares y relaciones a tableros. `sort` admite texto, números, fechas, booleanos, enumeraciones simples, `created_at` y `updated_at`. Cuando hay empate se ordena por ID. Una consulta sin orden usa la posición del registro y su ID.
- Los tamaños de página son 5, 10, 20, 50 y 100. El tamaño por defecto es 100. Puedes usar `page` y `pageSize`, o los parámetros compatibles `offset` y `limit`. `recordIds` restringe el resultado a hasta 1000 UUID.
- `viewId` aplica los filtros y el orden guardados. Los parámetros explícitos `filters` y `sort` sustituyen los correspondientes de la vista.
- La respuesta contiene `items`, `total`, `pagination` y `included`. `pagination` incluye `page`, `pageSize` y, cuando corresponde, `previousPage`, `nextPage`, `previousOffset` y `nextOffset`. `included` usa la clave de cada campo y agrupa sus objetos `{ id, label }` para pintar las celdas sin llamar al servidor de nuevo. Los datos de relaciones respetan el acceso al tablero y el alcance de fila del destino.
- Una celda confidencial se representa con `null` y su clave en `redactedFields` cuando el usuario carece de autorización. El actor tampoco puede filtrar u ordenar por un campo confidencial.

## Vistas guardadas

`GET /views` devuelve las vistas del tablero y genera **Vista general** como predeterminada si el tablero no tiene vistas. `POST /views` acepta `name`, `description`, `icon`, `filters`, `sort`, `visibleProperties` e `isDefault`. Envía esos atributos a `PATCH /views/:viewId` para modificarlos. Incluye `expectedRevision` tanto en el PATCH como en el cuerpo de `DELETE /views/:viewId`. Ante una revisión anterior, el servidor responde 409 con el mensaje «La vista cambió en otra sesión».

`visibleProperties` contiene una lista de UUID. Una lista vacía significa todos los campos. Los campos archivados se eliminan de los filtros, el orden y las propiedades visibles. El DELETE devuelve `{ id }`.

## Archivos

- `GET /items/:itemId/files/:columnId` devuelve metadatos `{ id, name, mime, size }` de archivos vinculados.
- `POST /items/:itemId/files/:columnId?name=nota.txt&expectedRevision=1` recibe el archivo binario en el cuerpo y su MIME en la cabecera `Content-Type`. El límite general es 30 MiB y el campo puede reducirlo con `maxSizeBytes`, restringir el número de archivos con `maxFiles` y limitar tipos con `accept`. La respuesta incluye `file` y la nueva `revision` del registro.
- `GET /items/:itemId/files/:columnId/:fileId` descarga el archivo vinculado como adjunto. Requiere acceso al registro y al campo.
- `DELETE /items/:itemId/files/:columnId/:fileId` exige un cuerpo con `expectedRevision` y `operation`. Usa `unlink` para quitar el vínculo y conservar los bytes hasta un borrado explícito, o `delete` para borrar tanto el vínculo como el contenido. Borrar el campo o el registro elimina ambos tipos de archivo.

## Historial de cambios

`GET /items/:itemId/history` devuelve una lista ordenada del cambio más reciente al más antiguo. Cada entrada incluye `id`, `actorUserId`, `createdAt` y `changes` con objetos `{ fieldKey, previousValue, newValue }`. Si el actor pertenece al tenant, también devuelve `actorEmail` y, cuando tiene un nombre, `actorName`. El panel muestra el nombre, el correo si falta el nombre, o «Usuario no disponible» cuando ya no se puede resolver el actor. Los cambios respetan los permisos de acceso al registro y a los campos.

## Exportación CSV

Envía `POST /export/csv` con las opciones de consulta `q`, `filters`, `sort`, `viewId` y `recordIds`. La descarga incluye las filas permitidas que coinciden con la consulta y usa las etiquetas visibles en las relaciones. `includeConfidential: true` permite incluir valores confidenciales cuando el actor es administrador.

## Herramientas de IA

El perfil `admin` dispone de `get_board_schema`, `list_board_items`, `create_board_item`, `update_board_item` y `delete_board_item`. Comparten los esquemas Zod y los permisos del servicio de Tableros. `list_board_items` devuelve los resultados con `pagination` e `included` y usa 10 filas por defecto en el contexto de IA. Las herramientas de Tableros no forman parte del perfil `customer`.
