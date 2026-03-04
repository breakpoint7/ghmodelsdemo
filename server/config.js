import dotenv from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '..', '.env') });

export default {
  port: parseInt(process.env.PORT || '3001'),
  github: {
    token: process.env.GITHUB_TOKEN,
    endpoint:
      process.env.COPILOT_API_ENDPOINT ||
      'https://models.inference.ai.azure.com/chat/completions',
    model: process.env.COPILOT_MODEL || 'gpt-4o',
  },
  workspace: {
    dir: resolve(__dirname, '..', process.env.WORKSPACE_DIR || './workspace'),
  },
  docker: {
    basePort: parseInt(process.env.DOCKER_BASE_PORT || '4000'),
    image: process.env.DOCKER_IMAGE || 'copilot-spark-base',
  },
  templates: {
    dir: resolve(__dirname, '..', 'templates'),
  },
};
