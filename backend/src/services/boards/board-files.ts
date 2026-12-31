import type { BoardItem, BoardColumn } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../utils/app-error';
import { detectFileType } from '../../utils/detect-file-type';
import { parse } from '../commerce/commerce.schemas';
import type { Tx } from './board-relations';
import { label, revisionSchema } from './boards.schemas';

export const MAX_BOARD_FILE_BYTES = 30 * 1024 * 1024;
export const fileConfigSchema = z.strictObject({
  maxSizeBytes: z.int().positive().max(MAX_BOARD_FILE_BYTES).default(MAX_BOARD_FILE_BYTES),
  maxFiles: z.int().positive().max(1000).optional(),
  accept: z
    .array(
      z
        .string()
        .trim()
        .max(128)
        .regex(/^(\.[a-z\d]+|[a-z\d][a-z\d.+-]*\/(\*|[a-z\d][a-z\d.+-]*))$/i),
    )
    .max(50)
    .optional(),
});
const uploadSchema = z.strictObject({
  name: label.refine((name) => !/[\\/\p{Cc}]/u.test(name)),
  expectedRevision: z.coerce.number().int().positive(),
});
export const fileRemoveSchema = revisionSchema.extend({ operation: z.enum(['unlink', 'delete']) });

export type FileMetadata = { id: string; name: string; mime: string; size: number };
type ValidFile = Omit<FileMetadata, 'id'> & { bytes: Buffer; expectedRevision: number };
type FileCell = Pick<BoardItem, 'tenantId' | 'boardId' | 'id'> & { columnId: string };

export interface BoardFileStorage {
  put(tx: Tx, cell: FileCell, file: ValidFile): Promise<FileMetadata>;
  list(tx: Tx, cell: FileCell): Promise<FileMetadata[]>;
  get(tx: Tx, cell: FileCell, id: string): Promise<(FileMetadata & { bytes: Buffer }) | undefined>;
  remove(tx: Tx, cell: FileCell, id: string, operation: 'unlink' | 'delete'): Promise<boolean>;
  clearColumn(tx: Tx, tenantId: string, boardId: string, columnId: string): Promise<void>;
}

export async function validateUpload(
  field: BoardColumn,
  input: unknown,
  bytes: Buffer,
  declared: string | undefined,
): Promise<ValidFile> {
  const { name, expectedRevision } = parse(uploadSchema, input);
  const config = parse(fileConfigSchema, field.config);
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw AppError.badRequest('Selecciona un archivo.');
  if (bytes.length > config.maxSizeBytes)
    throw new AppError('El archivo supera el tamaño permitido.', 413, 'BOARD_FILE_TOO_LARGE');
  const mime = declared?.split(';')[0].trim().toLowerCase();
  const detected = await detectFileType(bytes).catch(() => undefined);
  let text = false;
  if (!detected && (mime === 'text/plain' || mime === 'text/csv')) {
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      text = !/[^\P{Cc}\t\r\n]/u.test(decoded);
    } catch {
      text = false;
    }
  }
  if (!mime || (!text && detected?.mime !== mime))
    throw new AppError('El tipo de archivo no coincide con el contenido.', 415, 'BOARD_FILE_MIME');
  if (
    config.accept?.length &&
    !config.accept.some((entry) => {
      const accept = entry.toLowerCase();
      if (accept.startsWith('.')) return name.toLowerCase().endsWith(accept);
      return accept.endsWith('/*') ? mime.startsWith(accept.slice(0, -1)) : mime === accept;
    })
  )
    throw new AppError(
      'El tipo de archivo no está permitido en este campo.',
      415,
      'BOARD_FILE_MIME',
    );
  return { name, mime, size: bytes.length, bytes, expectedRevision };
}

const select = { id: true, name: true, mime: true, size: true } as const;
const scope = ({ tenantId, boardId, id: itemId, columnId }: FileCell) => ({
  tenantId,
  boardId,
  itemId,
  columnId,
});
export const postgresBoardFileStorage: BoardFileStorage = {
  put(tx, cell, { bytes, mime, name, size }) {
    return tx.boardFile.create({ data: { ...scope(cell), bytes, mime, name, size }, select });
  },
  list(tx, cell) {
    return tx.boardFile.findMany({
      where: { ...scope(cell), detachedAt: null },
      select,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  },
  async get(tx, cell, id) {
    return (
      (await tx.boardFile.findFirst({
        where: { ...scope(cell), id, detachedAt: null },
        select: { ...select, bytes: true },
      })) ?? undefined
    );
  },
  async remove(tx, cell, id, operation) {
    const where = { ...scope(cell), id };
    const result =
      operation === 'unlink'
        ? await tx.boardFile.updateMany({
            where: { ...where, detachedAt: null },
            data: { detachedAt: new Date() },
          })
        : await tx.boardFile.deleteMany({ where });
    return result.count === 1;
  },
  async clearColumn(tx, tenantId, boardId, columnId) {
    await tx.boardFile.deleteMany({ where: { tenantId, boardId, columnId } });
  },
};
