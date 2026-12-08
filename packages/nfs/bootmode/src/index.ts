/**
 * @emdzej/probe-nfs-bootmode — bootmode (C16x BSL) flashing for BMW MS42/MS43
 * (C167CR + AM29F400BB) and the C165 TV tuner module (C165 + AM29F200BB, `c165.ts`).
 *
 * Browser-safe surface. High-level API: `readFullFlash`, `writeFullFlash`,
 * `probeBootmode`. The caller passes in an already-opened `BootmodeTransport`
 * plus a `BundleLoader` supplying the MiniMon / stub blobs.
 *
 * For the Node convenience — `NodeBootmodeTransport` + FS-backed bundle
 * loader (`createNodeBundleLoader`) — import from
 * `@emdzej/probe-nfs-bootmode/node`.
 */
export {
  readFullFlash,
  writeFullFlash,
  readFullFlashJmg,
  writeFullFlashJmg,
  probeBootmode,
  describeBundle,
  C167CR_BSL_ID,
  type BootmodeSessionConfig,
  type BootmodeProgress,
  type BootmodeProgressFn,
  type WriteFlashOptions,
} from './session.js';

export {
  performHandshake,
  BootmodeHandshakeError,
  MINIMON_LOADER_STARTED,
  MINIMON_APPLICATION_STARTED,
  type HandshakeOptions,
} from './handshake.js';

export {
  MinimonClient,
  MinimonError,
  A_ACK1,
  A_ACK2,
  C_WRITE_WORD,
  C_READ_WORD,
  C_WRITE_BLOCK,
  C_READ_BLOCK,
  C_CALL_FUNCTION,
  C_GETCHECKSUM,
} from './minimon.js';

export {
  MockBootmodeTransport,
  SplitBootmodeTransport,
  type BootmodeTransport,
  type BootmodeTransportConfig,
} from './transport-interface.js';

export {
  parseIntelHex,
  flattenIntelHex,
  IntelHexParseError,
  type IntelHexBlock,
  type IntelHexResult,
} from './intel-hex.js';

export {
  assertBundleIntegrity,
  type BundleLoader,
  type BundleBlob,
  type BundleManifest,
  type BlobIntegrity,
  type IntegrityReport,
} from './bundle-loader.js';

export {
  JmgClient,
  JmgClientError,
  JMG_ACK,
  CMD_EINIT,
  CMD_ERASE,
  CMD_READ,
  CMD_PROGRAM,
  JMG_PAGE_SIZE,
  JMG_TOTAL_PAGES,
} from './jmg-client.js';

export {
  concatU8,
  le16,
  le24,
} from './bytes.js';

export {
  connectC165,
  readC165BusState,
  readC165Flash,
  identifyC165Flash,
  planC165Write,
  writeC165Flash,
  C165_BSL_ID,
  TV_FLASH_BASE,
  TV_FLASH_SIZE,
  AM29F200BB_SECTORS,
  AMD_MANUFACTURER_ID,
  AM29F200BB_DEVICE_ID,
  type C165Link,
  type C165SessionConfig,
  type C165BusState,
  type C165FlashId,
  type MinimonLike,
  type ReadC165Options,
  type WriteC165Options,
} from './c165.js';
