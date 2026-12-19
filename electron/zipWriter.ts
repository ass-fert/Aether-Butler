import { crc32 } from 'node:zlib'

/**
 * 零依赖、固定文件名 ZIP 写入器（Batch E 诊断包）。
 *
 * 只实现最保守的 STORED（method=0）条目：
 * - 不依赖外部压缩库，文件可被 Windows 资源管理器 / 7-Zip / unzip 打开；
 * - 诊断包内容很小，日志体积已在上层按 500 行 × 4000 字符收敛；
 * - 不写 extra 字段、不写注释，文件名必须使用固定白名单路径，防止把用户文件名带进 ZIP。
 */
export interface ZipEntry {
  name: string
  data: Buffer | Uint8Array | string
}

interface DosTimestamp {
  time: number
  date: number
}

function toDosTimestamp(date: Date): DosTimestamp {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()))
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const seconds = Math.floor(date.getSeconds() / 2)
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  }
}

function assertFixedEntryName(name: string): void {
  if (name.length === 0 || name.length > 256) {
    throw new Error('[zipWriter] 条目名称长度非法')
  }
  if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    throw new Error('[zipWriter] 条目必须使用固定相对路径')
  }
  const segments = name.split('/')
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    throw new Error('[zipWriter] 条目路径包含非法片段')
  }
}

/**
 * 生成一个内存中的 ZIP Buffer。条目顺序固定、方法固定为 STORED。
 */
export function createZipArchive(entries: readonly ZipEntry[], now: Date = new Date()): Buffer {
  if (entries.length > 0xffff) {
    throw new Error('[zipWriter] ZIP 条目数量超过上限')
  }
  const timestamp = toDosTimestamp(now)
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0
  let centralSize = 0

  for (const entry of entries) {
    assertFixedEntryName(entry.name)
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : typeof entry.data === 'string'
        ? Buffer.from(entry.data, 'utf8')
        : Buffer.from(entry.data)
    if (data.length > 0xffffffff) {
      throw new Error('[zipWriter] 条目不支持的体积')
    }
    if (nameBytes.length > 0xffff) {
      throw new Error('[zipWriter] 条目名称过长')
    }
    const checksum = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(timestamp.time, 10)
    local.writeUInt16LE(timestamp.date, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)

    const headerOffset = localOffset
    localParts.push(local, nameBytes, data)
    localOffset += local.length + nameBytes.length + data.length

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(timestamp.time, 12)
    central.writeUInt16LE(timestamp.date, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(headerOffset, 42)

    centralParts.push(central, nameBytes)
    centralSize += central.length + nameBytes.length
  }

  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(localOffset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, end])
}
