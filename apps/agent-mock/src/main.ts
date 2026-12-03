import { createLogger } from '@qa/obs'
import { env } from './env.ts'
import { createServer } from './server.ts'

const log = createLogger('agent-mock')
const server = createServer({
  secret: env.SERVICE_JWT_SECRET,
  speed: env.AGENT_MOCK_SPEED,
  log,
}).listen(env.AGENT_MOCK_PORT, () =>
  log.info({ port: env.AGENT_MOCK_PORT, speed: env.AGENT_MOCK_SPEED }, 'listening'),
)

process.on('SIGTERM', () => server.close())
