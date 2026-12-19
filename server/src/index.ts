import { loadConfig } from './config.js'
import { createLogger } from './logger.js'
import { startRelayServer } from './wsServer.js'

async function main(): Promise<void> {
  const config = loadConfig()
  const logger = createLogger({ logFile: config.logFile })
  const relay = await startRelayServer(config, { logger })

  let stopping = false
  const shutdown = async (signal: 'SIGINT' | 'SIGTERM'): Promise<void> => {
    if (stopping) {
      process.exit(1)
    }
    stopping = true
    logger.info({ event: 'server.shutdown', reason: signal })
    try {
      await relay.close()
      process.exit(0)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      process.stderr.write(`[relay] shutdown failed: ${message}\n`)
      process.exit(1)
    }
  }

  process.on('SIGINT', () => {
    void shutdown('SIGINT')
  })
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM')
  })
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`[relay] failed to start: ${message}\n`)
  process.exitCode = 1
})
