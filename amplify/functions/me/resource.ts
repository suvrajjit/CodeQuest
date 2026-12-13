import { defineFunction } from '@aws-amplify/backend';

export const meFn = defineFunction({
  name: 'gatepass-me',
  entry: './handler.ts',
  runtime: 22,
  timeoutSeconds: 10,
});
