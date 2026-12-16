/**
 * Phase 2.8F.5.3 - CRC32C (Castagnoli) used by Secret Manager payloads.
 *
 * GCP Secret Manager declares `payload.dataCrc32c`; verifying it detects a
 * corrupted or substituted payload. This is a local, dependency-free
 * implementation of the same polynomial (`0x1EDC6F41`, reflected
 * `0x82F63B78`) so no extra package is authorized.
 */

const POLYNOMIAL = 0x82f63b78;

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let crc = index;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ POLYNOMIAL : crc >>> 1;
    }
    table[index] = crc >>> 0;
  }
  return table;
})();

export function crc32c(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    crc = (crc >>> 8) ^ TABLE[(crc ^ data[index]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}
