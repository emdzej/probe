export {
  parseS37,
  parseLine,
  computeChecksum,
  dataRecords,
  startRecord,
  type S37Record,
  type S37ParseResult,
} from './s37.js';

export {
  buildMemoryMap,
  chunkRegion,
  type MemoryRegion,
  type BuildMemoryMapResult,
} from './memory-map.js';

export { verifyChecksums, crc32, crc32Regions } from './integrity.js';

export {
  parsePaDa,
  paDaToRegions,
  isDataRecord,
  parseHexRecord,
  type PaDaRecord,
  type PaDaMetadata,
  type PaDaParseResult,
} from './pa-da.js';

export {
  crc16Ccitt,
  add32,
  detectVariant,
  detectCalibrationFile as detectMs4xCalibrationFile,
  CAL_BASE as MS4X_CAL_BASE,
  verifyChecksums as verifyMs4xChecksums,
  rewriteChecksums as rewriteMs4xChecksums,
  prepareChecksums as prepareMs4xChecksums,
  EXPECTED_FILE_LENGTH as MS4X_EXPECTED_FILE_LENGTH,
  type EcuVariant as Ms4xEcuVariant,
  type ChecksumResult as Ms4xChecksumResult,
  type ChecksumReport as Ms4xChecksumReport,
  type ChecksumName as Ms4xChecksumName,
  type ChecksumKind as Ms4xChecksumKind,
  type ChecksumRange as Ms4xChecksumRange,
  type VerifyChecksumsOptions as Ms4xVerifyChecksumsOptions,
  type PrepareChecksumsResult as Ms4xPrepareChecksumsResult,
} from './ms4x-checksum.js';

export {
  encodeVin,
  decodeVin,
  readVin,
  writeVin,
  readIsn,
  readEcuNumber,
  readSoftwareVersion,
  readImmoStatus,
  virginize,
  readUif,
  getLayout,
  resolveLayout,
  TuneError,
  type FirmwareLayout,
  type UifRow,
  type ImmoStatus,
} from './ms4x-tune.js';

export {
  BMS46_FULL_LENGTH,
  BMS46_PARTIAL_BASE,
  BMS46_PARTIAL_LENGTH,
  BMS46_PROGRAM_ID,
  bms46CalibrationProblem,
  bms46FullImageProblem,
  bms46Mismatch,
  bms46ProgramId,
  crc16Arc,
  isBms46Image,
  isSwappedBms46Image,
  prepareBms46,
  verifyBms46,
  type Bms46Checksum,
  type Bms46ProgramId,
  type Bms46Report,
} from './bms46-image.js';
