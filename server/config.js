import dotenv from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '..', '.env') });

export default {
  port: parseInt(process.env.PORT || '3001'),
  runtime: process.env.RUNTIME || 'docker', // 'docker' or 'aca'
  github: {
    token: process.env.GITHUB_TOKEN,
    endpoint:
      process.env.COPILOT_API_ENDPOINT ||
      'https://models.inference.ai.azure.com/chat/completions',
    model: process.env.COPILOT_MODEL || 'gpt-4o',
    availableModels: [
      { id: 'gpt-4o', name: 'GPT-4o', provider: 'OpenAI' },
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini', provider: 'OpenAI' },
      { id: 'o3-mini', name: 'o3-mini', provider: 'OpenAI' },
      { id: 'Mistral-Large-2411', name: 'Mistral Large', provider: 'Mistral AI' },
      { id: 'DeepSeek-R1', name: 'DeepSeek-R1', provider: 'DeepSeek' },
      { id: 'Llama-3.3-70B-Instruct', name: 'Llama 3.3 70B', provider: 'Meta' },
      { id: 'Codestral-2501', name: 'Codestral', provider: 'Mistral AI' },
    ],
  },
  workspace: {
    dir: resolve(__dirname, '..', process.env.WORKSPACE_DIR || './workspace'),
  },
  docker: {
    basePort: parseInt(process.env.DOCKER_BASE_PORT || '4000'),
    image: process.env.DOCKER_IMAGE || 'copilot-spark-base',
  },
  aca: {
    poolEndpoint: process.env.ACA_POOL_ENDPOINT || '',
  },
  templates: {
    dir: resolve(__dirname, '..', 'templates'),
  },
};
