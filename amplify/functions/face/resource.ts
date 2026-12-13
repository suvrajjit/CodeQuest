import { defineFunction } from '@aws-amplify/backend';

export const faceFn = defineFunction({
  name: 'gatepass-face',
  entry: './handler.ts',
  runtime: 22,
  timeoutSeconds: 25,
});
