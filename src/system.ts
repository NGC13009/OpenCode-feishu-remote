import { freemem, totalmem } from "node:os"

const GIB = 1024 ** 3

/** 整机物理内存用量，单位字节。 */
export interface SystemMemory {
  used: number
  total: number
}

/**
 * 读取整机物理内存。`freemem()` 在 Windows 上返回的是「可用内存」（与任务管理器的可用一致），
 * 因此已用 = 总量 - 可用。
 */
export function readSystemMemory(): SystemMemory {
  const total = totalmem()
  return { used: total - freemem(), total }
}

/** 状态卡使用的展示格式：`12.34/31.87 GiB`。 */
export function formatSystemMemory(memory: SystemMemory): string {
  return `${(memory.used / GIB).toFixed(2)}/${(memory.total / GIB).toFixed(2)} GiB`
}
