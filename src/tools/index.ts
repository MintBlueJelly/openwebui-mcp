import type { Tool } from '../registry.ts';
import { overviewTools } from './overview.ts';
import { peopleTools } from './people.ts';
import { settingsTools } from './settings.ts';
import { usageTools } from './usage.ts';
import { workspaceTools } from './workspace/index.ts';

export const TOOLS: Tool[] = [
  ...overviewTools,
  ...settingsTools,
  ...workspaceTools,
  ...peopleTools,
  ...usageTools
];
