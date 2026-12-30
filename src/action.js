import { execute } from './main.js';

function actionOptions() {
  return Object.fromEntries(['suite', 'baseline', 'candidate', 'repeat', 'out', 'decisions'].map(name =>
    [name, process.env['INPUT_' + name.toUpperCase()] || undefined]));
}

await execute(actionOptions, { action: true });
