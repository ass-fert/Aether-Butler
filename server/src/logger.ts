import { appendFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import type { LogFields, RelayLogger } from './types.js'

export interface LoggerOptions {
  logFile?: string
  stdout?: { write(chunk: string): unknown }
  clock?: () => Date
}

export function createLogger(options: LoggerOptions = {}): RelayLogger {
  const stdout = options.stdout ?? process.stdout
  const clock = options.clock ?? (() => new Date())
  let fileEnabled = options.logFile !== undefined

  if (options.logFile) {
    try {
      mkdirSync(path.dirname(options.logFile), { recursive: true })
    } catch {
      fileEnabled = false
      process.stderr.write('relay logger: cannot prepare LOG_FILE directory\n')
    }
  }

  const write = (level: 'info' | 'warn' | 'error', fields: LogFields): void => {
    const line = `${JSON.stringify({ ts: clock().toISOString(), level, ...fields })}\n`
    stdout.write(line)
    if (fileEnabled && options.logFile) {
      try {
        appendFileSync(options.logFile, line, 'utf8')
      } catch {
        fileEnabled = false
        process.stderr.write('relay logger: cannot append to LOG_FILE; using stdout only\n')
      }
    }
  }

  return {
    info: (fields) => write('info', fields),
    warn: (fields) => write('warn', fields),
    error: (fields) => write('error', fields),
  }
}
