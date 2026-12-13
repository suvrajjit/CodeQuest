import { defineFunction } from '@aws-amplify/backend';

export const sessionsFn = defineFunction({
  name: 'gatepass-sessions',
  entry: './handler.ts',
  runtime: 22,
  timeoutSeconds: 15,
});
